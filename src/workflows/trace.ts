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
  RequestOutcome,
  Target,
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
  const { target } = resolved;
  const traced = await traceTarget(target, clients, now);
  return result(input, target.mediaType, traced.title, traced.stages);
}

interface Traced {
  stages: TraceStage[];
  title: string | undefined;
}

const ARR_STAGES = ['record', 'history', 'queue', 'indexers'] as const;

/** The request stage, then the record and (when there is one) its download stages. */
async function traceTarget(target: Target, clients: TraceClients, now: Date): Promise<Traced> {
  const request = await traceRequest(target, clients);
  if (request.stop) return { stages: [request.stage], title: target.title };

  const isMovie = target.mediaType === 'movie';
  const arrLabel = isMovie ? 'Radarr' : 'Sonarr';
  if (!(isMovie ? clients.radarr : clients.sonarr)) {
    const notConfigured = ARR_STAGES.map((stage): TraceStage => ({
      stage,
      ok: null,
      detail: `not configured: ${arrLabel}`,
    }));
    return { stages: [request.stage, ...notConfigured], title: target.title };
  }
  return traceRecord(target, request, arrLabel, clients, now);
}

/** The record stage and, for a record the arr holds, its history, queue and indexers. */
async function traceRecord(
  target: Target,
  request: RequestOutcome,
  arrLabel: string,
  clients: TraceClients,
  now: Date,
): Promise<Traced> {
  const record = await findRecord(target, clients);
  if (record === undefined || typeof record === 'string')
    return {
      stages: [request.stage, missingRecordStage(record, arrLabel, request.status)],
      title: target.title,
    };

  // A failed Overseerr request for a title that is on disk anyway is a stale failure.
  const requestStage =
    request.staleFailure && record.complete ? request.staleFailure : request.stage;
  const download = await traceDownload(record, clients, now);
  return {
    stages: [requestStage, recordStage(record), ...download],
    title: target.title ?? record.title,
  };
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
