import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { ALL_TOOLS } from '../../src/mcp/groups.js';
import { createServer } from '../../src/mcp/server.js';
import { defineTool } from '../../src/mcp/types.js';
import { startHttp } from '../../src/mcp/transport.js';
import { buildToolSets } from '../../src/tools.js';
import type { McpServer } from '@modelcontextprotocol/server';

const testTool = defineTool({
  name: 'test_echo',
  effect: 'read',
  group: 'read',
  description: 'Echo input back',
  inputSchema: { text: z.string().describe('Text to echo') },
  handler: async ({ text }) => ({ text }),
});

describe('startHttp integration', () => {
  let handle: Awaited<ReturnType<typeof startHttp>> | null = null;

  const start = (token: string) => startHttp(() => createServer([testTool]), { port: 0, token });

  /** A refused request answers 401 with the bare body, which never echoes the token. */
  async function expectUnauthorized(response: Response, token: string) {
    expect(response.status).toBe(401);
    const body = await response.json();
    expect(body).toEqual({ error: 'unauthorized' });
    expect(JSON.stringify(body)).not.toContain(token);
  }

  afterEach(async () => {
    if (handle) {
      await handle.close();
      handle = null;
    }
  });

  it('handles two sequential MCP requests over HTTP with valid token', async () => {
    const token = 'test-secret-token';
    handle = await start(token);

    const url = new URL(`http://127.0.0.1:${handle.port}/mcp`);
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: {
        headers: { Authorization: `Bearer ${token}` },
      },
    });

    const client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(transport);

    // First request: tools/list (implicitly initializes)
    const toolsResult = await client.listTools();
    expect(toolsResult.tools).toHaveLength(1);
    expect(toolsResult.tools[0]?.name).toBe('test_echo');

    // Second request: call the tool (this fails with single-transport bug)
    const callResult = await client.callTool({
      name: 'test_echo',
      arguments: { text: 'hello' },
    });
    expect(callResult.isError).toBeFalsy();
    // The SDK types callTool's result loosely enough that content is unknown;
    // narrow it to the shape toolResult() in src/mcp/server.ts actually emits.
    const content = callResult.content as Array<{ type: string }>;
    expect(content[0]?.type).toBe('text');

    // Third request: call again to verify multiple requests work
    const callResult2 = await client.callTool({
      name: 'test_echo',
      arguments: { text: 'world' },
    });
    expect(callResult2.isError).toBeFalsy();

    await client.close();
  });

  it('rejects requests with missing authorization header', async () => {
    const token = 'test-secret-token';
    handle = await start(token);

    const url = new URL(`http://127.0.0.1:${handle.port}/mcp`);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'initialize', params: {}, id: 1 }),
    });

    await expectUnauthorized(response, token);
  });

  it('serves /healthz without a token and leaks nothing', async () => {
    const token = 'test-secret-token';
    handle = await start(token);

    // Kubernetes probes cannot present a bearer token, and /mcp answers an
    // unauthenticated probe with 401 -- which a probe reads as failure.
    const response = await fetch(`http://127.0.0.1:${handle.port}/healthz`);

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain(token);
    expect(body).toBe('ok');
  });

  it('rejects requests with wrong bearer token', async () => {
    const token = 'test-secret-token';
    handle = await start(token);

    const url = new URL(`http://127.0.0.1:${handle.port}/mcp`);
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer wrong-token',
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'initialize', params: {}, id: 1 }),
    });

    await expectUnauthorized(response, token);
  });

  it('answers a malformed JSON body with a JSON-RPC parse error, not an HTML stack trace', async () => {
    const token = 'test-secret-token';
    handle = await start(token);
    const url = `http://127.0.0.1:${handle.port}/mcp`;

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: '{not json',
    });
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).not.toMatch(/\bat /);
    expect(JSON.parse(text)).toEqual({
      jsonrpc: '2.0',
      error: { code: -32700, message: 'Parse error' },
      id: null,
    });

    const unauthenticated = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    });
    expect(unauthenticated.status).toBe(401);
  });

  it('answers an oversized body with a JSON-RPC error, not an HTML stack trace', async () => {
    const token = 'test-secret-token';
    handle = await start(token);

    const response = await fetch(`http://127.0.0.1:${handle.port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'x',
        id: 1,
        params: { pad: 'a'.repeat(200_000) },
      }),
    });
    expect(response.status).toBe(413);
    const text = await response.text();
    expect(text).not.toMatch(/\bat /);
    expect(JSON.parse(text)).toMatchObject({ jsonrpc: '2.0', error: { code: -32600 }, id: null });
  });

  it('binds to loopback when no host is given', async () => {
    handle = await startHttp(() => createServer([testTool]), { port: 0, token: 't' });
    expect(handle.address).toBe('127.0.0.1');
  });

  it('binds to every interface for host "*", as the image sets it', async () => {
    handle = await startHttp(() => createServer([testTool]), { port: 0, host: '*', token: 't' });
    // Node binds :: (dual-stack) where IPv6 exists, else 0.0.0.0; either serves IPv4 too.
    expect(['::', '0.0.0.0']).toContain(handle.address);
    const response = await fetch(`http://127.0.0.1:${handle.port}/healthz`);
    expect(await response.text()).toBe('ok');
  });

  it('logs a transport failure and answers 500', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = {
      connect: () => Promise.reject(new Error('boom')),
      close: () => Promise.resolve(),
    } as unknown as McpServer;
    handle = await startHttp(() => broken, { port: 0, token: 't' });
    const response = await fetch(`http://127.0.0.1:${handle.port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer t' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 }),
    });
    expect(response.status).toBe(500);
    expect(errors).toHaveBeenCalledWith('servarr-mcp: /mcp request failed:', expect.any(Error));
    errors.mockRestore();
  });
});

describe('startHttp with a read-only token', () => {
  const instance = { baseUrl: 'http://127.0.0.1:1', apiKey: 'k' };
  const sets = buildToolSets({
    transport: 'http',
    token: 'full-token-full-token',
    port: 0,
    host: '127.0.0.1',
    toolSelection: ALL_TOOLS,
    sonarr: instance,
    radarr: instance,
    prowlarr: instance,
    overseerr: instance,
    transmission: { baseUrl: 'http://127.0.0.1:1', apiKey: '' },
  });
  let handle: Awaited<ReturnType<typeof startHttp>> | null = null;
  let client: Client | null = null;

  afterEach(async () => {
    await client?.close();
    client = null;
    await handle?.close();
    handle = null;
  });

  async function connect(token: string): Promise<Client> {
    handle = await startHttp(
      (scope) => createServer(scope === 'full' ? sets.full : sets.readOnly),
      { port: 0, token: 'full-token-full-token', readonlyToken: 'read-token-read-token' },
    );
    const url = new URL(`http://127.0.0.1:${handle.port}/mcp`);
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(transport);
    return client;
  }

  it('lists only read-only tools for the read-only token', async () => {
    const { tools } = await (await connect('read-token-read-token')).listTools();
    expect(tools).toHaveLength(sets.readOnly.length);
    expect(tools.length).toBeLessThan(sets.full.length);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
      expect(tool.annotations?.destructiveHint, tool.name).toBe(false);
    }
  });

  it('refuses a destructive tool to the read-only token as an unknown tool', async () => {
    const readOnly = await connect('read-token-read-token');
    await expect(
      readOnly.callTool({ name: 'radarr_delete_movie', arguments: { id: 1, confirm: true } }),
    ).rejects.toThrow('Tool radarr_delete_movie not found');
  });

  it('lists every tool for the full token', async () => {
    const { tools } = await (await connect('full-token-full-token')).listTools();
    expect(tools).toHaveLength(sets.full.length);
    expect(tools.map((t) => t.name)).toContain('radarr_delete_movie');
  });

  it('answers 401 to a token matching neither', async () => {
    handle = await startHttp(() => createServer(sets.full), {
      port: 0,
      token: 'full-token-full-token',
      readonlyToken: 'read-token-read-token',
    });
    const response = await fetch(`http://127.0.0.1:${handle.port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer read-token' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'initialize', params: {}, id: 1 }),
    });
    expect(response.status).toBe(401);
  });
});
