import { z } from 'zod';
import type { PagedResponse } from '../arr/types.js';
import { ArrApiError, isCancelled, isTimedOut } from '../http/errors.js';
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
const MAX_QUEUE_ITEMS = 20;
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

/**
 * Returns an error a stage can report as its product not answering. Anything else is
 * rethrown: an error that is not an ArrApiError is a bug, and a cancelled call must stop the
 * trace rather than carry on issuing requests.
 */
function reportable(error: unknown): ArrApiError {
  if (error instanceof ArrApiError && !isCancelled(error)) return error;
  throw error;
}

/**
 * A stage detail for a product call that failed. Names the status or the failure kind only:
 * the error message can carry a path or base URL, which the trace does not repeat.
 */
function unreachable(product: string, error: ArrApiError): string {
  const why =
    error.status !== undefined
      ? `HTTP ${error.status}`
      : isTimedOut(error)
        ? 'timeout'
        : 'connection failed';
  return `${product} unreachable: ${why}`;
}

type Read<T> = { value: T } | { error: string };

/**
 * Runs one stage's read; a product that did not answer becomes an error string for an
 * `ok: null` stage instead of failing the trace. Keep pure code out of `read`.
 */
async function attempt<T>(
  product: string,
  read: () => Promise<T>,
  notFound?: string,
): Promise<Read<T>> {
  try {
    return { value: await read() };
  } catch (error) {
    const failure = reportable(error);
    return {
      error:
        notFound !== undefined && failure.status === 404 ? notFound : unreachable(product, failure),
    };
  }
}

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
    const raw = request.type ?? media?.mediaType;
    const inferred = raw === 'tv' || raw === 'movie' ? raw : undefined;
    if (inferred && input.mediaType && input.mediaType !== inferred)
      throw new Error(
        `mediaType ${input.mediaType} does not match Overseerr request ` +
          `${input.overseerrRequestId}, which is a ${inferred} request: leave out mediaType`,
      );
    const mediaType: TraceMediaType =
      inferred ?? input.mediaType ?? (media?.tvdbId ? 'tv' : 'movie');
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

/** Request statuses worth naming when they sit behind a newer request. */
const UNSETTLED_STATUSES = new Set([1, 3, 4]);

/** The newest request, and the older ones still pending, declined or failed. */
function splitRequests(requests: MediaRequest[] | undefined): {
  latest?: MediaRequest;
  others: MediaRequest[];
} {
  if (!requests?.length) return { others: [] };
  const latest = requests.reduce((newest, r) => (r.createdAt > newest.createdAt ? r : newest));
  return {
    latest,
    others: requests.filter((r) => r !== latest && UNSETTLED_STATUSES.has(r.status)),
  };
}

const requestLabel = (status: number) => REQUEST_STATUS[status] ?? `status ${status}`;

interface RequestOutcome {
  stage: TraceStage;
  /** Declined: nothing downstream is meaningful. */
  stop: boolean;
  status?: number;
  /** Status 4 only: the stage as it reads once the arr shows the title on disk. */
  staleFailure?: TraceStage;
}

