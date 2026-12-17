import { z } from 'zod';
import { defineTool, type ToolDefinition } from '../mcp/types.js';
import { page } from './paging.js';
import type { PagedResponse, PageParams } from './types.js';

// The queue, history, blocklist, command and grab tools Sonarr and Radarr expose with the same
// behaviour. The record summaries stay per product (passed in); the wording is built from the
// tool prefix, or passed in where the two products word it differently.

type Prefix = 'sonarr' | 'radarr';

/** `<prefix>_get_queue`: the download queue, each record summarised. */
export function createGetQueueTool<R, S>(
  client: { getQueue(options?: PageParams): Promise<PagedResponse<R>> },
  prefix: Prefix,
  summarize: (record: R) => S,
): ToolDefinition {
  return defineTool({
    name: `${prefix}_get_queue`,
    effect: 'read',
    group: 'read',
    description:
      'List items currently downloading or awaiting import, with percent complete and any ' +
      'error messages. Use this to diagnose stuck or failed downloads.',
    inputSchema: { ...page },
    handler: async (args) => {
      const queue = await client.getQueue(args);
      return { ...queue, records: queue.records.map(summarize) };
    },
  });
}

/** `<prefix>_delete_queue_item`. */
export function createDeleteQueueItemTool(
  client: {
    deleteQueueItem(
      id: number,
      options?: { removeFromClient?: boolean; blocklist?: boolean },
    ): Promise<void>;
  },
  prefix: Prefix,
): ToolDefinition {
  return defineTool({
    name: `${prefix}_delete_queue_item`,
    effect: 'destructive',
    group: 'destroy',
    description:
      'Destructive: remove an item from the download queue. Use removeFromClient to also ' +
      'request removal from the torrent/usenet client, and blocklist to prevent re-importing.',
    inputSchema: {
      id: z.number().int().describe('Queue item id'),
      removeFromClient: z
        .boolean()
        .optional()
        .describe('Remove from download client (default false)'),
      blocklist: z.boolean().optional().describe('Add to blocklist (default false)'),
    },
    handler: async ({ id, removeFromClient, blocklist }) => {
      await client.deleteQueueItem(id, {
        removeFromClient: removeFromClient ?? false,
        blocklist: blocklist ?? false,
      });
      return undefined;
    },
  });
}

/** `<prefix>_get_history`; the event type codes are the product's, so its wording is passed in. */
export function createGetHistoryTool<R, S>(
  client: {
    getHistory(options?: PageParams & { eventType?: number }): Promise<PagedResponse<R>>;
  },
  prefix: Prefix,
  eventTypeDescription: string,
  summarize: (record: R) => S,
): ToolDefinition {
  return defineTool({
    name: `${prefix}_get_history`,
    effect: 'read',
    group: 'read',
    description: 'List history of download, import and grab events.',
    inputSchema: {
      ...page,
      eventType: z.number().int().optional().describe(eventTypeDescription),
    },
    handler: async ({ page: pageNum, pageSize, eventType }) => {
      const response = await client.getHistory({ page: pageNum, pageSize, eventType });
      return { ...response, records: response.records.map(summarize) };
    },
  });
}

/** `<prefix>_get_blocklist`. */
export function createGetBlocklistTool<R, S>(
  client: { getBlocklist(options?: PageParams): Promise<PagedResponse<R>> },
  prefix: Prefix,
  summarize: (record: R) => S,
): ToolDefinition {
  return defineTool({
    name: `${prefix}_get_blocklist`,
    effect: 'read',
    group: 'read',
    description: 'List releases on the blocklist (failed imports or manually blocked).',
    inputSchema: { ...page },
    handler: async ({ page: pageNum, pageSize }) => {
      const response = await client.getBlocklist({ page: pageNum, pageSize });
      return { ...response, records: response.records.map(summarize) };
    },
  });
}

/** `<prefix>_delete_blocklist_item`. */
export function createDeleteBlocklistItemTool(
  client: { deleteBlocklistItem(id: number): Promise<void> },
  prefix: Prefix,
): ToolDefinition {
  return defineTool({
    name: `${prefix}_delete_blocklist_item`,
    effect: 'destructive',
    group: 'destroy',
    description: 'Destructive: remove a release from the blocklist.',
    inputSchema: {
      id: z.number().int().describe('Blocklist item id'),
    },
    handler: async ({ id }) => {
      await client.deleteBlocklistItem(id);
      return undefined;
    },
  });
}

/** `<prefix>_get_command`: polls a command, naming the tools whose result carries a moveCommandId. */
export function createGetCommandTool(
  client: { getCommand(id: number): Promise<unknown> },
  prefix: Prefix,
  moveTools: { updateTool: string; bulkEditTool: string },
): ToolDefinition {
  return defineTool({
    name: `${prefix}_get_command`,
    effect: 'read',
    group: 'read',
    description:
      `Poll the status of a background command launched by ${prefix}_run_command or ${prefix}_import_folder, or the ` +
      `moveCommandId returned by ${moveTools.updateTool} and ${moveTools.bulkEditTool}.`,
    inputSchema: {
      commandId: z.number().int().describe('Command id'),
    },
    handler: ({ commandId }) => client.getCommand(commandId),
  });
}

/** `<prefix>_grab_release`: the description carries each product's caveats, so it is passed in. */
export function createGrabReleaseTool(
  client: { grabRelease(payload: { guid: string; indexerId: number }): Promise<{ title: string }> },
  prefix: Prefix,
  description: string,
): ToolDefinition {
  return defineTool({
    name: `${prefix}_grab_release`,
    effect: 'destructive',
    group: 'add',
    description,
    inputSchema: {
      guid: z.string().min(1).describe(`Release guid from ${prefix}_search_releases`),
      indexerId: z.number().int().describe(`Release indexerId from ${prefix}_search_releases`),
    },
    handler: async ({ guid, indexerId }) => {
      const grabbed = await client.grabRelease({ guid, indexerId });
      return {
        grabbed: true,
        guid,
        indexerId,
        title: grabbed.title,
      };
    },
  });
}

/**
 * The guard on `<prefix>_run_command`: the library-wide search (`guarded`) runs only with
 * confirm=true; without it the call reports how many items it would search and runs nothing.
 */
export async function runCommandConfirmed<C extends { name: string }>(
  client: {
    getWantedMissing(options: {
      page: number;
      pageSize: number;
    }): Promise<{ totalRecords: number }>;
    runCommand(command: C): Promise<unknown>;
  },
  guarded: string,
  confirm: boolean | undefined,
  command: C,
): Promise<unknown> {
  if (command.name === guarded && confirm !== true) {
    const missing = await client.getWantedMissing({ page: 1, pageSize: 1 });
    return {
      wouldRun: { command: command.name, missingCount: missing.totalRecords },
      confirmRequired: true,
    };
  }
  return client.runCommand(command);
}
