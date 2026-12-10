import { isNotFound, withYear, yearOf } from './shared.js';
import type { MediaRequest } from '../../overseerr/types.js';
import type {
  Resolved,
  TraceCandidate,
  TraceClients,
  TraceInput,
  TraceMediaType,
} from './types.js';

export const MAX_CANDIDATES = 10;

export function checkInput(input: TraceInput, clients: TraceClients): void {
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

async function resolveByTitle(
  title: string,
  mediaType: TraceMediaType | undefined,
  clients: TraceClients,
): Promise<Resolved> {
  const found = await resolveTitle(title, mediaType, clients);
  const searched = clients.overseerr ? 'Overseerr search' : 'Radarr/Sonarr lookup';
  if (found.length === 0) return { fail: `${searched} found nothing for "${title}"` };
  if (found.length > 1) return { candidates: found.slice(0, MAX_CANDIDATES), total: found.length };
  const [only] = found as [TraceCandidate];
  return {
    target: {
      mediaType: only.mediaType,
      tmdbId: only.tmdbId,
      tvdbId: only.tvdbId,
      title: withYear(only.title, only.year),
    },
  };
}

/** The media type an Overseerr request names, if it names one. */
function requestMediaType(request: MediaRequest): TraceMediaType | undefined {
  const raw = request.type ?? request.media?.mediaType;
  return raw === 'tv' || raw === 'movie' ? raw : undefined;
}

/**
 * The media type of a request's target: what the request names, else the given mediaType,
 * else a guess from the TVDB id. A given mediaType that contradicts the request is an error.
 */
function targetMediaType(
  request: MediaRequest,
  requestId: number,
  given: TraceMediaType | undefined,
): TraceMediaType {
  const inferred = requestMediaType(request);
  if (inferred && given && given !== inferred)
    throw new Error(
      `mediaType ${given} does not match Overseerr request ` +
        `${requestId}, which is a ${inferred} request: leave out mediaType`,
    );
  return inferred ?? given ?? (request.media?.tvdbId ? 'tv' : 'movie');
}

/** The request, or undefined when Overseerr has no request with this id. */
async function fetchRequest(
  requestId: number,
  overseerr: NonNullable<TraceClients['overseerr']>,
): Promise<MediaRequest | undefined> {
  try {
    return await overseerr.getRequest(requestId);
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

async function resolveByRequest(
  requestId: number,
  mediaType: TraceMediaType | undefined,
  overseerr: NonNullable<TraceClients['overseerr']>,
): Promise<Resolved> {
  const request = await fetchRequest(requestId, overseerr);
  if (!request) return { fail: `Overseerr has no request ${requestId}` };
  const media = request.media;
  return {
    target: {
      mediaType: targetMediaType(request, requestId, mediaType),
      tmdbId: media?.tmdbId ?? undefined,
      tvdbId: media?.tvdbId ?? undefined,
      request,
    },
  };
}

export async function resolveTarget(input: TraceInput, clients: TraceClients): Promise<Resolved> {
  if (input.title !== undefined) return resolveByTitle(input.title, input.mediaType, clients);
  if (input.overseerrRequestId !== undefined && clients.overseerr)
    return resolveByRequest(input.overseerrRequestId, input.mediaType, clients.overseerr);
  if (input.tvdbId !== undefined) return { target: { mediaType: 'tv', tvdbId: input.tvdbId } };
  return { target: { mediaType: input.mediaType ?? 'movie', tmdbId: input.tmdbId } };
}
