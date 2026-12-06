import { z } from 'zod';
import { ArrApiError } from '../http/errors.js';
import { defineTool, type ToolDefinition } from '../mcp/types.js';
import type { OverseerrClient } from '../overseerr/client.js';
import type { MediaInfo, MediaRequest } from '../overseerr/types.js';
import type { ProwlarrClient } from '../prowlarr/client.js';
import type { RadarrClient } from '../radarr/client.js';
import {
  summarizeHistoryRecord as summarizeMovieHistory,
  summarizeQueueRecord as summarizeMovieQueue,
} from '../radarr/shape.js';
import type { SonarrClient } from '../sonarr/client.js';
import {
  summarizeHistoryRecord as summarizeSeriesHistory,
  summarizeQueueRecord as summarizeSeriesQueue,
} from '../sonarr/shape.js';

export type TraceMediaType = 'movie' | 'tv';
export type TraceStageName = 'input' | 'request' | 'record' | 'history' | 'queue' | 'indexers';

export interface TraceClients {
  radarr?: Pick<RadarrClient, 'listMovies' | 'lookupMovie' | 'getMovieHistory' | 'getQueue'>;
  sonarr?: Pick<SonarrClient, 'listSeries' | 'lookupSeries' | 'getSeriesHistory' | 'getQueue'>;
  prowlarr?: Pick<ProwlarrClient, 'getIndexerStatus'>;
  overseerr?: Pick<OverseerrClient, 'search' | 'getRequest' | 'getMovie' | 'getTv'>;
}

export interface TraceInput {
  title?: string;
  tmdbId?: number;
  tvdbId?: number;
  overseerrRequestId?: number;
  mediaType?: TraceMediaType;
}

type HistoryEvent = ReturnType<typeof summarizeMovieHistory | typeof summarizeSeriesHistory>;
type QueueItem = ReturnType<typeof summarizeMovieQueue | typeof summarizeSeriesQueue>;

export interface TraceStage {
  stage: TraceStageName;
  /** true passed, false failed, null not checked (product not configured, or not needed). */
  ok: boolean | null;
  detail: string;
  /** History summaries (data redacted), newest first. */
  events?: HistoryEvent[];
  /** Queue summaries for this record. */
  items?: QueueItem[];
}

export interface TraceCandidate {
  mediaType: TraceMediaType;
  tmdbId?: number;
  tvdbId?: number;
  title: string;
  year?: number;
}

export interface TraceResult {
  input: TraceInput;
  mediaType: TraceMediaType | null;
  title?: string;
  stages: TraceStage[];
  /** The first stage with ok: false, or null when nothing failed. */
  firstBrokenLink: TraceStageName | null;
  /** Set when a title matched more than one item: call again with one of these ids. */
  candidates?: TraceCandidate[];
}

export interface TraceOptions {
  /** Injected in tests. */
  now?: Date;
}

const MAX_EVENTS = 10;
const MAX_CANDIDATES = 10;
const QUEUE_PAGE_SIZE = 200;
const MAX_QUEUE_PAGES = 10;
const FAILURE_EVENTS = new Set(['downloadfailed', 'importfailed']);
const STUCK_STATES = new Set(['importpending', 'importblocked', 'failedpending']);
const REQUEST_STATUS: Record<number, string> = {
  1: 'pending approval',
  2: 'approved',
  3: 'declined',
  4: 'failed',
  5: 'completed',
};
const MEDIA_STATUS: Record<number, string> = {
  1: 'unknown',
  2: 'pending',
  3: 'processing',
  4: 'partially available',
  5: 'available',
  6: 'deleted',
};

const day = (iso: string | undefined) => (iso ? iso.slice(0, 10) : 'unknown date');
const yearOf = (date: string | undefined) => {
  const year = Number(date?.slice(0, 4));
  return Number.isFinite(year) && year > 0 ? year : undefined;
};
const isNotFound = (error: unknown) => error instanceof ArrApiError && error.status === 404;

/** The id the trace follows, resolved from whichever input was given. */
interface Target {
  mediaType: TraceMediaType;
  tmdbId?: number;
  tvdbId?: number;
  title?: string;
  /** Set when the input was an Overseerr request id. */
  request?: MediaRequest;
}

type Resolved =
  { target: Target } | { fail: string } | { candidates: TraceCandidate[]; total: number };

