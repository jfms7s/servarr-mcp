import type { MediaInfo, MediaRequest } from '../../overseerr/types.js';
import { attempt, day, tvdbIdOf, withYear, yearOf } from './shared.js';
import type {
  OverseerrClientLike,
  RequestOutcome,
  Target,
  TraceClients,
  TraceStage,
} from './types.js';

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

const NO_REQUEST_OUTCOME = (): RequestOutcome => ({
  stage: {
    stage: 'request',
    ok: null,
    detail: 'no Overseerr request (added directly, or never requested)',
  },
  stop: false,
});

/** ", media <status>" when Overseerr reports a status for the title, else nothing. */
function mediaStatusLabel(request: MediaRequest, media: MediaInfo | undefined): string {
  const mediaStatus = media?.status ?? request.media?.status;
  return mediaStatus === undefined ? '' : `, media ${MEDIA_STATUS[mediaStatus] ?? mediaStatus}`;
}

/** "request 5 by Ana": who asked is left out when Overseerr does not say. */
function requestHead(request: MediaRequest): string {
  const by = request.requestedBy?.displayName ?? request.requestedBy?.username;
  return `request ${request.id}${by ? ` by ${by}` : ''}`;
}

/** "; also 2 other requests: request 3 pending approval, ..." or nothing. */
function otherRequests(others: MediaRequest[]): string {
  if (others.length === 0) return '';
  const noun = others.length === 1 ? 'request' : 'requests';
  const named = others.map((r) => `request ${r.id} ${requestLabel(r.status)}`).join(', ');
  return `; also ${others.length} other ${noun}: ${named}`;
}

function judgeRequest(
  request: MediaRequest | undefined,
  media?: MediaInfo,
  others: MediaRequest[] = [],
): RequestOutcome {
  if (!request) return NO_REQUEST_OUTCOME();
  const mediaLabel = mediaStatusLabel(request, media);
  const head = requestHead(request);
  const also = otherRequests(others);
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
        stage: stage(
          true,
          `${head} ${requestLabel(request.status)} ${day(request.updatedAt)}${mediaLabel}`,
        ),
        stop: false,
        status: request.status,
      };
  }
}

const unchecked = (detail: string): RequestOutcome => ({
  stage: { stage: 'request', ok: null, detail },
  stop: false,
});

/**
 * A request id was given, so the request is in hand. A show needs its TVDB id for the record
 * stage; without it that stage says so.
 */
async function judgeGivenRequest(
  target: Target,
  request: MediaRequest,
  overseerr: OverseerrClientLike,
): Promise<RequestOutcome> {
  const tmdbId = target.tmdbId;
  if (target.mediaType === 'tv' && target.tvdbId === undefined && tmdbId !== undefined) {
    const read = await attempt('Overseerr', () => overseerr.getTv(tmdbId));
    if ('value' in read) target.tvdbId = tvdbIdOf(read.value);
  }
  return judgeRequest(request);
}

async function traceMovieRequest(
  target: Target,
  overseerr: OverseerrClientLike,
  tmdbId: number,
  notFound: string,
): Promise<RequestOutcome> {
  const read = await attempt('Overseerr', () => overseerr.getMovie(tmdbId), notFound);
  if ('error' in read) return unchecked(read.error);
  const movie = read.value;
  target.title ??= withYear(movie.title, yearOf(movie.releaseDate));
  const { latest, others } = splitRequests(movie.mediaInfo?.requests);
  return judgeRequest(latest, movie.mediaInfo, others);
}

async function traceTvRequest(
  target: Target,
  overseerr: OverseerrClientLike,
  tmdbId: number,
  notFound: string,
): Promise<RequestOutcome> {
  const read = await attempt('Overseerr', () => overseerr.getTv(tmdbId), notFound);
  if ('error' in read) return unchecked(read.error);
  const tv = read.value;
  target.title ??= withYear(tv.name, yearOf(tv.firstAirDate));
  target.tvdbId ??= tvdbIdOf(tv);
  const { latest, others } = splitRequests(tv.mediaInfo?.requests);
  return judgeRequest(latest, tv.mediaInfo, others);
}

/** Finds the Overseerr request for the target and fills in the ids and title it carries. */
export async function traceRequest(target: Target, clients: TraceClients): Promise<RequestOutcome> {
  const overseerr = clients.overseerr;
  if (!overseerr) return unchecked('not configured');
  if (target.request) return judgeGivenRequest(target, target.request, overseerr);
  const tmdbId = target.tmdbId;
  if (tmdbId === undefined)
    return unchecked(
      'not checked: Overseerr finds requests by TMDB id; pass tmdbId with mediaType tv',
    );
  const notFound = `Overseerr has no ${target.mediaType} with TMDB id ${tmdbId}`;
  return target.mediaType === 'movie'
    ? traceMovieRequest(target, overseerr, tmdbId, notFound)
    : traceTvRequest(target, overseerr, tmdbId, notFound);
}
