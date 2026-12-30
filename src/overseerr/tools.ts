import { z } from 'zod';
import { ArrApiError } from '../http/errors.js';
import { defineTool, type ToolDefinition } from '../mcp/types.js';
import type { OverseerrClient } from './client.js';
import type { UpdateRequestPayload } from './types.js';
import {
  summarizeMediaInfo,
  summarizeMediaRequest,
  summarizeMovieDetails,
  summarizeSearchResponse,
  summarizeTvDetails,
  summarizeUser,
  summarizePersonDetails,
  summarizeCreditRole,
  summarizeRadarrSettings,
  summarizeMovieRatings,
  summarizeTvRatings,
  type CreditRoleSummary,
  type RatingsSummary,
} from './shape.js';

const DEFAULT_CREDITS_LIMIT = 50;

const takeSkipInput = {
  take: z.number().int().min(1).max(100).optional().describe('Max results (default 20)'),
  skip: z.number().int().min(0).optional().describe('Results to skip, for pagination'),
};

// A refinement rather than z.iso.date() itself, which would put its 200-character pattern into the
// schema every model reads.
const isoDate = z
  .string()
  .refine((value) => z.iso.date().safeParse(value).success, 'Must be a real date as YYYY-MM-DD');

const discoverInput = {
  page: z.number().int().min(1).optional().describe('Page number, starting at 1 (default 1)'),
  genre: z.string().optional().describe('TMDB genre id'),
  language: z.string().optional().describe('ISO 639-1 language code, e.g. "en"'),
};

/** The optional fields of overseerr_update_request that are forwarded when given, in send order. */
const UPDATE_REQUEST_FIELDS = [
  'rootFolder',
  'profileId',
  'serverId',
  'is4k',
  'seasons',
  'languageProfileId',
  'userId',
] as const;

/** The update payload: mediaType plus each optional field the caller actually set. */
function updatePayload(args: UpdateRequestPayload): UpdateRequestPayload {
  const payload: UpdateRequestPayload = { mediaType: args.mediaType };
  for (const field of UPDATE_REQUEST_FIELDS) {
    if (args[field] !== undefined) Object.assign(payload, { [field]: args[field] });
  }
  return payload;
}

// Newest first by release (movie) or first-air (TV) date. ISO dates compare
// as strings; undated credits (announced, not yet scheduled) sort last.
function byNewest(a: CreditRoleSummary, b: CreditRoleSummary): number {
  const aDate = a.releaseDate ?? a.firstAirDate ?? '';
  const bDate = b.releaseDate ?? b.firstAirDate ?? '';
  return bDate.localeCompare(aDate);
}

/**
 * Ratings are an extra on the details tools: Overseerr answers 404 when it has none and 500
 * when Rotten Tomatoes or IMDb fails, and neither should fail the details call. Only an
 * answered request is tolerated; an unreachable Overseerr still throws.
 */
async function optionalRatings<T>(
  fetchRatings: () => Promise<T>,
  summarize: (ratings: T) => RatingsSummary,
): Promise<{ ratings: RatingsSummary } | { ratingsUnavailable: string }> {
  try {
    return { ratings: summarize(await fetchRatings()) };
  } catch (error) {
    if (error instanceof ArrApiError && error.status !== undefined)
      return { ratingsUnavailable: error.message };
    throw error;
  }
}