function checkInput(input: TraceInput, clients: TraceClients): void {
  const given = [input.title, input.tmdbId, input.tvdbId, input.overseerrRequestId].filter(
    (value) => value !== undefined,
  );
  if (given.length !== 1)
    throw new Error('Give exactly one of title, tmdbId, tvdbId or overseerrRequestId');
  if (input.overseerrRequestId !== undefined && !clients.overseerr)
    throw new Error(
      'overseerrRequestId needs Overseerr, which is not configured: pass tmdbId or tvdbId',
    );
  if (input.tvdbId !== undefined && input.mediaType === 'movie')
    throw new Error('tvdbId is a series id: leave out mediaType or set it to tv');
}

async function resolveTitle(
  title: string,
  mediaType: TraceMediaType | undefined,
  clients: TraceClients,
): Promise<TraceCandidate[]> {
  if (clients.overseerr) {
    const { results } = await clients.overseerr.search(title);
    return results
      .filter((r) => r.mediaType === 'movie' || r.mediaType === 'tv')
      .filter((r) => !mediaType || r.mediaType === mediaType)
      .map((r) => ({
        mediaType: r.mediaType as TraceMediaType,
        tmdbId: r.id,
        title: r.title ?? r.name ?? '',
        year: yearOf(r.releaseDate ?? r.firstAirDate),
      }));
  }
  const [movies, series] = await Promise.all([
    clients.radarr && mediaType !== 'tv' ? clients.radarr.lookupMovie(title) : [],
    clients.sonarr && mediaType !== 'movie' ? clients.sonarr.lookupSeries(title) : [],
  ]);
  return [
    ...movies.map((m) => ({
      mediaType: 'movie' as const,
      tmdbId: m.tmdbId,
      title: m.title,
      year: m.year || undefined,
    })),
    ...series.map((s) => ({
      mediaType: 'tv' as const,
      tvdbId: s.tvdbId,
      title: s.title,
      year: s.year || undefined,
    })),
  ];
}

async function resolveTarget(input: TraceInput, clients: TraceClients): Promise<Resolved> {
  if (input.title !== undefined) {
    const found = await resolveTitle(input.title, input.mediaType, clients);
    const searched = clients.overseerr ? 'Overseerr search' : 'Radarr/Sonarr lookup';
    if (found.length === 0) return { fail: `${searched} found nothing for "${input.title}"` };
    if (found.length > 1)
      return { candidates: found.slice(0, MAX_CANDIDATES), total: found.length };
    const [only] = found as [TraceCandidate];
    return {
      target: {
        mediaType: only.mediaType,
        tmdbId: only.tmdbId,
        tvdbId: only.tvdbId,
        title: only.year ? `${only.title} (${only.year})` : only.title,
      },
    };
  }
  if (input.overseerrRequestId !== undefined && clients.overseerr) {
    let request: MediaRequest;
    try {
      request = await clients.overseerr.getRequest(input.overseerrRequestId);
    } catch (error) {
      if (isNotFound(error))
        return { fail: `Overseerr has no request ${input.overseerrRequestId}` };
      throw error;
    }
    const media = request.media;
    const inferred = request.type ?? media?.mediaType;
    const mediaType: TraceMediaType =
      input.mediaType ??
      (inferred === 'tv' || inferred === 'movie' ? inferred : media?.tvdbId ? 'tv' : 'movie');
    return {
      target: {
        mediaType,
        tmdbId: media?.tmdbId ?? undefined,
        tvdbId: media?.tvdbId ?? undefined,
        request,
      },
    };
  }
  if (input.tvdbId !== undefined) return { target: { mediaType: 'tv', tvdbId: input.tvdbId } };
  return { target: { mediaType: input.mediaType ?? 'movie', tmdbId: input.tmdbId } };
}

const latestRequest = (requests: MediaRequest[] | undefined) =>
  requests?.length
    ? requests.reduce((latest, r) => (r.createdAt > latest.createdAt ? r : latest))
    : undefined;

interface RequestOutcome {
  stage: TraceStage;
  /** Declined: nothing downstream is meaningful. */
  stop: boolean;
  status?: number;
}

