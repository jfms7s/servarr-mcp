import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createArrClient } from '../../src/http/client.js';
import { ArrApiError } from '../../src/http/errors.js';

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const client = createArrClient({
  product: 'Sonarr',
  baseUrl: 'http://sonarr.test:8989',
  apiKey: 'test-key',
  apiBase: '/api/v3',
});

async function detailOf(status: number, body: string): Promise<string> {
  server.use(
    http.get('http://sonarr.test:8989/api/v3/x', () => new HttpResponse(body, { status })),
  );
  const error = await client.get('/x').catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ArrApiError);
  return (error as ArrApiError).detail;
}

describe('error detail extraction', () => {
  it.each([401, 403])('reports a rejected key for %i whatever the body says', async (status) => {
    expect(await detailOf(status, '{"message":"nope"}')).toBe('Sonarr rejected the API key');
  });

  it('treats a whitespace-only body as empty', async () => {
    expect(await detailOf(502, '  \n')).toBe('server error with no response body');
    expect(await detailOf(404, '  \n')).toBe('no response body');
  });

  it.each([
    ['message', '{"message":"m","error":"e","title":"t"}', 'm'],
    ['error', '{"error":"e","title":"t"}', 'e'],
    ['title', '{"title":"t"}', 't'],
  ])('prefers %s in an object body', async (_name, body, expected) => {
    expect(await detailOf(400, body)).toBe(expected);
  });

  it('falls back to the raw body when the message is empty or not a string', async () => {
    expect(await detailOf(400, '{"message":""}')).toBe('{"message":""}');
    expect(await detailOf(400, '{"message":5,"error":"e"}')).toBe('{"message":5,"error":"e"}');
  });

  it('does not fall through to error when message is present but not a string', async () => {
    expect(await detailOf(400, '{"message":null,"error":"e"}')).toBe('e');
  });

  it('joins only the present parts of each validation failure and skips empty ones', async () => {
    const body = JSON.stringify([
      { propertyName: 'a' },
      { errorMessage: 'b' },
      {},
      { propertyName: 'c', errorMessage: 'd' },
    ]);
    expect(await detailOf(400, body)).toBe('a; b; c d');
  });

  it('falls back to the raw body for an array with no usable messages, and for plain text', async () => {
    expect(await detailOf(400, '[{}]')).toBe('[{}]');
    expect(await detailOf(500, 'boom')).toBe('boom');
    expect(await detailOf(400, 'null')).toBe('null');
    expect(await detailOf(400, '"text"')).toBe('"text"');
  });

  it('falls back to the raw body when a validation array holds null', async () => {
    expect(await detailOf(400, '[null]')).toBe('[null]');
    expect(await detailOf(400, '[null,{"propertyName":"a"}]')).toBe('[null,{"propertyName":"a"}]');
  });

  it('truncates a long detail to 200 characters', async () => {
    const long = 'x'.repeat(250);
    expect(await detailOf(400, JSON.stringify({ message: long }))).toBe(`${'x'.repeat(200)}...`);
    expect(await detailOf(500, long)).toBe(`${'x'.repeat(200)}...`);
  });

  it('sends put with a json body and content type', async () => {
    let seen: { type: string | null; body: unknown } | undefined;
    server.use(
      http.put('http://sonarr.test:8989/api/v3/x', async ({ request }) => {
        seen = { type: request.headers.get('Content-Type'), body: await request.json() };
        return HttpResponse.json({ ok: true });
      }),
    );
    await expect(client.put('/x', { a: 1 })).resolves.toEqual({ ok: true });
    expect(seen).toEqual({ type: 'application/json', body: { a: 1 } });
  });
});
