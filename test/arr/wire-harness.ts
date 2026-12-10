import { z } from 'zod';
import { createRadarrClient } from '../../src/radarr/client.js';
import { createRadarrTools } from '../../src/radarr/tools.js';
import { createSonarrClient } from '../../src/sonarr/client.js';
import { createSonarrTools } from '../../src/sonarr/tools.js';
import { recordWire, useMswServer } from '../helpers/msw.js';

export type ArrProduct = 'sonarr' | 'radarr';

const origins = {
  sonarr: 'http://sonarr.test:8989',
  radarr: 'http://radarr.test:7878',
} as const;

/** The API root msw handlers for a product are mounted on. */
export const apiBase = (product: ArrProduct): string => `${origins[product]}/api/v3`;

/** The command queue the file-moving tools read before and after a move. */
export const commandList = { method: 'GET', path: '/api/v3/command', query: {} };

/**
 * An msw server plus the Sonarr and Radarr tools wired to the real clients, so what a test
 * asserts is the request that reaches the server, not what a tool hands to a mocked client.
 * Call it once at the top of a test file; `wire` is emptied before each test.
 */
export function useArrWire() {
  const server = useMswServer();
  const wire = recordWire(server);
  const tools = {
    sonarr: createSonarrTools(createSonarrClient({ baseUrl: origins.sonarr, apiKey: 'k' })),
    radarr: createRadarrTools(createRadarrClient({ baseUrl: origins.radarr, apiKey: 'k' })),
  };

  /** Calls a tool the way the MCP server does: arguments validated against its input schema first. */
  function call(product: ArrProduct, name: string, args: Record<string, unknown>) {
    const tool = tools[product].find((t) => t.name === name);
    if (!tool) throw new Error(`no tool named ${name}`);
    return tool.handler(z.object(tool.inputSchema).parse(args));
  }

  /** The handler of a tool, for calls that must get past the input schema. */
  function handlerOf(product: ArrProduct, name: string) {
    return tools[product].find((t) => t.name === name)?.handler;
  }

  return { server, wire, call, handlerOf };
}
