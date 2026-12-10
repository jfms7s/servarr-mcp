import { z } from 'zod';
import { defineTool, type ToolDefinition } from '../mcp/types.js';
import { checkInput, resolveTarget } from './trace/input.js';
import { findRecord } from './trace/record.js';
import { traceRequest } from './trace/request.js';
import { missingRecordStage, recordStage, result, unresolvedResult } from './trace/result.js';
import { traceDownload } from './trace/download.js';
import type {
  TraceClients,
  TraceInput,
  TraceOptions,
  TraceResult,
  TraceStage,
} from './trace/types.js';

export type {
  TraceCandidate,
  TraceClients,
  TraceInput,
  TraceMediaType,
  TraceOptions,
  TraceResult,
  TraceStage,
  TraceStageName,
} from './trace/types.js';

/**
 * Walks one movie or series from its Overseerr request to the arr record, its history and
 * queue, and (only when nothing was grabbed) Prowlarr's indexer status. Reads only.
 */
export async function traceTitle(
  clients: TraceClients,
  rawInput: TraceInput,
  options: TraceOptions = {},
): Promise<TraceResult> {
  checkInput(rawInput, clients);
  const input = Object.fromEntries(
    Object.entries(rawInput).filter(([, value]) => value !== undefined),
  ) as TraceInput;
  const now = options.now ?? new Date();

  const resolved = await resolveTarget(input, clients);
  if (!('target' in resolved)) return unresolvedResult(input, resolved);
  const target = resolved.target;
  const stages: TraceStage[] = [];

  const request = await traceRequest(target, clients);
  stages.push(request.stage);
  if (request.stop) return result(input, target.mediaType, target.title, stages);

  const arrLabel = target.mediaType === 'movie' ? 'Radarr' : 'Sonarr';
  const arrConfigured = target.mediaType === 'movie' ? clients.radarr : clients.sonarr;
  if (!arrConfigured) {
    for (const stage of ['record', 'history', 'queue', 'indexers'] as const)
      stages.push({ stage, ok: null, detail: `not configured: ${arrLabel}` });
    return result(input, target.mediaType, target.title, stages);
  }

  const record = await findRecord(target, clients);
  if (record === undefined || typeof record === 'string') {
    stages.push(missingRecordStage(record, arrLabel, request.status));
    return result(input, target.mediaType, target.title, stages);
  }
  stages.push(recordStage(record));
  if (request.staleFailure && record.complete)
    stages[stages.indexOf(request.stage)] = request.staleFailure;

  stages.push(...(await traceDownload(record, clients, now)));
  return result(input, target.mediaType, target.title ?? record.title, stages);
}

const RULES =
  'firstBrokenLink is the first stage with ok: false; rules in order: ' +
  'input (title matched nothing, or request id not found); ' +
  'request (newest Overseerr request pending, declined, or failed with nothing on disk; ' +
  'declined stops the trace); ' +
  'record (no Radarr/Sonarr record for the id; stops the trace); ' +
  'record (unmonitored); ' +
  'history (latest event downloadFailed/importFailed); ' +
  'queue (an item importPending, importBlocked, failedPending, or with statusMessages); ' +
  'indexers (no file, no grab, nothing queued, and a Prowlarr indexer disabled); ' +
  'history (no file, no grab, nothing queued, indexers fine or Prowlarr not configured; ' +
  'a movie or series not released yet passes). ' +
  'null means nothing failed: the last stage says what is next (available, or downloading).';

export function createTraceTool(clients: TraceClients): ToolDefinition {
  return defineTool({
    name: 'servarr_trace_title',
    effect: 'read',
    description:
      'Answer "where is X and what is stuck?" for one movie or series in one call: walks the ' +
      'Overseerr request, the Radarr/Sonarr record, its history (latest 10 events, redacted) ' +
      'and queue items, and Prowlarr indexer status (only when nothing was grabbed). Each ' +
      'stage is { stage, ok, detail }; ok is null when its product is not configured, did not ' +
      'answer ("<Product> unreachable: <status>"), or the stage was not needed. The queue ' +
      'stage carries at most 20 items, stuck ones first; it is ok: null when the scan stopped ' +
      'at 2000 rows without finding the record. TV is traced at series level. Give exactly one of title, tmdbId, ' +
      'tvdbId or overseerrRequestId. A title only looks up an id: when it matches more than ' +
      'one item the result lists candidates and stops. ' +
      RULES +
      ' Read-only.',
    inputSchema: {
      title: z
        .string()
        .min(1)
        .optional()
        .describe('Looked up through Overseerr search (else the Radarr/Sonarr lookup)'),
      tmdbId: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('TMDB id: a movie, or a show with mediaType tv (needs Overseerr to map it)'),
      tvdbId: z.number().int().positive().optional().describe('TVDB id of a series'),
      overseerrRequestId: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Overseerr request id (needs Overseerr)'),
      mediaType: z
        .enum(['movie', 'tv'])
        .optional()
        .describe('Narrows a title search; with tmdbId, tv traces a show (default movie)'),
    },
    handler: (args) => traceTitle(clients, args),
  });
}
