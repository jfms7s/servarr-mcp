import type { ArrRecord, Target, TraceClients } from './types.js';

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

const monitoredWord = (monitored: boolean) => (monitored ? 'monitored' : 'unmonitored');
const rootSuffix = (path: string | undefined) => (path ? `, root ${path}` : '');

async function findMovieRecord(
  radarr: NonNullable<TraceClients['radarr']>,
  tmdbId: number,
): Promise<ArrRecord | undefined> {
  const [movie] = await radarr.listMovies({ tmdbId });
  if (!movie) return undefined;
  return {
    arr: 'radarr',
    id: movie.id,
    title: `${movie.title} (${movie.year})`,
    monitored: movie.monitored,
    complete: movie.hasFile,
    unreleased: movie.hasFile ? undefined : movieUnreleased(movie),
    detail:
      `Radarr id ${movie.id}, ${monitoredWord(movie.monitored)}, ` +
      `${movie.hasFile ? 'file on disk' : 'no file'}, quality profile ${movie.qualityProfileId}` +
      rootSuffix(movie.rootFolderPath),
  };
}

async function findSeriesRecord(
  sonarr: NonNullable<TraceClients['sonarr']>,
  tvdbId: number,
): Promise<ArrRecord | undefined> {
  const [series] = await sonarr.listSeries({ tvdbId });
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
      `Sonarr id ${series.id}, ${monitoredWord(series.monitored)}, ` +
      `${files}/${episodes} episode files, quality profile ${series.qualityProfileId}` +
      rootSuffix(series.rootFolderPath) +
      (complete ? '' : '; sonarr_get_wanted_missing or sonarr_list_episodes name the missing ones'),
  };
}

/** The arr record for the target, a reason string when it cannot be looked up, or undefined. */
export async function findRecord(
  target: Target,
  clients: TraceClients,
): Promise<ArrRecord | undefined | string> {
  if (target.mediaType === 'movie') {
    if (target.tmdbId === undefined) return 'no TMDB id to find the movie by';
    return findMovieRecord(clients.radarr!, target.tmdbId);
  }
  if (target.tvdbId === undefined)
    return 'no TVDB id to find the series by: pass tvdbId (Overseerr maps a TMDB id when configured)';
  return findSeriesRecord(clients.sonarr!, target.tvdbId);
}
