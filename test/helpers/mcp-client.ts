import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createServer } from '../../src/mcp/server.js';
import type { ToolDefinition } from '../../src/mcp/types.js';

/** An MCP client connected in memory to `createServer(tools)`, past the initialize handshake. */
export async function connectClient(tools: ToolDefinition[]): Promise<Client> {
  const server = createServer(tools);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}