function judgeRequest(
  request: MediaRequest | undefined,
  media?: MediaInfo,
  others: MediaRequest[] = [],
): RequestOutcome {
  if (!request)
    return {
      stage: {
        stage: 'request',
        ok: null,
        detail: 'no Overseerr request (added directly, or never requested)',
      },
      stop: false,
    };
  const label = requestLabel(request.status);
  const mediaStatus = media?.status ?? request.media?.status;
  const mediaLabel =
    mediaStatus === undefined ? '' : `, media ${MEDIA_STATUS[mediaStatus] ?? mediaStatus}`;
  const by = request.requestedBy?.displayName ?? request.requestedBy?.username;
  const who = by ? ` by ${by}` : '';
  const head = `request ${request.id}${who}`;
  const also = others.length
    ? `; also ${others.length} other ${others.length === 1 ? 'request' : 'requests'}: ` +
      others.map((r) => `request ${r.id} ${requestLabel(r.status)}`).join(', ')
    : '';
  const stage = (ok: boolean, detail: string): TraceStage => ({
    stage: 'request',
    ok,
    detail: detail + also,
  });
  switch (request.status) {
    case 1:
      return {
        stage: stage(
          false,
          `${head} pending approval since ${day(request.createdAt)}; approve it with overseerr_update_request_status`,
        ),
        stop: false,
        status: 1,
      };
    case 3:
      return {
        stage: stage(false, `${head} declined ${day(request.updatedAt)}`),
        stop: true,
        status: 3,
      };
    case 4:
      return {
        stage: stage(
          false,
          `${head} failed ${day(request.updatedAt)}: Overseerr could not send it on${mediaLabel}; overseerr_retry_request retries it`,
        ),
        stop: false,
        status: 4,
        staleFailure: stage(
          true,
          `${head} marked failed ${day(request.updatedAt)} in Overseerr${mediaLabel}, but the title is on disk; nothing to retry`,
        ),
      };
    default:
      return {
        stage: stage(true, `${head} ${label} ${day(request.updatedAt)}${mediaLabel}`),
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
      const tmdbId = target.tmdbId;
      // The request itself is in hand; without the TVDB id the record stage says so.
      const read = await attempt('Overseerr', () => overseerr.getTv(tmdbId));
      if ('value' in read)
        target.tvdbId = read.value.mediaInfo?.tvdbId ?? read.value.externalIds?.tvdbId ?? undefined;
    }
    return judgeRequest(target.request);
  }
  const unchecked = (detail: string): RequestOutcome => ({
    stage: { stage: 'request', ok: null, detail },
    stop: false,
  });
  const tmdbId = target.tmdbId;
  if (tmdbId === undefined)
    return unchecked(
      'not checked: Overseerr finds requests by TMDB id; pass tmdbId with mediaType tv',
    );
  const notFound = `Overseerr has no ${target.mediaType} with TMDB id ${tmdbId}`;
  if (target.mediaType === 'movie') {
    const read = await attempt('Overseerr', () => overseerr.getMovie(tmdbId), notFound);
    if ('error' in read) return unchecked(read.error);
    const movie = read.value;
    const year = yearOf(movie.releaseDate);
    target.title ??= year ? `${movie.title} (${year})` : movie.title;
    const { latest, others } = splitRequests(movie.mediaInfo?.requests);
    return judgeRequest(latest, movie.mediaInfo, others);
  }
  const read = await attempt('Overseerr', () => overseerr.getTv(tmdbId), notFound);
  if ('error' in read) return unchecked(read.error);
  const tv = read.value;
  const year = yearOf(tv.firstAirDate);
  target.title ??= year ? `${tv.name} (${year})` : tv.name;
  target.tvdbId ??= tv.mediaInfo?.tvdbId ?? tv.externalIds?.tvdbId ?? undefined;
  const { latest, others } = splitRequests(tv.mediaInfo?.requests);
  return judgeRequest(latest, tv.mediaInfo, others);
}

/** One arr record, reduced to what the later stages need. */
interface ArrRecord {
  arr: 'radarr' | 'sonarr';
  id: number;
  title: string;
  monitored: boolean;
  complete: boolean;
  /** Set when there is nothing to grab yet: why, for the history stage. */
  unreleased?: string;
  detail: string;
}

/** Radarr statuses before any release. */
const PRE_RELEASE_STATUSES = new Set(['tba', 'announced']);

/**
 * Why there is nothing to grab yet, or undefined. Only an explicit isAvailable: false counts:
 * true means Radarr will grab it (minimum availability announced, say), and a missing flag
 * says nothing either way.
 */
function movieUnreleased(movie: { status: string; isAvailable?: boolean }): string | undefined {
  if (movie.isAvailable !== false) return undefined;
  const status = movie.status.toLowerCase();
  if (PRE_RELEASE_STATUSES.has(status)) return `Radarr status ${movie.status}`;
  if (status === 'incinemas') return 'in cinemas, below its minimum availability';
  return undefined;
}

/**
 * Why a series has nothing to grab yet, or undefined. totalEpisodeCount counts announced
 * episodes too, so a new show with a schedule is told apart by its status or by having no
 * previousAiring. Sonarr sends previousAiring with the statistics and only for monitored
 * episodes, so a series whose aired episodes are all unmonitored also reads as having nothing
 * to grab. Missing statistics say nothing either way.
 */
