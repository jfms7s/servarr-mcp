import { createArrClientMethods, type ArrClient } from '../arr/client.js';
import type { InstanceConfig } from '../config.js';
import { LIBRARY_TTL_MS, cached, invalidating } from '../http/cache.js';
import { EDITOR_TIMEOUT_MS, SEARCH_TIMEOUT_MS, createArrClient } from '../http/client.js';
import type {
  AddMoviePayload,
  BlocklistRecord,
  Collection,
  CommandPayload,
  RadarrManualImportCandidate,
  HistoryRecord,
  Movie,
  MovieEditorPayload,
  MovieFile,
  PageParams,
  PagedResponse,
  QueueRecord,
  Release,
  RenameMovieResource,
} from './types.js';

export interface DeleteMovieOptions {
  deleteFiles?: boolean;
  addImportExclusion?: boolean;
}

export interface UpdateMovieOptions {
  moveFiles?: boolean;
}

export interface CalendarOptions {
  start?: string;
  end?: string;
}

export interface ListMoviesOptions {
  /** Skip the cached library and download it again. */
  refresh?: boolean;
  /** Only the movie with this TMDB id (0 or 1 rows); asks Radarr directly, never the cache. */
  tmdbId?: number;
}

/** Commands that change what GET /movie returns once they run. */
const LIBRARY_COMMANDS = [
  'RefreshMovie',
  'RescanMovie',
  'RenameFiles',
  'RenameMovie',
  'DownloadedMoviesScan',
  'ManualImport',
];

interface ManualImportQuery {
  downloadId?: string;
  folder?: string;
  movieId?: number;
}

interface RadarrRecords {
  queue: QueueRecord;
  history: HistoryRecord;
  blocklist: BlocklistRecord;
  candidate: RadarrManualImportCandidate;
  release: Release;
  importQuery: ManualImportQuery;
  command: CommandPayload;
}

export interface RadarrClient extends ArrClient<RadarrRecords> {
  /**
   * The whole library, cached for LIBRARY_TTL_MS. Every write through this client
   * invalidates it; changes made elsewhere show up once the TTL passes or with refresh.
   * With tmdbId, only that movie, fetched fresh (GET /movie?tmdbId=).
   */
  listMovies(options?: ListMoviesOptions): Promise<Movie[]>;
  getMovie(id: number): Promise<Movie>;
  lookupMovie(term: string): Promise<Movie[]>;
  lookupMovieByTmdbId(tmdbId: number): Promise<Movie>;
  addMovie(payload: AddMoviePayload): Promise<Movie>;
  updateMovie(id: number, payload: Movie, options?: UpdateMovieOptions): Promise<Movie>;
  bulkEditMovies(payload: MovieEditorPayload): Promise<Movie[]>;
  deleteMovie(id: number, options?: DeleteMovieOptions): Promise<void>;
  listMovieFiles(movieId: number): Promise<MovieFile[]>;
  getMovieFile(id: number): Promise<MovieFile>;
  deleteMovieFile(id: number): Promise<void>;
  renamePreview(movieIds: number[]): Promise<RenameMovieResource[]>;
  getCalendar(options?: CalendarOptions): Promise<Movie[]>;
  /** GET /history/movie: every history event for one movie, unpaged. */
  getMovieHistory(movieId: number): Promise<HistoryRecord[]>;
  getWantedMissing(options?: PageParams): Promise<PagedResponse<Movie>>;
  /** Movies with a file below the quality profile's cutoff: the upgrade list. */
  getWantedCutoff(options?: PageParams): Promise<PagedResponse<Movie>>;
  listCollections(): Promise<Collection[]>;
  searchReleases(movieId: number): Promise<Release[]>;
}

export function createRadarrClient(config: InstanceConfig): RadarrClient {
  const http = createArrClient({
    product: 'Radarr',
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    apiBase: '/api/v3',
  });
  const library = cached(() => http.get<Movie[]>('/movie'), LIBRARY_TTL_MS);
  const write = <T>(run: () => Promise<T>) => invalidating(library, run);

  return {
    ...createArrClientMethods<RadarrRecords>(http, library, LIBRARY_COMMANDS),
    listMovies: (options) => {
      if (options?.tmdbId !== undefined) return http.get('/movie', { tmdbId: options.tmdbId });
      if (options?.refresh) library.invalidate();
      return library.get();
    },
    getMovie: (id) => http.get(`/movie/${id}`),
    lookupMovie: (term) => http.get('/movie/lookup', { term }),
    lookupMovieByTmdbId: (tmdbId) => http.get('/movie/lookup/tmdb', { tmdbId }),
    addMovie: (payload) => write(() => http.post('/movie', payload)),
    updateMovie: (id, payload, options) =>
      write(() => http.put(`/movie/${id}`, payload, { moveFiles: options?.moveFiles })),
    bulkEditMovies: (payload) =>
      write(() => http.put('/movie/editor', payload, undefined, { timeoutMs: EDITOR_TIMEOUT_MS })),
    deleteMovie: (id, options) => write(() => http.del(`/movie/${id}`, { ...options })),
    listMovieFiles: (movieId) => http.get('/moviefile', { movieId }),
    getMovieFile: (id) => http.get(`/moviefile/${id}`),
    deleteMovieFile: (id) => write(() => http.del(`/moviefile/${id}`)),
    renamePreview: (movieIds) => http.get('/rename', { movieId: movieIds }),
    getCalendar: (options) => http.get('/calendar', { ...options }),
    getMovieHistory: (movieId) => http.get('/history/movie', { movieId }),
    getWantedMissing: (options) => http.get('/wanted/missing', { ...options }),
    getWantedCutoff: (options) => http.get('/wanted/cutoff', { ...options }),
    listCollections: () => http.get('/collection'),
    searchReleases: (movieId) =>
      http.get('/release', { movieId }, { timeoutMs: SEARCH_TIMEOUT_MS }),
  };
}
