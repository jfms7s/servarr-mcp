import net from 'node:net';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_TIMEOUT_MS, createArrClient } from '../../src/http/client.js';
import { ArrApiError } from '../../src/http/errors.js';
import { sonarrHttpClient } from '../helpers/arr-http-client.js';
import { withRequestSignal } from '../../src/http/cancellation.js';

describe('createArrClient network failures', () => {
  it('provides OS-level error detail for a real connection failure', async () => {
    // Point at a valid port nothing is listening on, with no MSW interceptor
    const client = sonarrHttpClient('http://127.0.0.1:54321');

    const error = (await client.get('/series').catch((e: unknown) => e)) as ArrApiError;
    expect(error).toBeInstanceOf(ArrApiError);
    expect(error.status).toBeUndefined();
    // Real OS-level error indicators like ECONNREFUSED, ECONNRESET, etc.
    // Should contain indicators of connection failure, not the generic "fetch failed"
    expect(error.detail).toMatch(/ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ETIMEDOUT/);
    // Should NOT be the generic "fetch failed" message
    expect(error.detail).not.toBe('fetch failed');
  });
});

describe('createArrClient with credentials in the base url', () => {
  // loadConfig rejects such a URL; this proves the client does not leak it either.
  // fetch refuses a URL with userinfo before connecting, so no network is needed.
  it('keeps the password out of the error message and detail', async () => {
    const client = sonarrHttpClient('http://admin:hunter2@127.0.0.1:1');

    const error = (await client.get('/series').catch((e: unknown) => e)) as ArrApiError;
    expect(error).toBeInstanceOf(ArrApiError);
    expect(error.message).not.toContain('hunter2');
    expect(error.detail).not.toContain('hunter2');
    expect(error.message).not.toContain('admin');
    expect(error.detail).not.toContain('admin');
  });

  it('never hands a credentialed base url to fetch, whatever the password holds', async () => {
    // A space ends a URL in free text, so only refusing up front keeps this one out.
    const client = sonarrHttpClient('http://u:pa ss@127.0.0.1:1');

    const error = (await client.get('/series').catch((e: unknown) => e)) as ArrApiError;
    expect(error).toBeInstanceOf(ArrApiError);
    expect(error.detail).toMatch(/base URL contains credentials/);
    expect(`${error.message} ${error.detail}`).not.toMatch(/pa ss|u:pa/);
  });
});

describe('createArrClient timeouts', () => {
  const servers: Array<net.Server> = [];

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            if ('closeAllConnections' in server) (server as http.Server).closeAllConnections();
            server.close(() => resolve());
          }),
      ),
    );
  });

  async function listen(server: net.Server): Promise<string> {
    servers.push(server);
    // A silent server keeps its sockets open, so track them to destroy them on close.
    const sockets = new Set<net.Socket>();
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    const close = server.close.bind(server);
    server.close = ((cb?: (err?: Error) => void) => {
      for (const socket of sockets) socket.destroy();
      return close(cb);
    }) as typeof server.close;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  function delayedJson(delayMs: number): http.Server {
    return http.createServer((_req, res) => {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      }, delayMs);
    });
  }

  const client = (baseUrl: string, timeoutMs?: number) =>
    createArrClient({ product: 'Sonarr', baseUrl, apiKey: 'k', apiBase: '/api/v3', timeoutMs });

  it('defaults to 30 s', () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(30_000);
  });

  it('gives up on a server that never answers', async () => {
    // The server never answers, so only the client's own 0.2 s timeout can end the call.
    const baseUrl = await listen(net.createServer(() => {}));
    const error = (await client(baseUrl, 200)
      .get('/series')
      .catch((e: unknown) => e)) as ArrApiError;
    expect(error).toBeInstanceOf(ArrApiError);
    expect(error.status).toBeUndefined();
    expect(error.detail).toContain('no response within 0.2 s');
  });

  it('aborts the upstream request when the MCP client cancels the call', async () => {
    const baseUrl = await listen(net.createServer(() => {}));
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    // The server never answers and the client timeout is 10 s: the detail below shows the abort ended it.
    const error = (await withRequestSignal(controller.signal, () =>
      client(baseUrl, 10_000).get('/series'),
    ).catch((e: unknown) => e)) as ArrApiError;
    expect(error).toBeInstanceOf(ArrApiError);
    expect(error.detail).toBe('request cancelled by the client');
  });

  it('still reports a timeout, not a cancellation, inside an unaborted request scope', async () => {
    const baseUrl = await listen(net.createServer(() => {}));
    const error = (await withRequestSignal(new AbortController().signal, () =>
      client(baseUrl, 100).get('/series'),
    ).catch((e: unknown) => e)) as ArrApiError;
    expect(error.detail).toContain('no response within 0.1 s');
  });

  it('gives up when the body stalls after the headers', async () => {
    const baseUrl = await listen(
      http.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"ok":');
      }),
    );
    const error = (await client(baseUrl, 200)
      .get('/series')
      .catch((e: unknown) => e)) as ArrApiError;
    expect(error).toBeInstanceOf(ArrApiError);
    expect(error.detail).toContain('no response within');
  });

  it('reports a connection dropped mid-body as an ArrApiError with no status or URL', async () => {
    const baseUrl = await listen(
      http.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100' });
        res.write('{"ok":', () => res.socket?.destroy());
      }),
    );
    const error = (await client(baseUrl, 5_000)
      .get('/series')
      .catch((e: unknown) => e)) as ArrApiError;
    expect(error).toBeInstanceOf(ArrApiError);
    expect(error.status).toBeUndefined();
    expect(error.detail).toMatch(/^response body could not be read: /);
    expect(error.detail).not.toContain('no response within');
    expect(error.message).not.toContain(baseUrl);
  });

  it('reports a cancellation, not a timeout, when the body stalls and the MCP client cancels', async () => {
    const baseUrl = await listen(
      http.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"ok":');
      }),
    );
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    const error = (await withRequestSignal(controller.signal, () =>
      client(baseUrl, 10_000).get('/series'),
    ).catch((e: unknown) => e)) as ArrApiError;
    expect(error).toBeInstanceOf(ArrApiError);
    expect(error.status).toBeUndefined();
    expect(error.detail).toBe('request cancelled by the client');
  });

  it('still succeeds for a slow server within the timeout', async () => {
    const baseUrl = await listen(delayedJson(50));
    await expect(client(baseUrl, 1_000).get('/series')).resolves.toEqual({ ok: true });
  });

  it('lets a call override the client timeout', async () => {
    const baseUrl = await listen(delayedJson(200));
    const arr = client(baseUrl, 100);
    await expect(arr.get('/series')).rejects.toThrow(/no response within 0.1 s/);
    await expect(arr.get('/series', undefined, { timeoutMs: 1_000 })).resolves.toEqual({
      ok: true,
    });
  });
});