function seriesUnaired(series: {
  status?: string;
  previousAiring?: string;
  statistics?: { episodeFileCount: number; totalEpisodeCount?: number };
}): string | undefined {
  const stats = series.statistics;
  if (stats === undefined || stats.episodeFileCount !== 0) return undefined;
  if (series.status?.toLowerCase() === 'upcoming' || stats.totalEpisodeCount === 0)
    return 'no episode has aired';
  if (series.previousAiring === undefined) return 'no monitored episode has aired';
  return undefined;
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
      unreleased: movie.hasFile ? undefined : movieUnreleased(movie),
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
  const stats = series.statistics;
  const files = stats?.episodeFileCount ?? 0;
  const episodes = stats?.episodeCount ?? 0;
  const complete = episodes > 0 && files >= episodes;
  return {
    arr: 'sonarr',
    id: series.id,
    title: `${series.title} (${series.year})`,
    monitored: series.monitored,
    complete,
    unreleased: seriesUnaired(series),
    detail:
      `Sonarr id ${series.id}, ${series.monitored ? 'monitored' : 'unmonitored'}, ` +
      `${files}/${episodes} episode files, quality profile ${series.qualityProfileId}` +
      (series.rootFolderPath ? `, root ${series.rootFolderPath}` : '') +
      (complete ? '' : '; sonarr_get_wanted_missing or sonarr_list_episodes name the missing ones'),
  };
}

const newestFirst = (events: HistoryEvent[]) => events.sort((a, b) => b.date.localeCompare(a.date));

async function readHistory(
  record: ArrRecord,
  clients: TraceClients,
): Promise<Read<HistoryEvent[]>> {
  if (record.arr === 'radarr') {
    const read = await attempt('Radarr', () => clients.radarr!.getMovieHistory(record.id));
    return 'error' in read ? read : { value: newestFirst(read.value.map(summarizeMovieHistory)) };
  }
  const read = await attempt('Sonarr', () => clients.sonarr!.getSeriesHistory(record.id));
  return 'error' in read ? read : { value: newestFirst(read.value.map(summarizeSeriesHistory)) };
}

interface QueueScan<T> {
  /** This record's rows. */
  items: T[];
  /** Rows read; set only when the scan stopped at its page limit with more rows left. */
  truncatedAt?: number;
}

/** Pages through the queue, keeping the rows `mine` picks. */
async function scanQueue<Row>(
  getPage: (params: { page: number; pageSize: number }) => Promise<PagedResponse<Row>>,
  mine: (row: Row) => boolean,
): Promise<QueueScan<Row>> {
  const items: Row[] = [];
  let rows = 0;
  for (let page = 1; page <= MAX_QUEUE_PAGES; page++) {
    const response = await getPage({ page, pageSize: QUEUE_PAGE_SIZE });
    items.push(...response.records.filter(mine));
    rows += response.records.length;
    if (response.records.length === 0 || page * QUEUE_PAGE_SIZE >= response.totalRecords)
      return { items };
  }
  return { items, truncatedAt: rows };
}

async function readQueue(
  record: ArrRecord,
  clients: TraceClients,
): Promise<Read<QueueScan<QueueItem>>> {
  if (record.arr === 'radarr') {
    const read = await attempt('Radarr', () =>
      scanQueue(
        (params) => clients.radarr!.getQueue(params),
        (row) => row.movieId === record.id,
      ),
    );
    return 'error' in read
      ? read
      : { value: { ...read.value, items: read.value.items.map(summarizeMovieQueue) } };
  }
  const read = await attempt('Sonarr', () =>
    scanQueue(
      (params) => clients.sonarr!.getQueue(params),
      (row) => row.seriesId === record.id,
    ),
  );
  return 'error' in read
    ? read
    : { value: { ...read.value, items: read.value.items.map(summarizeSeriesQueue) } };
}

const isStuck = (item: QueueItem) =>
  STUCK_STATES.has(item.trackedDownloadState?.toLowerCase() ?? '') ||
  (item.statusMessages?.length ?? 0) > 0;

