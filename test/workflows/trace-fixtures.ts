import { expect, vi, type Mock } from 'vitest';
import { ArrApiError } from '../../src/http/errors.js';
import { traceTitle, type TraceClients } from '../../src/workflows/trace.js';

export const NOW = new Date('2026-12-06T12:00:00Z');
export const DUNE = 438631;
export const ANDOR_TMDB = 83867;
export const ANDOR_TVDB = 393189;

export const movie = (overrides: Record<string, unknown> = {}) => ({
  id: 12,
  title: 'Dune',
  year: 2021,
  tmdbId: DUNE,
  status: 'released',
  isAvailable: true,
  monitored: true,
  hasFile: false,
  qualityProfileId: 4,
  rootFolderPath: '/movies',
  ...overrides,
});

export const series = (overrides: Record<string, unknown> = {}) => ({
  id: 7,
  title: 'Andor',
  year: 2022,
  tvdbId: ANDOR_TVDB,
  monitored: true,
  qualityProfileId: 4,
  rootFolderPath: '/tv',
  statistics: { episodeFileCount: 12, episodeCount: 12, sizeOnDisk: 1 },
  ...overrides,
});

export const event = (eventType: string, date: string, data: Record<string, string> = {}) => ({
  id: Math.floor(Math.random() * 1e6),
  movieId: 12,
  sourceTitle: 'Dune.2021.1080p',
  eventType,
  date,
  data,
});

export const queueRow = (overrides: Record<string, unknown> = {}) => ({
  id: 90,
  movieId: 12,
  title: 'Dune.2021.1080p',
  status: 'downloading',
  trackedDownloadStatus: 'ok',
  trackedDownloadState: 'downloading',
  downloadId: 'HASH1',
  size: 100,
  sizeleft: 55,
  timeleft: '00:10:00',
  ...overrides,
});

export const paged = <T>(records: T[]) => ({
  page: 1,
  pageSize: 200,
  totalRecords: records.length,
  records,
});

export const request = (status: number, overrides: Record<string, unknown> = {}) => ({
  id: 5,
  status,
  type: 'movie',
  createdAt: '2026-10-30T10:00:00Z',
  updatedAt: '2026-10-31T10:00:00Z',
  requestedBy: { id: 2, displayName: 'Ana' },
  media: { id: 1, tmdbId: DUNE, status: 3 },
  ...overrides,
});

/** An approved Overseerr request for Andor, a show. */
export const tvRequest = () =>
  request(2, { type: 'tv', media: { id: 1, tmdbId: ANDOR_TMDB, status: 3 } });

export interface Setup {
  movies?: unknown[];
  history?: unknown[];
  queue?: unknown[];
  requests?: unknown[];
  indexerStatus?: unknown[];
}

/** Radarr, Sonarr, Prowlarr and Overseerr mocks; delete a key to leave a product unconfigured. */
type MockCall = Mock;

export interface MockClients {
  radarr: Record<'listMovies' | 'lookupMovie' | 'getMovieHistory' | 'getQueue', MockCall>;
  sonarr: Record<'listSeries' | 'lookupSeries' | 'getSeriesHistory' | 'getQueue', MockCall>;
  prowlarr: Record<'getIndexerStatus', MockCall>;
  overseerr: Record<'search' | 'getRequest' | 'getMovie' | 'getTv', MockCall>;
}

export function clientsFor(setup: Setup = {}): MockClients {
  const { movies = [movie()], history = [], queue = [], requests = [request(2)] } = setup;
  const { indexerStatus = [] } = setup;
  const radarr = {
    listMovies: vi.fn().mockResolvedValue(movies),
    lookupMovie: vi.fn().mockResolvedValue([]),
    getMovieHistory: vi.fn().mockResolvedValue(history),
    getQueue: vi.fn().mockResolvedValue(paged(queue)),
  };
  const sonarr = {
    listSeries: vi.fn().mockResolvedValue([series()]),
    lookupSeries: vi.fn().mockResolvedValue([]),
    getSeriesHistory: vi.fn().mockResolvedValue([]),
    getQueue: vi.fn().mockResolvedValue(paged([])),
  };
  const prowlarr = {
    getIndexerStatus: vi.fn().mockResolvedValue(indexerStatus),
  };
  const overseerr = {
    search: vi.fn().mockResolvedValue({ page: 1, totalPages: 1, totalResults: 0, results: [] }),
    getRequest: vi.fn().mockResolvedValue(request(2)),
    getMovie: vi.fn().mockResolvedValue({
      id: DUNE,
      title: 'Dune',
      releaseDate: '2021-10-22',
      mediaInfo: { id: 1, tmdbId: DUNE, status: 3, requests },
    }),
    getTv: vi.fn().mockResolvedValue({
      id: ANDOR_TMDB,
      name: 'Andor',
      firstAirDate: '2022-09-21',
      externalIds: { tvdbId: ANDOR_TVDB },
    }),
  };
  return { radarr, sonarr, prowlarr, overseerr };
}

export const trace = (clients: TraceClients, input: Parameters<typeof traceTitle>[1]) =>
  traceTitle(clients, input, { now: NOW });
export type TraceOutcome = Awaited<ReturnType<typeof traceTitle>>;
export const stage = (result: TraceOutcome, name: string) =>
  result.stages.find((s) => s.stage === name);

/** Radarr's queue answers with one full page and 5000 rows behind it: the scan truncates. */
export function truncateQueue(clients: MockClients, records: unknown[] = []) {
  const others = Array.from({ length: 200 - records.length }, (_, i) =>
    queueRow({ id: 10 + i, movieId: 1000 + i }),
  );
  clients.radarr.getQueue.mockResolvedValue({
    page: 1,
    pageSize: 200,
    totalRecords: 5000,
    records: [...records, ...others],
  });
}

/** A monitored title with nothing grabbed and no indexer failing is told to search. */
export function expectSearchAdvice(result: TraceOutcome, arr: 'radarr' | 'sonarr' = 'radarr') {
  expect(result.firstBrokenLink).toBe('history');
  expect(stage(result, 'history')?.detail).toBe(
    `monitored but nothing grabbed yet; run ${arr}_search_releases`,
  );
}

/** A series whose episodes are scheduled but none has aired. */
export function scheduleSeries(clients: MockClients, status: string) {
  clients.sonarr.listSeries.mockResolvedValue([
    series({
      status,
      statistics: { episodeFileCount: 0, episodeCount: 0, totalEpisodeCount: 8, sizeOnDisk: 0 },
    }),
  ]);
}

/** The queue stage of a grabbed movie with `count` queue items of its own. */
export async function queueStageOf(count: number) {
  const clients = clientsFor({
    history: [event('grabbed', '2026-10-30T10:00:00Z')],
    queue: Array.from({ length: count }, (_, i) => queueRow({ id: i, timeleft: undefined })),
  });
  return stage(await trace(clients, { tmdbId: DUNE }), 'queue');
}

export const apiError = (product: string, status?: number, detail = 'boom') =>
  new ArrApiError({
    product,
    method: 'GET',
    path: '/api/v3/x?apikey=SECRET',
    status,
    detail,
    baseUrl: `http://${product.toLowerCase()}.test`,
  });