function judgeRequest(request: MediaRequest | undefined, media?: MediaInfo): RequestOutcome {
  if (!request)
    return {
      stage: {
        stage: 'request',
        ok: null,
        detail: 'no Overseerr request (added directly, or never requested)',
      },
      stop: false,
    };
  const label = REQUEST_STATUS[request.status] ?? `status ${request.status}`;
  const mediaStatus = media?.status ?? request.media?.status;
  const mediaLabel =
    mediaStatus === undefined ? '' : `, media ${MEDIA_STATUS[mediaStatus] ?? mediaStatus}`;
  const by = request.requestedBy?.displayName ?? request.requestedBy?.username;
  const who = by ? ` by ${by}` : '';
  const head = `request ${request.id}${who}`;
  switch (request.status) {
    case 1:
      return {
        stage: {
          stage: 'request',
          ok: false,
          detail: `${head} pending approval since ${day(request.createdAt)}; approve it with overseerr_update_request_status`,
        },
        stop: false,
        status: 1,
      };
    case 3:
      return {
        stage: {
          stage: 'request',
          ok: false,
          detail: `${head} declined ${day(request.updatedAt)}`,
        },
        stop: true,
        status: 3,
      };
    case 4:
      return {
        stage: {
          stage: 'request',
          ok: false,
          detail: `${head} failed ${day(request.updatedAt)}: Overseerr could not send it on${mediaLabel}; overseerr_retry_request retries it`,
        },
        stop: false,
        status: 4,
      };
    default:
      return {
        stage: {
          stage: 'request',
          ok: true,
          detail: `${head} ${label} ${day(request.updatedAt)}${mediaLabel}`,
        },
        stop: false,
        status: request.status,
      };
  }
}

/** Finds the Overseerr request for the target and fills in the ids and title it carries. */
async function traceRequest(target: Target, clients: TraceClients): Promise<RequestOutcome> {
  const overseerr = clients.overseerr;
  if (!overseerr)
    return { stage: { stage: 'request', ok: null, detail: 'not configured' }, stop: false };
  if (target.request) {
    if (target.mediaType === 'tv' && target.tvdbId === undefined && target.tmdbId !== undefined) {
      const tv = await overseerr.getTv(target.tmdbId);
      target.tvdbId = tv.mediaInfo?.tvdbId ?? tv.externalIds?.tvdbId ?? undefined;
    }
    return judgeRequest(target.request);
  }
  if (target.tmdbId === undefined)
    return {
      stage: {
        stage: 'request',
        ok: null,
        detail: 'not checked: Overseerr finds requests by TMDB id; pass tmdbId with mediaType tv',
      },
      stop: false,
    };
  try {
    if (target.mediaType === 'movie') {
      const movie = await overseerr.getMovie(target.tmdbId);
      const year = yearOf(movie.releaseDate);
      target.title ??= year ? `${movie.title} (${year})` : movie.title;
      return judgeRequest(latestRequest(movie.mediaInfo?.requests), movie.mediaInfo);
    }
    const tv = await overseerr.getTv(target.tmdbId);
    const year = yearOf(tv.firstAirDate);
    target.title ??= year ? `${tv.name} (${year})` : tv.name;
    target.tvdbId ??= tv.mediaInfo?.tvdbId ?? tv.externalIds?.tvdbId ?? undefined;
    return judgeRequest(latestRequest(tv.mediaInfo?.requests), tv.mediaInfo);
  } catch (error) {
    if (!isNotFound(error)) throw error;
    return {
      stage: {
        stage: 'request',
        ok: null,
        detail: `Overseerr has no ${target.mediaType} with TMDB id ${target.tmdbId}`,
      },
      stop: false,
    };
  }
}

/** One arr record, reduced to what the later stages need. */
interface ArrRecord {
  arr: 'radarr' | 'sonarr';
  id: number;
  title: string;
  monitored: boolean;
  complete: boolean;
  detail: string;
}

async function findRecord(
  target: Target,
  clients: TraceClients,
): Promise<ArrRecord | undefined | string> {
  if (target.mediaType === 'movie') {
    if (target.tmdbId === undefined) return 'no TMDB id to find the movie by';
    const [movie] = await clients.radarr!.listMovies({ tmdbId: target.tmdbId });
    if (!movie) return undefined;
    return {
      arr: 'radarr',
      id: movie.id,
      title: `${movie.title} (${movie.year})`,
      monitored: movie.monitored,
      complete: movie.hasFile,
      detail:
        `Radarr id ${movie.id}, ${movie.monitored ? 'monitored' : 'unmonitored'}, ` +
        `${movie.hasFile ? 'file on disk' : 'no file'}, quality profile ${movie.qualityProfileId}` +
        (movie.rootFolderPath ? `, root ${movie.rootFolderPath}` : ''),
    };
  }
  if (target.tvdbId === undefined)
    return 'no TVDB id to find the series by: pass tvdbId (Overseerr maps a TMDB id when configured)';
  const [series] = await clients.sonarr!.listSeries({ tvdbId: target.tvdbId });
  if (!series) return undefined;
  const files = series.statistics?.episodeFileCount ?? 0;
  const episodes = series.statistics?.episodeCount ?? 0;
  const complete = episodes > 0 && files >= episodes;
  return {
    arr: 'sonarr',
    id: series.id,
    title: `${series.title} (${series.year})`,
    monitored: series.monitored,
    complete,
    detail:
      `Sonarr id ${series.id}, ${series.monitored ? 'monitored' : 'unmonitored'}, ` +
      `${files}/${episodes} episode files, quality profile ${series.qualityProfileId}` +
      (series.rootFolderPath ? `, root ${series.rootFolderPath}` : '') +
      (complete ? '' : '; sonarr_get_wanted_missing or sonarr_list_episodes name the missing ones'),
  };
}

