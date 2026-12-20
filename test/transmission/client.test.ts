import { HttpResponse, http } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withRequestSignal } from '../../src/http/cancellation.js';
import { createTransmissionClient } from '../../src/transmission/client.js';
import { useMswServer } from '../helpers/msw.js';

const server = useMswServer();

const URL = 'http://transmission.test:9091/transmission/rpc';
const config = { baseUrl: 'http://transmission.test:9091', apiKey: '' };
const HASH = 'a'.repeat(40);

/** A daemon that wants session id "s1": 409 until the header matches. */
function daemon(onCall: (body: { method: string; arguments: Record<string, unknown> }) => unknown) {
  const seen: Array<{ session: string | null; auth: string | null; method: string }> = [];
  server.use(
    http.post(URL, async ({ request }) => {
      const body = (await request.json()) as { method: string; arguments: Record<string, unknown> };
      const session = request.headers.get('X-Transmission-Session-Id');
      seen.push({ session, auth: request.headers.get('Authorization'), method: body.method });
      if (session !== 's1')
        return new HttpResponse(null, {
          status: 409,
          headers: { 'X-Transmission-Session-Id': 's1' },
        });
      return HttpResponse.json({ result: 'success', arguments: onCall(body) });
    }),
  );
  return seen;
}

describe('TransmissionClient', () => {
  it('echoes the session id from a 409 and retries once, then reuses it', async () => {
    const seen = daemon(() => ({ torrents: [{ hashString: HASH }] }));
    const client = createTransmissionClient(config);
    await expect(client.getTorrents(['hashString'])).resolves.toEqual([{ hashString: HASH }]);
    expect(seen.map((s) => s.session)).toEqual([null, 's1']);
    await client.getTorrents(['hashString']);
    expect(seen.map((s) => s.session)).toEqual([null, 's1', 's1']);
  });

  it('fails clearly when the retry is refused with another 409', async () => {
    server.use(
      http.post(
        URL,
        () =>
          new HttpResponse(null, { status: 409, headers: { 'X-Transmission-Session-Id': 'x' } }),
      ),
    );
    await expect(createTransmissionClient(config).getTorrents(['name'])).rejects.toThrow(
      /Transmission returned 409 .*session id was rejected again/,
    );
  });

  it('fails when a 409 carries no session id', async () => {
    server.use(http.post(URL, () => new HttpResponse(null, { status: 409 })));
    await expect(createTransmissionClient(config).getTorrents(['name'])).rejects.toThrow(
      /409 carried no X-Transmission-Session-Id/,
    );
  });

  it('sends torrent-get fields, and ids only when asked', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    daemon((body) => {
      bodies.push(body.arguments);
      return { torrents: [] };
    });
    const client = createTransmissionClient(config);
    await client.getTorrents(['name']);
    await client.getTorrents(['name'], [HASH]);
    expect(bodies).toEqual([{ fields: ['name'] }, { fields: ['name'], ids: [HASH] }]);
  });

  it('maps each action to its RPC method with the ids', async () => {
    const calls: Array<[string, unknown]> = [];
    daemon((body) => {
      calls.push([body.method, body.arguments]);
      return {};
    });
    const client = createTransmissionClient(config);
    for (const action of ['start', 'start_now', 'stop', 'verify', 'reannounce'] as const)
      await client.applyAction(action, [HASH]);
    expect(calls).toEqual([
      ['torrent-start', { ids: [HASH] }],
      ['torrent-start-now', { ids: [HASH] }],
      ['torrent-stop', { ids: [HASH] }],
      ['torrent-verify', { ids: [HASH] }],
      ['torrent-reannounce', { ids: [HASH] }],
    ]);
  });

  it('sends torrent-remove with delete-local-data as given', async () => {
    const bodies: unknown[] = [];
    daemon((body) => {
      bodies.push(body.arguments);
      return {};
    });
    const client = createTransmissionClient(config);
    await client.removeTorrents([HASH], true);
    await client.removeTorrents([HASH], false);
    expect(bodies).toEqual([
      { ids: [HASH], 'delete-local-data': true },
      { ids: [HASH], 'delete-local-data': false },
    ]);
  });

  it('sends Basic auth only when credentials are configured, and never quotes them', async () => {
    const seen = daemon(() => ({ torrents: [] }));
    await createTransmissionClient(config).getTorrents(['name']);
    expect(seen.every((s) => s.auth === null)).toBe(true);

    seen.length = 0;
    const secured = createTransmissionClient({ ...config, username: 'user', password: 'hunter2' });
    await secured.getTorrents(['name']);
    expect(seen[0]?.auth).toBe(`Basic ${Buffer.from('user:hunter2').toString('base64')}`);

    server.use(http.post(URL, () => new HttpResponse('Unauthorized', { status: 401 })));
    const error = await secured.getTorrents(['name']).catch((e: Error) => e);
    expect((error as Error).message).toContain('Transmission returned 401');
    expect((error as Error).message).toContain('rejected the credentials');
    expect((error as Error).message).not.toContain('hunter2');
  });

  it.each([{ username: 'user' }, { password: 'hunter2' }, { username: '', password: 'hunter2' }])(
    'sends no Authorization header unless both username and password are set: %j',
    async (partial) => {
      const seen = daemon(() => ({ torrents: [] }));
      await createTransmissionClient({ ...config, ...partial }).getTorrents(['name']);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((s) => s.auth === null)).toBe(true);
    },
  );

  describe('when fetch is aborted', () => {
    /** A fetch that hangs until the signal it was given aborts, then rejects like undici does. */
    function hangingFetch() {
      return vi.spyOn(globalThis, 'fetch').mockImplementation(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new Error('This operation was aborted')),
            );
          }),
      );
    }

    /** Replaces the client's own timeout signal with one the test fires. */
    function controlledTimeout() {
      const timeout = new AbortController();
      vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
      return timeout;
    }

    afterEach(() => vi.restoreAllMocks());

    it('says the client cancelled the call when only the MCP cancellation fired', async () => {
      hangingFetch();
      controlledTimeout();
      const cancel = new AbortController();
      const call = withRequestSignal(cancel.signal, () =>
        createTransmissionClient(config).getTorrents(['name']),
      );
      cancel.abort();
      await expect(call).rejects.toThrow(/request cancelled by the client/);
    });

    it('says it timed out when only the timeout fired, inside a request scope', async () => {
      hangingFetch();
      const timeout = controlledTimeout();
      const call = withRequestSignal(new AbortController().signal, () =>
        createTransmissionClient(config).getTorrents(['name']),
      );
      timeout.abort();
      await expect(call).rejects.toThrow(/no response within 30 s/);
    });

    it('says it timed out when no request scope is set', async () => {
      hangingFetch();
      const timeout = controlledTimeout();
      const call = createTransmissionClient(config).getTorrents(['name']);
      timeout.abort();
      await expect(call).rejects.toThrow(/no response within 30 s/);
    });

    it('names the OS-level cause of a failed fetch', async () => {
      const cause = new Error('connect ECONNREFUSED 10.0.0.1:9091');
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed', { cause }));
      await expect(createTransmissionClient(config).getTorrents(['name'])).rejects.toThrow(
        /ECONNREFUSED/,
      );
    });

    it('names a failed fetch whose error has no cause', async () => {
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('plain failure'));
      await expect(createTransmissionClient(config).getTorrents(['name'])).rejects.toThrow(
        /plain failure/,
      );
    });

    it('names a failed fetch that rejects with something that is not an Error', async () => {
      vi.spyOn(globalThis, 'fetch').mockRejectedValue('boom');
      await expect(createTransmissionClient(config).getTorrents(['name'])).rejects.toThrow(/boom/);
    });

    it('prefers the timeout when the timeout and the cancellation both fired', async () => {
      hangingFetch();
      const timeout = controlledTimeout();
      const cancel = new AbortController();
      const call = withRequestSignal(cancel.signal, () =>
        createTransmissionClient(config).getTorrents(['name']),
      );
      timeout.abort();
      cancel.abort();
      await expect(call).rejects.toThrow(/no response within 30 s/);
    });
  });

  it('names the status when the daemon answers with an error status', async () => {
    server.use(http.post(URL, () => new HttpResponse('boom', { status: 500 })));
    await expect(createTransmissionClient(config).getTorrents(['name'])).rejects.toThrow(
      /Transmission returned 500 .*unexpected HTTP status for torrent-get/,
    );
  });

  it('returns no torrents when a successful reply carries no arguments', async () => {
    server.use(http.post(URL, () => HttpResponse.json({ result: 'success' })));
    await expect(createTransmissionClient(config).getTorrents(['name'])).resolves.toEqual([]);
  });

  it('reports a non-string result, cut to 200 characters', async () => {
    server.use(http.post(URL, () => HttpResponse.json({ result: 42 })));
    await expect(createTransmissionClient(config).getTorrents(['name'])).rejects.toThrow(
      /torrent-get failed: 42$/,
    );
    server.use(http.post(URL, () => HttpResponse.json({ result: 'x'.repeat(300) })));
    await expect(createTransmissionClient(config).getTorrents(['name'])).rejects.toThrow(
      new RegExp(`torrent-get failed: ${'x'.repeat(200)}$`),
    );
  });

  describe('response bodies it does not read', () => {
    /** A response whose body stream reports when it is cancelled. */
    function trackedResponse(status: number, headers?: Record<string, string>) {
      const cancelled = vi.fn();
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('ignored'));
        },
        cancel: cancelled,
      });
      return { response: new Response(body, { status, headers }), cancelled };
    }

    afterEach(() => vi.restoreAllMocks());

    it.each([
      ['a 401', 401, undefined],
      ['a 500', 500, undefined],
      ['a 409 that is retried', 409, { 'X-Transmission-Session-Id': 's1' }],
      ['a 409 that is refused', 409, undefined],
    ])('cancels the body of %s', async (_name, status, headers) => {
      const tracked = trackedResponse(status, headers);
      const retried = trackedResponse(401);
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(tracked.response)
        .mockResolvedValue(retried.response);
      await createTransmissionClient(config)
        .getTorrents(['name'])
        .catch(() => undefined);
      await vi.waitFor(() => expect(tracked.cancelled).toHaveBeenCalled());
    });
  });

  it('rejects a body that is not JSON', async () => {
    server.use(http.post(URL, () => new HttpResponse('<html>', { status: 200 })));
    await expect(createTransmissionClient(config).getTorrents(['name'])).rejects.toThrow(
      /response was not valid JSON/,
    );
  });

  it('turns a non-success result into an error', async () => {
    server.use(http.post(URL, () => HttpResponse.json({ result: 'no method name' })));
    await expect(createTransmissionClient(config).getTorrents(['name'])).rejects.toThrow(
      /torrent-get failed: no method name/,
    );
  });

  it('names the base URL, without credentials, when the daemon is unreachable', async () => {
    server.use(http.post(URL, () => HttpResponse.error()));
    await expect(createTransmissionClient(config).getTorrents(['name'])).rejects.toThrow(
      /Cannot reach Transmission at http:\/\/transmission\.test:9091/,
    );
  });

  it('refuses a base URL that carries credentials without sending anything', async () => {
    const client = createTransmissionClient({
      baseUrl: 'http://u:pw@transmission.test:9091',
      apiKey: '',
    });
    const error = await client.getTorrents(['name']).catch((e: Error) => e);
    expect((error as Error).message).toContain('contains credentials');
    expect((error as Error).message).not.toContain('pw@');
  });

  it('does not report an unreadable body as invalid JSON', async () => {
    // msw 3 reads a mocked body before handing the response over, so a stream
    // that errors mid-read surfaces as a network error there. Stub fetch for
    // this one call to get headers first and a body that fails on read.
    const broken = new ReadableStream({
      start(controller) {
        controller.error(new Error('socket hang up'));
      },
    });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(broken, { status: 200 }));
    try {
      await expect(createTransmissionClient(config).getTorrents(['name'])).rejects.toThrow(
        /could not be read/,
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('shares one session id between concurrent first calls', async () => {
    daemon(() => ({ torrents: [] }));
    const client = createTransmissionClient(config);
    await expect(
      Promise.all([client.getTorrents(['name']), client.getTorrents(['name'])]),
    ).resolves.toEqual([[], []]);
  });
});
