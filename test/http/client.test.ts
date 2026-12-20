import { HttpResponse, http } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { ArrApiError } from '../../src/http/errors.js';
import { sonarrHttpClient } from '../helpers/arr-http-client.js';
import { useMswServer } from '../helpers/msw.js';

const server = useMswServer();

const client = sonarrHttpClient();

describe('createArrClient', () => {
  it('sends the api key header and resolves the path against the api base', async () => {
    let seenKey: string | null = null;
    server.use(
      http.get('http://sonarr.test:8989/api/v3/series', ({ request }) => {
        seenKey = request.headers.get('X-Api-Key');
        return HttpResponse.json([{ id: 1 }]);
      }),
    );

    await expect(client.get('/series')).resolves.toEqual([{ id: 1 }]);
    expect(seenKey).toBe('test-key');
  });

  it('serialises query parameters and drops undefined and null values', async () => {
    let url: URL | undefined;
    server.use(
      http.get('http://sonarr.test:8989/api/v3/episode', ({ request }) => {
        url = new URL(request.url);
        return HttpResponse.json([]);
      }),
    );

    await client.get('/episode', { seriesId: 5, monitored: true, season: undefined, tag: null });

    expect(url?.searchParams.get('seriesId')).toBe('5');
    expect(url?.searchParams.get('monitored')).toBe('true');
    expect(url?.searchParams.has('season')).toBe(false);
    expect(url?.searchParams.has('tag')).toBe(false);
  });

  it('repeats array query parameters', async () => {
    let url: URL | undefined;
    server.use(
      http.get('http://sonarr.test:8989/api/v3/queue', ({ request }) => {
        url = new URL(request.url);
        return HttpResponse.json({ records: [] });
      }),
    );

    await client.get('/queue', { status: ['queued', 'paused'] });

    expect(url?.searchParams.getAll('status')).toEqual(['queued', 'paused']);
  });

  it('posts a json body', async () => {
    let body: unknown;
    server.use(
      http.post('http://sonarr.test:8989/api/v3/series', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ id: 7 }, { status: 201 });
      }),
    );

    await expect(client.post('/series', { title: 'Andor' })).resolves.toEqual({ id: 7 });
    expect(body).toEqual({ title: 'Andor' });
  });

  it('returns undefined for a 204 with no body', async () => {
    server.use(
      http.delete(
        'http://sonarr.test:8989/api/v3/series/9',
        () => new HttpResponse(null, { status: 204 }),
      ),
    );

    await expect(client.del('/series/9')).resolves.toBeUndefined();
  });

  it('returns undefined for a 204 without reading its body', async () => {
    const text = vi.fn().mockRejectedValue(new Error('the body must not be read'));
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({ ok: true, status: 204, text } as unknown as Response);
    try {
      await expect(client.del('/series/9')).resolves.toBeUndefined();
      expect(text).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps the status detail when an error response body cannot be read', async () => {
    const text = vi.fn().mockRejectedValue(new Error('socket hang up'));
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({ ok: false, status: 502, text } as unknown as Response);
    try {
      const error = (await client.get('/health').catch((e: unknown) => e)) as ArrApiError;
      expect(error).toBeInstanceOf(ArrApiError);
      expect(error.status).toBe(502);
      expect(error.detail).toBe('server error with no response body');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('treats a whitespace-only 200 body as empty', async () => {
    server.use(
      http.get(
        'http://sonarr.test:8989/api/v3/health',
        () => new HttpResponse('  \n', { status: 200 }),
      ),
    );
    await expect(client.get('/health')).resolves.toBeUndefined();
  });

  it('sends a content type only with a body', async () => {
    const seen: Array<string | null> = [];
    server.use(
      http.all('http://sonarr.test:8989/api/v3/x', ({ request }) => {
        seen.push(request.headers.get('Content-Type'));
        return HttpResponse.json({});
      }),
    );
    await client.get('/x');
    await client.del('/x');
    await client.post('/x');
    await client.post('/x', {});
    expect(seen).toEqual([null, null, null, 'application/json']);
  });

  it('names a failed fetch whose error has no cause', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('plain failure'));
    try {
      const error = (await client.get('/health').catch((e: unknown) => e)) as ArrApiError;
      expect(error.status).toBeUndefined();
      expect(error.detail).toBe('plain failure');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('maps a 404 with a json message to an ArrApiError', async () => {
    server.use(
      http.get('http://sonarr.test:8989/api/v3/series/42', () =>
        HttpResponse.json({ message: 'series not found' }, { status: 404 }),
      ),
    );

    await expect(client.get('/series/42')).rejects.toThrow(
      'Sonarr returned 404 for GET /api/v3/series/42: series not found',
    );
  });

  it('flattens arr validation errors', async () => {
    server.use(
      http.post('http://sonarr.test:8989/api/v3/series', () =>
        HttpResponse.json(
          [
            { propertyName: 'rootFolderPath', errorMessage: 'is required' },
            { propertyName: 'qualityProfileId', errorMessage: 'must be greater than 0' },
          ],
          { status: 400 },
        ),
      ),
    );

    await expect(client.post('/series', {})).rejects.toThrow(
      'rootFolderPath is required; qualityProfileId must be greater than 0',
    );
  });

  it('gives a dedicated message for an auth failure and never echoes the key', async () => {
    server.use(
      http.get(
        'http://sonarr.test:8989/api/v3/health',
        () => new HttpResponse(null, { status: 401 }),
      ),
    );

    const error = await client.get('/health').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ArrApiError);
    expect((error as ArrApiError).message).toContain('rejected the API key');
    expect((error as ArrApiError).message).not.toContain('test-key');
  });

  it('truncates a long unparseable error body', async () => {
    server.use(
      http.get(
        'http://sonarr.test:8989/api/v3/health',
        () => new HttpResponse('x'.repeat(1000), { status: 500 }),
      ),
    );

    const error = (await client.get('/health').catch((e: unknown) => e)) as ArrApiError;
    expect(error.detail.length).toBeLessThanOrEqual(203);
    expect(error.detail.endsWith('...')).toBe(true);
  });

  it('wraps a network failure as an unreachable ArrApiError', async () => {
    server.use(http.get('http://sonarr.test:8989/api/v3/health', () => HttpResponse.error()));

    const error = (await client.get('/health').catch((e: unknown) => e)) as ArrApiError;
    expect(error).toBeInstanceOf(ArrApiError);
    expect(error.status).toBeUndefined();
    expect(error.message).toContain('Cannot reach Sonarr');
  });

  it('gives "server error with no response body" detail for a 500 with empty body', async () => {
    server.use(
      http.get(
        'http://sonarr.test:8989/api/v3/health',
        () => new HttpResponse(null, { status: 500 }),
      ),
    );

    const error = (await client.get('/health').catch((e: unknown) => e)) as ArrApiError;
    expect(error).toBeInstanceOf(ArrApiError);
    expect(error.status).toBe(500);
    expect(error.detail).toBe('server error with no response body');
  });

  it('gives "no response body" detail for a 400 with empty body', async () => {
    server.use(
      http.get(
        'http://sonarr.test:8989/api/v3/health',
        () => new HttpResponse(null, { status: 400 }),
      ),
    );

    const error = (await client.get('/health').catch((e: unknown) => e)) as ArrApiError;
    expect(error).toBeInstanceOf(ArrApiError);
    expect(error.status).toBe(400);
    expect(error.detail).toBe('no response body');
  });

  it('rejects a 200 response whose body is not valid JSON', async () => {
    server.use(
      http.get(
        'http://sonarr.test:8989/api/v3/health',
        () => new HttpResponse('not json at all', { status: 200 }),
      ),
    );

    const error = (await client.get('/health').catch((e: unknown) => e)) as ArrApiError;
    expect(error).toBeInstanceOf(ArrApiError);
    expect(error.status).toBe(200);
    expect(error.detail).toMatch(/^response was not valid JSON:/);
  });
});