async function fetchHistory(record: ArrRecord, clients: TraceClients) {
  const raw =
    record.arr === 'radarr'
      ? (await clients.radarr!.getMovieHistory(record.id)).map(summarizeMovieHistory)
      : (await clients.sonarr!.getSeriesHistory(record.id)).map(summarizeSeriesHistory);
  return raw.sort((a, b) => b.date.localeCompare(a.date));
}

async function fetchQueue(record: ArrRecord, clients: TraceClients): Promise<QueueItem[]> {
  const items: QueueItem[] = [];
  for (let page = 1; page <= MAX_QUEUE_PAGES; page++) {
    const params = { page, pageSize: QUEUE_PAGE_SIZE };
    const response =
      record.arr === 'radarr'
        ? await clients.radarr!.getQueue(params)
        : await clients.sonarr!.getQueue(params);
    for (const row of response.records) {
      if (record.arr === 'radarr' && 'movieId' in row && row.movieId === record.id)
        items.push(summarizeMovieQueue(row));
      if (record.arr === 'sonarr' && 'seriesId' in row && row.seriesId === record.id)
        items.push(summarizeSeriesQueue(row));
    }
    if (response.records.length === 0 || page * QUEUE_PAGE_SIZE >= response.totalRecords) break;
  }
  return items;
}

const isStuck = (item: QueueItem) =>
  STUCK_STATES.has(item.trackedDownloadState?.toLowerCase() ?? '') ||
  (item.statusMessages?.length ?? 0) > 0;

function describeEvent(event: HistoryEvent): string {
  const indexer = event.data?.indexer ? ` from ${event.data.indexer}` : '';
  const message = event.data?.message ? `: ${event.data.message}` : '';
  return `${event.eventType} ${day(event.date)}${event.eventType === 'grabbed' ? indexer : message}`;
}

async function traceIndexers(clients: TraceClients, now: Date): Promise<TraceStage> {
  if (!clients.prowlarr) return { stage: 'indexers', ok: null, detail: 'not configured' };
  const statuses = await clients.prowlarr.getIndexerStatus();
  const disabled = statuses.filter(
    (s) => s.disabledTill !== undefined && new Date(s.disabledTill).getTime() > now.getTime(),
  );
  if (disabled.length === 0)
    return { stage: 'indexers', ok: true, detail: 'no indexer disabled in Prowlarr' };
  const list = disabled
    .map(
      (s) =>
        `indexer ${s.indexerId} disabled till ${s.disabledTill}` +
        (s.mostRecentFailure ? ` (last failure ${s.mostRecentFailure})` : ''),
    )
    .join('; ');
  return { stage: 'indexers', ok: false, detail: list };
}

