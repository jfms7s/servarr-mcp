import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';

/**
 * An msw server that fails on any request without a handler, listening for the
 * whole test file and with its per-test handlers reset after every test.
 */
export function useMswServer() {
  const server = setupServer();
  beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
  afterEach(() => server.resetHandlers());
  afterAll(() => server.close());
  return server;
}

/** @public Needed for declaration emit of test/arr/wire-harness.ts (TS4058 when not exported). */
export interface WireRequest {
  method: string;
  path: string;
  query: Record<string, string>;
}

/**
 * Every request msw sees, handled or not, so an extra or misrouted call shows up too.
 * The returned array is emptied before each test; assert on it with `expect(wire)`.
 */
export function recordWire(server: ReturnType<typeof setupServer>): WireRequest[] {
  const wire: WireRequest[] = [];
  beforeEach(() => {
    wire.length = 0;
  });
  server.events.on('request:start', ({ request }) => {
    const target = new URL(request.url);
    wire.push({
      method: request.method,
      path: target.pathname,
      query: Object.fromEntries(target.searchParams),
    });
  });
  return wire;
}