export function createOverseerrTools(client: OverseerrClient): ToolDefinition[] {
  return [
    defineTool({
      name: 'overseerr_search',
      effect: 'read',
      group: 'read',
      description:
        "Search Overseerr for movies, TV shows, and people by title. Each result's mediaInfo.status (when present) reports library/request state: 1 unknown, 2 pending, 3 processing, 4 partially available, 5 available, 6 deleted. Use the result id as mediaId for overseerr_create_request, or overseerr_get_movie/overseerr_get_tv for more details.",
      inputSchema: {
        query: z.string().min(1).describe('Search term'),
        page: z.number().int().min(1).optional().describe('Page number, starting at 1'),
      },
      handler: async (args) => {
        const result = await client.search(args.query, args.page);
        return summarizeSearchResponse(result);
      },
    }),

    defineTool({
      name: 'overseerr_discover_movies',
      effect: 'read',
      group: 'read',
      description:
        'Discover popular movies from TMDB, most popular first, optionally filtered by genre id and release date. ' +
        'Does not require a search term. For the movies of one month, pass its first and last day as releaseDateFrom ' +
        'and releaseDateTo. The date is the first release anywhere, in cinemas or on streaming, so it can differ per country. ' +
        "These are TMDB titles, not the user's library.",
      inputSchema: {
        ...discoverInput,
        releaseDateFrom: isoDate.optional().describe('Released on or after this date, YYYY-MM-DD'),
        releaseDateTo: isoDate
          .optional()
          .describe('Released on or before this date (inclusive), YYYY-MM-DD'),
      },
      handler: async (args) => {
        const result = await client.discoverMovies(args);
        return summarizeSearchResponse(result);
      },
    }),

    defineTool({
      name: 'overseerr_discover_tv',
      effect: 'read',
      group: 'read',
      description:
        'Discover popular TV shows from TMDB, optionally filtered by genre id. Does not require a search term. ' +
        "These are TMDB titles, not the user's library.",
      inputSchema: {
        ...discoverInput,
      },
      handler: async (args) => {
        const result = await client.discoverTv(args);
        return summarizeSearchResponse(result);
      },
    }),

    defineTool({
      name: 'overseerr_get_trending',
      effect: 'read',
      group: 'read',
      description: "List currently trending movies and TV shows on TMDB, not the user's library.",
      inputSchema: {
        page: z.number().int().min(1).optional().describe('Page number, starting at 1 (default 1)'),
      },
      handler: async (args) => {
        const result = await client.getTrending(args.page);
        return summarizeSearchResponse(result);
      },
    }),

    defineTool({
      name: 'overseerr_get_movie',
      effect: 'read',
      group: 'read',
      description:
        'Get a summary of Overseerr/TMDB details for one movie: ids, titles, overview (truncated), tagline, release date, ' +
        'runtime, status, poster/backdrop paths, vote average and count, genres, its request/availability status (mediaInfo), ' +
        'and ratings (Rotten Tomatoes critics/audience scores and IMDb score, when Overseerr has them; otherwise ' +
        'ratingsUnavailable says why). Use overseerr_get_related for recommendations and similar movies.',
      inputSchema: {
        movieId: z.number().int().describe('TMDB movie id'),
      },
      handler: async (args) => {
        const [movie, ratings] = await Promise.all([
          client.getMovie(args.movieId),
          optionalRatings(() => client.getMovieRatings(args.movieId), summarizeMovieRatings),
        ]);
        return { ...summarizeMovieDetails(movie), ...ratings };
      },
    }),

    defineTool({
      name: 'overseerr_get_tv',
      effect: 'read',
      group: 'read',
      description:
        'Get a summary of Overseerr/TMDB details for one TV series: ids, names, overview (truncated), tagline, first/last air ' +
        'dates, status, episode and season counts, seasons, poster/backdrop paths, vote average and count, genres, its ' +
        'request/availability status (mediaInfo), and ratings (Rotten Tomatoes critics/audience scores, when Overseerr has ' +
        'them; otherwise ratingsUnavailable says why). Use overseerr_get_related for recommendations and similar shows.',
      inputSchema: {
        tvId: z.number().int().describe('TMDB TV series id'),
      },
      handler: async (args) => {
        const [tv, ratings] = await Promise.all([
          client.getTv(args.tvId),
          optionalRatings(() => client.getTvRatings(args.tvId), summarizeTvRatings),
        ]);
        return { ...summarizeTvDetails(tv), ...ratings };
      },
    }),

    defineTool({
      name: 'overseerr_get_related',
      effect: 'read',
      group: 'read',
      description:
        'Get movies or TV shows related to one title: relation "recommendations" (TMDB recommendations based on it) or ' +
        '"similar" (TMDB titles similar to it). Results are shaped like overseerr_search results, so their ids work with ' +
        'overseerr_get_movie, overseerr_get_tv and overseerr_create_request.',
      inputSchema: {
        mediaType: z.enum(['movie', 'tv']).describe('movie or tv'),
        id: z.number().int().describe('TMDB id of the movie or TV series'),
        relation: z.enum(['recommendations', 'similar']).describe('recommendations or similar'),
        page: z.number().int().min(1).optional().describe('Page number, starting at 1 (default 1)'),
        language: z.string().optional().describe('ISO 639-1 language code, e.g. "en"'),
      },
      handler: async ({ mediaType, id, relation, page, language }) => {
        const fetchRelated = {
          movie: {
            recommendations: client.getMovieRecommendations,
            similar: client.getSimilarMovies,
          },
          tv: { recommendations: client.getTvRecommendations, similar: client.getSimilarTv },
        }[mediaType][relation];
        return summarizeSearchResponse(await fetchRelated(id, page, language));
      },
    }),

    defineTool({
      name: 'overseerr_list_requests',
      effect: 'read',
      group: 'read',
      description:
        "List media requests. Only the API key owner's own requests are returned unless the key has admin/manage-requests permissions in Overseerr. " +
        'Pass includeCounts: true to add counts, the number of requests by status (total, movie, tv, pending, approved, declined, processing, available), at the cost of one more upstream call.',
      inputSchema: {
        ...takeSkipInput,
        filter: z
          .enum([
            'all',
            'approved',
            'available',
            'pending',
            'processing',
            'unavailable',
            'failed',
            'deleted',
            'completed',
          ])
          .optional()
          .describe('Only items with this status (default all)'),
        sort: z.enum(['added', 'modified']).optional().describe('Sort order'),
        requestedBy: z.number().int().optional().describe('Filter to one user id'),
        includeCounts: z
          .boolean()
          .optional()
          .describe('Also return counts of all requests by status (default false)'),
      },
      handler: async ({ includeCounts, ...query }) => {
        const [result, counts] = await Promise.all([
          client.listRequests(query),
          includeCounts ? client.getRequestCount() : undefined,
        ]);
        return {
          pageInfo: result.pageInfo,
          results: result.results.map(summarizeMediaRequest),
          ...(counts ? { counts } : {}),
        };
      },
    }),

    defineTool({
      name: 'overseerr_get_request',
      effect: 'read',
      group: 'read',
      description: 'Get one media request by id.',
      inputSchema: {
        requestId: z.number().int().describe('Media request id, from overseerr_list_requests'),
      },
      handler: async (args) => summarizeMediaRequest(await client.getRequest(args.requestId)),
    }),

    defineTool({
      name: 'overseerr_create_request',
      effect: 'write',
      group: 'add',
      description:
        'Request that a movie or TV show be added. Get mediaId from overseerr_search, overseerr_discover_movies, overseerr_discover_tv, or overseerr_get_trending (their result id is the TMDB id Overseerr expects here). For TV requests, pass seasons as an array of season numbers or the string "all"; omit seasons for movies.',
      inputSchema: {
        mediaType: z.enum(['movie', 'tv']).describe('movie or tv'),
        mediaId: z.number().int().describe('TMDB id'),
        seasons: z
          .union([z.array(z.number().int()), z.literal('all')])
          .optional()
          .describe('TV only: season numbers, or "all"; omit for movies'),
        is4k: z.boolean().optional().describe('Request the 4K version (default false)'),
        serverId: z
          .number()
          .int()
          .optional()
          .describe('Radarr server id, from overseerr_list_radarr_servers'),
        profileId: z
          .number()
          .int()
          .optional()
          .describe('Quality profile id, from overseerr_get_radarr_profiles'),
        rootFolder: z
          .string()
          .optional()
          .describe(
            "Root folder path (a server's activeDirectory, from overseerr_list_radarr_servers)",
          ),
        userId: z
          .number()
          .int()
          .optional()
          .describe('Request on behalf of this user id; requires admin permissions'),
      },
      handler: async (args) => summarizeMediaRequest(await client.createRequest(args)),
    }),

    defineTool({
      name: 'overseerr_update_request_status',
      effect: 'destructive',
      group: 'manage',
      description: 'Approve or decline a pending media request.',
      inputSchema: {
        requestId: z.number().int().describe('Media request id, from overseerr_list_requests'),
        status: z.enum(['approve', 'decline']).describe('approve or decline'),
      },
      handler: async (args) =>
        summarizeMediaRequest(await client.updateRequestStatus(args.requestId, args.status)),
    }),

    defineTool({
      name: 'overseerr_retry_request',
      effect: 'write',
      group: 'add',
      description:
        'Retry a failed request by resending it to the connected Sonarr or Radarr instance.',
      inputSchema: {
        requestId: z.number().int().describe('Media request id, from overseerr_list_requests'),
      },
      handler: async (args) => summarizeMediaRequest(await client.retryRequest(args.requestId)),
    }),

    defineTool({
      name: 'overseerr_delete_request',
      effect: 'destructive',
      group: 'destroy',
      description: 'Destructive: permanently remove a media request.',
      inputSchema: {
        requestId: z.number().int().describe('Media request id, from overseerr_list_requests'),
      },
      handler: async (args) => {
        await client.deleteRequest(args.requestId);
        return undefined;
      },
    }),

    defineTool({
      name: 'overseerr_list_media',
      effect: 'read',
      group: 'read',
      description: 'List media items known to Overseerr with their availability status.',
      inputSchema: {
        ...takeSkipInput,
        filter: z
          .enum(['all', 'available', 'partial', 'allavailable', 'processing', 'pending', 'deleted'])
          .optional()
          .describe('Only items with this status (default all)'),
        sort: z.enum(['added', 'modified', 'mediaAdded']).optional().describe('Sort order'),
      },
      handler: async (args) => {
        const result = await client.listMedia(args);
        return {
          pageInfo: result.pageInfo,
          results: result.results.map(summarizeMediaInfo),
        };
      },
    }),

    defineTool({
      name: 'overseerr_delete_media',
      effect: 'destructive',
      group: 'destroy',
      description:
        'Destructive: remove a media item from Overseerr, clearing its availability so it can be re-requested.',
      inputSchema: {
        mediaId: z
          .number()
          .int()
          .describe('Overseerr media id (not the TMDB id), from overseerr_list_media'),
      },
      handler: async (args) => {
        await client.deleteMedia(args.mediaId);
        return undefined;
      },
    }),

    defineTool({
      name: 'overseerr_list_users',
      effect: 'read',
      group: 'read',
      description:
        'List Overseerr users. Requires the API key to have user-management permissions.',
      inputSchema: {
        ...takeSkipInput,
        sort: z
          .enum(['created', 'updated', 'requests', 'displayname'])
          .optional()
          .describe('Sort order'),
      },
      handler: async (args) => {
        const result = await client.listUsers(args);
        return {
          pageInfo: result.pageInfo,
          results: result.results.map(summarizeUser),
        };
      },
    }),

    defineTool({
      name: 'overseerr_get_system_status',
      effect: 'read',
      group: 'read',
      description: 'Get Overseerr version and update status.',
      inputSchema: {},
      handler: async () => client.getSystemStatus(),
    }),

    defineTool({
      name: 'overseerr_get_person',
      effect: 'read',
      group: 'read',
      description:
        'Get a person (actor, director, etc.): biography (truncated) and details, plus credits, their combined movie ' +
        `and TV cast and crew roles, newest first. Returns at most limit (default ${DEFAULT_CREDITS_LIMIT}) cast and ` +
        'limit crew rows, with castTotal and crewTotal giving the full counts.',
      inputSchema: {
        personId: z.number().int().describe('TMDB person id'),
        limit: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            `Maximum cast rows and maximum crew rows to return (default ${DEFAULT_CREDITS_LIMIT})`,
          ),
      },
      handler: async (args) => {
        const [person, credits] = await Promise.all([
          client.getPerson(args.personId),
          client.getPersonCredits(args.personId),
        ]);
        const limit = args.limit ?? DEFAULT_CREDITS_LIMIT;
        const newest = (roles: typeof credits.cast) =>
          roles.map(summarizeCreditRole).sort(byNewest).slice(0, limit);
        return {
          ...summarizePersonDetails(person),
          credits: {
            castTotal: credits.cast.length,
            crewTotal: credits.crew.length,
            cast: newest(credits.cast),
            crew: newest(credits.crew),
          },
        };
      },
    }),

    defineTool({
      name: 'overseerr_list_radarr_servers',
      effect: 'read',
      group: 'read',
      description:
        'List all Radarr instances configured in Overseerr. Shows the activeDirectory (root folder) for each Radarr server, which is the default root folder where requests are routed — this field explains misrouting issues when multiple root folders are configured. Requires admin API key. NOTE: apiKey and connection details (hostname, port, baseUrl, externalUrl) are not returned for security reasons.',
      inputSchema: {},
      handler: async () => {
        const servers = await client.listRadarrServers();
        return servers.map(summarizeRadarrSettings);
      },
    }),

    defineTool({
      name: 'overseerr_get_radarr_profiles',
      effect: 'read',
      group: 'read',
      description:
        'Get quality profiles available on a specific Radarr server instance. Use this to map profile IDs before calling overseerr_update_request to change the quality profile for a request.',
      inputSchema: {
        radarrId: z
          .number()
          .int()
          .describe('Radarr instance id from overseerr_list_radarr_servers'),
      },
      handler: async (args) => client.getRadarrProfiles(args.radarrId),
    }),

    defineTool({
      name: 'overseerr_update_request',
      effect: 'destructive',
      group: 'manage',
      description:
        'Update a media request (e.g., change quality profile, root folder, 4K setting). The mediaType field is required. Only fields provided are sent to the API. For mediaType "tv", seasons is required (Overseerr rejects a TV update without it). IMPORTANT: changing rootFolder only affects where Radarr is told to put the item when the request is (re)processed. It does NOT move files for a request that is already available — use Radarr tools to move files after updating. Requires the MANAGE_REQUESTS permission.',
      inputSchema: {
        requestId: z.number().int().describe('Media request id, from overseerr_list_requests'),
        mediaType: z.enum(['movie', 'tv']).describe('Media type (required)'),
        rootFolder: z.string().optional().describe('Root folder path for Radarr/Sonarr'),
        profileId: z
          .number()
          .int()
          .optional()
          .describe('Quality profile id, from overseerr_get_radarr_profiles'),
        serverId: z
          .number()
          .int()
          .optional()
          .describe('Radarr/Sonarr server id, from overseerr_list_radarr_servers'),
        is4k: z.boolean().optional().describe('Request the 4K version (default false)'),
        seasons: z
          .array(z.number().int())
          .optional()
          .describe('For TV (required when mediaType is "tv"): array of season numbers to request'),
        languageProfileId: z
          .number()
          .int()
          .optional()
          .describe('Sonarr language profile id (TV only)'),
        userId: z.number().int().optional().describe('Change request owner; requires admin'),
      },
      handler: async (args) => {
        // A raw-shape input schema cannot express this cross-field rule.
        if (args.mediaType === 'tv' && (args.seasons === undefined || args.seasons.length === 0)) {
          throw new Error('seasons is required when mediaType is "tv"');
        }
        const result = await client.updateRequest(args.requestId, updatePayload(args));
        return summarizeMediaRequest(result);
      },
    }),
  ];
}