function result(
  input: TraceInput,
  mediaType: TraceMediaType | null,
  title: string | undefined,
  stages: TraceStage[],
  candidates?: TraceCandidate[],
): TraceResult {
  return {
    input,
    mediaType,
    ...(title !== undefined && { title }),
    stages,
    firstBrokenLink: stages.find((s) => s.ok === false)?.stage ?? null,
    ...(candidates && { candidates }),
  };
}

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
  if ('fail' in resolved)
    return result(input, input.mediaType ?? null, undefined, [
      { stage: 'input', ok: false, detail: resolved.fail },
    ]);
  if ('candidates' in resolved)
    return result(
      input,
      input.mediaType ?? null,
      undefined,
      [
        {
          stage: 'input',
          ok: null,
          detail:
            `"${input.title}" matched ${resolved.total} titles` +
            (resolved.total > MAX_CANDIDATES ? ` (first ${MAX_CANDIDATES} listed)` : '') +
            ': call again with the tmdbId or tvdbId of one candidate',
        },
      ],
      resolved.candidates,
    );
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
    const missing =
      typeof record === 'string'
        ? record
        : `not in ${arrLabel}` +
          (request.status === 2 ? ': the request was approved but never sent' : '');
    stages.push({ stage: 'record', ok: false, detail: missing });
    return result(input, target.mediaType, target.title, stages);
  }
  stages.push({
    stage: 'record',
    ok: record.monitored,
    detail: record.monitored ? record.detail : `unmonitored: ${record.detail}`,
  });

  const [events, items] = await Promise.all([
    fetchHistory(record, clients),
    fetchQueue(record, clients),
  ]);
  const latest = events[0];
  const lastGrab = events.find((e) => e.eventType === 'grabbed');
  const lastImport = events.find((e) => /imported$/i.test(e.eventType));
  const shown = events.slice(0, MAX_EVENTS);

  const stuck = items.filter(isStuck);
  const queueStage: TraceStage =
    stuck.length > 0
      ? {
          stage: 'queue',
          ok: false,
          detail: stuck
            .map(
              (item) =>
                `${item.trackedDownloadState ?? item.status}` +
                (item.statusMessages?.length ? `: ${item.statusMessages.join('; ')}` : '') +
                (item.downloadId
                  ? ` (inspect with ${record.arr}_manual_import downloadId ${item.downloadId})`
                  : ''),
            )
            .join(' | '),
          items,
        }
      : {
          stage: 'queue',
          ok: true,
          detail:
            items.length === 0
              ? 'nothing queued'
              : items
                  .map(
                    (item) =>
                      `${item.status} ${item.percentComplete}%` +
                      (item.timeleft ? `, ${item.timeleft} left` : ''),
                  )
                  .join(' | '),
          items,
        };

  const nothingGrabbed = !record.complete && !lastGrab && items.length === 0;
  const indexerStage: TraceStage = nothingGrabbed
    ? await traceIndexers(clients, now)
    : {
        stage: 'indexers',
        ok: null,
        detail: record.complete
          ? 'skipped: available'
          : items.length > 0
            ? `skipped: queued (${queueStage.detail})`
            : 'skipped: a grab exists',
      };

  let historyStage: TraceStage;
  if (latest && FAILURE_EVENTS.has(latest.eventType.toLowerCase())) {
    historyStage = { stage: 'history', ok: false, detail: `latest event ${describeEvent(latest)}` };
  } else if (nothingGrabbed && record.monitored && indexerStage.ok !== false) {
    historyStage = {
      stage: 'history',
      ok: false,
      detail: `monitored but nothing grabbed yet; run ${record.arr}_search_releases`,
    };
  } else {
    const parts = [
      lastGrab ? `last grab ${describeEvent(lastGrab)}` : 'no grab',
      lastImport ? `last import ${day(lastImport.date)}` : 'no import yet',
    ];
    if (nothingGrabbed && indexerStage.ok === false) parts.push('see indexers');
    historyStage = { stage: 'history', ok: true, detail: parts.join(', ') };
  }
  historyStage.events = shown;

  stages.push(historyStage, queueStage, indexerStage);
  return result(input, target.mediaType, target.title ?? record.title, stages);
}

const RULES =
  'firstBrokenLink is the first stage with ok: false; rules in order: ' +
  'input (title matched nothing, or request id not found); ' +
  'request (Overseerr request pending, declined or failed; declined stops the trace); ' +
  'record (no Radarr/Sonarr record for the id; stops the trace); ' +
  'record (unmonitored); ' +
  'history (latest event downloadFailed/importFailed); ' +
  'queue (an item importPending, importBlocked, failedPending, or with statusMessages); ' +
  'indexers (no file, no grab, nothing queued, and a Prowlarr indexer disabled); ' +
  'history (no file, no grab, nothing queued, indexers fine or Prowlarr not configured). ' +
  'null means nothing failed: the last stage says what is next (available, or downloading).';

export function createTraceTool(clients: TraceClients): ToolDefinition {
  return defineTool({
    name: 'servarr_trace_title',
    effect: 'read',
    description:
      'Answer "where is X and what is stuck?" for one movie or series in one call: walks the ' +
      'Overseerr request, the Radarr/Sonarr record, its history (latest 10 events, redacted) ' +
      'and queue items, and Prowlarr indexer status (only when nothing was grabbed). Each ' +
      'stage is { stage, ok, detail }; ok is null when its product is not configured or the ' +
      'stage was not needed. TV is traced at series level. Give exactly one of title, tmdbId, ' +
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