/** The queue stage: stuck items first, at most MAX_QUEUE_ITEMS of them carried. */
function describeQueue(scan: QueueScan<QueueItem>, arr: ArrRecord['arr']): TraceStage {
  const stuck = scan.items.filter(isStuck);
  const shown = [...stuck, ...scan.items.filter((item) => !isStuck(item))].slice(
    0,
    MAX_QUEUE_ITEMS,
  );
  const notes: string[] = [];
  const extra = scan.items.length - shown.length;
  if (extra > 0) notes.push(`+${extra} more`);
  if (scan.truncatedAt !== undefined) notes.push(`queue truncated at ${scan.truncatedAt} rows`);
  const tail = notes.map((note) => `; ${note}`).join('');
  if (stuck.length > 0)
    return {
      stage: 'queue',
      ok: false,
      detail:
        shown
          .filter(isStuck)
          .map(
            (item) =>
              `${item.trackedDownloadState ?? item.status}` +
              (item.statusMessages?.length ? `: ${item.statusMessages.join('; ')}` : '') +
              (item.downloadId
                ? ` (inspect with ${arr}_manual_import downloadId ${item.downloadId})`
                : ''),
          )
          .join(' | ') + tail,
      items: shown,
    };
  return {
    stage: 'queue',
    ok: true,
    detail:
      (shown.length === 0
        ? 'nothing queued'
        : shown
            .map(
              (item) =>
                `${item.status} ${item.percentComplete}%` +
                (item.timeleft ? `, ${item.timeleft} left` : ''),
            )
            .join(' | ')) + tail,
    items: shown,
  };
}

function describeEvent(event: HistoryEvent): string {
  const indexer = event.data?.indexer ? ` from ${event.data.indexer}` : '';
  const message = event.data?.message ? `: ${event.data.message}` : '';
  return `${event.eventType} ${day(event.date)}${event.eventType === 'grabbed' ? indexer : message}`;
}

async function traceIndexers(clients: TraceClients, now: Date): Promise<TraceStage> {
  const prowlarr = clients.prowlarr;
  if (!prowlarr) return { stage: 'indexers', ok: null, detail: 'not configured' };
  const read = await attempt('Prowlarr', () => prowlarr.getIndexerStatus());
  if ('error' in read) return { stage: 'indexers', ok: null, detail: read.error };
  const statuses = read.value;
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
  if (request.staleFailure && record.complete)
    stages[stages.indexOf(request.stage)] = request.staleFailure;

  const [historyRead, queueRead] = await Promise.all([
    readHistory(record, clients),
    readQueue(record, clients),
  ]);
  const events = 'value' in historyRead ? historyRead.value : undefined;
  const scan = 'value' in queueRead ? queueRead.value : undefined;
  const items = scan?.items ?? [];
  // A scan that stopped at its limit without finding this record cannot say nothing is queued.
  const queueTruncated = scan?.truncatedAt !== undefined && items.length === 0;
  const latest = events?.[0];
  const lastGrab = events?.find((e) => e.eventType === 'grabbed');
  const lastImport = events?.find((e) => /imported$/i.test(e.eventType));

  const queueStage: TraceStage =
    'error' in queueRead
      ? { stage: 'queue', ok: null, detail: queueRead.error }
      : queueTruncated
        ? {
            stage: 'queue',
            ok: null,
            detail: `not checked: queue truncated at ${queueRead.value.truncatedAt} rows, none of them for this record`,
          }
        : describeQueue(queueRead.value, record.arr);

  // Only when both reads came back in full can the trace say nothing was grabbed.
  const nothingGrabbed =
    !record.complete &&
    events !== undefined &&
    scan !== undefined &&
    !queueTruncated &&
    !lastGrab &&
    items.length === 0;
  const notReleased = nothingGrabbed && record.unreleased !== undefined;
  const indexerStage: TraceStage =
    nothingGrabbed && !notReleased
      ? await traceIndexers(clients, now)
      : {
          stage: 'indexers',
          ok: null,
          detail: record.complete
            ? 'skipped: available'
            : events === undefined || scan === undefined
              ? 'skipped: history or queue unreadable'
              : items.length > 0
                ? `skipped: queued (${queueStage.detail})`
                : queueTruncated && !lastGrab
                  ? 'skipped: queue truncated'
                  : notReleased
                    ? 'skipped: not released yet'
                    : 'skipped: a grab exists',
        };

  let historyStage: TraceStage;
  if ('error' in historyRead) {
    historyStage = { stage: 'history', ok: null, detail: historyRead.error };
  } else if (latest && FAILURE_EVENTS.has(latest.eventType.toLowerCase())) {
    historyStage = { stage: 'history', ok: false, detail: `latest event ${describeEvent(latest)}` };
  } else if (notReleased && record.monitored) {
    historyStage = {
      stage: 'history',
      ok: true,
      detail: `not released yet (${record.unreleased}); nothing to grab until it is`,
    };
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
  if (events) historyStage.events = events.slice(0, MAX_EVENTS);

  stages.push(historyStage, queueStage, indexerStage);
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
