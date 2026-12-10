import { describe, expect, it, vi } from 'vitest';
import { ArrApiError, CANCELLED_DETAIL, timeoutDetail } from '../../src/http/errors.js';
import { createTraceTool, traceTitle, type TraceClients } from '../../src/workflows/trace.js';

const NOW = new Date('2026-12-06T12:00:00Z');
const DUNE = 438631;
const ANDOR_TMDB = 83867;
const ANDOR_TVDB = 393189;

const movie = (overrides: Record<string, unknown> = {}) => ({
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

const series = (overrides: Record<string, unknown> = {}) => ({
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

const event = (eventType: string, date: string, data: Record<string, string> = {}) => ({
  id: Math.floor(Math.random() * 1e6),
  movieId: 12,
  sourceTitle: 'Dune.2021.1080p',
  eventType,
  date,
  data,
});

const queueRow = (overrides: Record<string, unknown> = {}) => ({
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

const paged = <T>(records: T[]) => ({
  page: 1,
  pageSize: 200,
  totalRecords: records.length,
  records,
});

const request = (status: number, overrides: Record<string, unknown> = {}) => ({
  id: 5,
  status,
  type: 'movie',
  createdAt: '2026-10-30T10:00:00Z',
  updatedAt: '2026-10-31T10:00:00Z',
  requestedBy: { id: 2, displayName: 'Ana' },
  media: { id: 1, tmdbId: DUNE, status: 3 },
  ...overrides,
});

interface Setup {
  movies?: unknown[];
  history?: unknown[];
  queue?: unknown[];
  requests?: unknown[];
  indexerStatus?: unknown[];
}

/** Radarr, Sonarr, Prowlarr and Overseerr mocks; delete a key to leave a product unconfigured. */
function clientsFor(setup: Setup = {}) {
  const radarr = {
    listMovies: vi.fn().mockResolvedValue(setup.movies ?? [movie()]),
    lookupMovie: vi.fn().mockResolvedValue([]),
    getMovieHistory: vi.fn().mockResolvedValue(setup.history ?? []),
    getQueue: vi.fn().mockResolvedValue(paged(setup.queue ?? [])),
  };
  const sonarr = {
    listSeries: vi.fn().mockResolvedValue([series()]),
    lookupSeries: vi.fn().mockResolvedValue([]),
    getSeriesHistory: vi.fn().mockResolvedValue([]),
    getQueue: vi.fn().mockResolvedValue(paged([])),
  };
  const prowlarr = {
    getIndexerStatus: vi.fn().mockResolvedValue(setup.indexerStatus ?? []),
  };
  const overseerr = {
    search: vi.fn().mockResolvedValue({ page: 1, totalPages: 1, totalResults: 0, results: [] }),
    getRequest: vi.fn().mockResolvedValue(request(2)),
    getMovie: vi.fn().mockResolvedValue({
      id: DUNE,
      title: 'Dune',
      releaseDate: '2021-10-22',
      mediaInfo: { id: 1, tmdbId: DUNE, status: 3, requests: setup.requests ?? [request(2)] },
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

const trace = (clients: TraceClients, input: Parameters<typeof traceTitle>[1]) =>
  traceTitle(clients, input, { now: NOW });
const stage = (result: Awaited<ReturnType<typeof traceTitle>>, name: string) =>
  result.stages.find((s) => s.stage === name);

describe('servarr_trace_title firstBrokenLink rules', () => {
  it('input: a title that matches nothing', async () => {
    const clients = clientsFor();
    const result = await trace(clients, { title: 'No Such Film' });
    expect(result.firstBrokenLink).toBe('input');
    expect(result.stages).toHaveLength(1);
    expect(stage(result, 'input')?.detail).toContain('Overseerr search found nothing');
  });

  it('input: an Overseerr request id that does not exist', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockRejectedValue(
      new ArrApiError({
        product: 'Overseerr',
        method: 'GET',
        path: '/request/99',
        status: 404,
        detail: 'Not Found',
      }),
    );
    const result = await trace(clients, { overseerrRequestId: 99 });
    expect(result.firstBrokenLink).toBe('input');
    expect(stage(result, 'input')?.detail).toContain('no request 99');
  });

  it('request: pending approval', async () => {
    const clients = clientsFor({ requests: [request(1)] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('request');
    expect(stage(result, 'request')).toMatchObject({ ok: false });
    expect(stage(result, 'request')?.detail).toContain('pending approval since 2026-10-30');
    // Pending does not stop the trace.
    expect(stage(result, 'record')).toBeDefined();
  });

  it('request: declined stops the trace', async () => {
    const clients = clientsFor({ requests: [request(3)] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('request');
    expect(result.stages.map((s) => s.stage)).toEqual(['request']);
    expect(clients.radarr.listMovies).not.toHaveBeenCalled();
  });

  it('record: no Radarr record for the id (request approved but never sent)', async () => {
    const clients = clientsFor({ movies: [] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('record');
    expect(stage(result, 'record')?.detail).toBe(
      'not in Radarr: the request was approved but never sent',
    );
    expect(result.stages.map((s) => s.stage)).toEqual(['request', 'record']);
    expect(clients.radarr.listMovies).toHaveBeenCalledWith({ tmdbId: DUNE });
  });

  it('record: unmonitored', async () => {
    const clients = clientsFor({ movies: [movie({ monitored: false })] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('record');
    expect(stage(result, 'record')?.detail).toMatch(/^unmonitored: Radarr id 12/);
    // The later stages still run.
    expect(result.stages.map((s) => s.stage)).toEqual([
      'request',
      'record',
      'history',
      'queue',
      'indexers',
    ]);
  });

  it('history: the latest event is a failure', async () => {
    const clients = clientsFor({
      history: [
        event('grabbed', '2026-10-30T10:00:00Z', { indexer: 'Indexer X' }),
        event('downloadFailed', '2026-10-31T10:00:00Z', { message: 'stalled' }),
      ],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('history');
    expect(stage(result, 'history')?.detail).toBe(
      'latest event downloadFailed 2026-10-31: stalled',
    );
  });

  it('queue: an item in importBlocked', async () => {
    const clients = clientsFor({
      history: [event('grabbed', '2026-10-30T10:00:00Z', { indexer: 'Indexer X' })],
      queue: [
        queueRow({
          status: 'completed',
          trackedDownloadStatus: 'warning',
          trackedDownloadState: 'importBlocked',
          statusMessages: [{ title: 'x', messages: ['No files found are eligible for import'] }],
          sizeleft: 0,
        }),
        queueRow({ id: 91, movieId: 99, trackedDownloadState: 'importBlocked' }),
      ],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('queue');
    const queue = stage(result, 'queue');
    expect(queue?.detail).toBe(
      'importBlocked: No files found are eligible for import ' +
        '(inspect with radarr_manual_import downloadId HASH1)',
    );
    // Only this movie's items, as queue summaries.
    expect(queue?.items).toHaveLength(1);
    expect(queue?.items?.[0]).toMatchObject({ id: 90, movieId: 12, percentComplete: 100 });
    expect(stage(result, 'indexers')).toMatchObject({ ok: null, detail: expect.any(String) });
  });

  it('queue: an item with statusMessages in an otherwise ordinary state', async () => {
    const clients = clientsFor({
      history: [event('grabbed', '2026-10-30T10:00:00Z')],
      queue: [queueRow({ statusMessages: [{ messages: ['Sample file'] }] })],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('queue');
  });

  it('indexers: no file, no grab, nothing queued and a Prowlarr indexer disabled', async () => {
    const clients = clientsFor({
      indexerStatus: [
        { id: 1, indexerId: 3, disabledTill: '2026-12-07T00:00:00Z', mostRecentFailure: 'x' },
        { id: 2, indexerId: 4, disabledTill: '2026-12-01T00:00:00Z' },
      ],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('indexers');
    expect(stage(result, 'history')).toMatchObject({ ok: true });
    expect(stage(result, 'indexers')?.detail).toBe(
      'indexer 3 disabled till 2026-12-07T00:00:00Z (last failure x)',
    );
  });

  it('history: no file, no grab, nothing queued and indexers fine', async () => {
    const clients = clientsFor({ indexerStatus: [] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('history');
    expect(stage(result, 'history')?.detail).toBe(
      'monitored but nothing grabbed yet; run radarr_search_releases',
    );
    expect(stage(result, 'indexers')).toMatchObject({ ok: true });
  });

  it('null: a record with its file and no failing queue item is available', async () => {
    const clients = clientsFor({
      movies: [movie({ hasFile: true })],
      history: [
        event('grabbed', '2026-10-30T10:00:00Z', { indexer: 'Indexer X' }),
        event('downloadFolderImported', '2026-10-30T12:00:00Z'),
      ],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBeNull();
    expect(result.title).toBe('Dune (2021)');
    expect(result.stages.at(-1)).toEqual({
      stage: 'indexers',
      ok: null,
      detail: 'skipped: available',
    });
    expect(stage(result, 'history')?.detail).toBe(
      'last grab grabbed 2026-10-30 from Indexer X, last import 2026-10-30',
    );
    expect(clients.prowlarr.getIndexerStatus).not.toHaveBeenCalled();
  });

  it('null: downloading names the progress', async () => {
    const clients = clientsFor({
      history: [event('grabbed', '2026-10-30T10:00:00Z')],
      queue: [queueRow()],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBeNull();
    expect(stage(result, 'queue')?.detail).toBe('downloading 45%, 00:10:00 left');
  });
});

describe('servarr_trace_title with products missing', () => {
  it('Overseerr not configured: a tmdbId trace still returns record, history and queue', async () => {
    const { radarr } = clientsFor({
      movies: [movie({ hasFile: true })],
      history: [event('downloadFolderImported', '2026-10-30T12:00:00Z')],
    });
    const result = await trace({ radarr }, { tmdbId: DUNE });
    expect(result.stages.map((s) => [s.stage, s.ok])).toEqual([
      ['request', null],
      ['record', true],
      ['history', true],
      ['queue', true],
      ['indexers', null],
    ]);
    expect(stage(result, 'request')?.detail).toBe('not configured');
    expect(result.firstBrokenLink).toBeNull();
  });

  it('Prowlarr not configured: no grab fails history, indexers not configured', async () => {
    const { radarr, overseerr } = clientsFor();
    const result = await trace({ radarr, overseerr }, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('history');
    expect(stage(result, 'indexers')).toEqual({
      stage: 'indexers',
      ok: null,
      detail: 'not configured',
    });
  });

  it('the arr for the media type not configured: those stages are skipped, not failed', async () => {
    const { sonarr, overseerr } = clientsFor();
    const result = await trace({ sonarr, overseerr }, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBeNull();
    expect(stage(result, 'record')).toEqual({
      stage: 'record',
      ok: null,
      detail: 'not configured: Radarr',
    });
  });

  it('rejects overseerrRequestId without Overseerr', async () => {
    const { radarr } = clientsFor();
    await expect(trace({ radarr }, { overseerrRequestId: 5 })).rejects.toThrow(
      /overseerrRequestId needs Overseerr/,
    );
  });
});

describe('servarr_trace_title input', () => {
  it('rejects no input and more than one input', async () => {
    const clients = clientsFor();
    await expect(trace(clients, {})).rejects.toThrow(/exactly one/);
    await expect(trace(clients, { tmdbId: DUNE, title: 'Dune' })).rejects.toThrow(/exactly one/);
  });

  it('a title with several matches returns the candidates and stops', async () => {
    const clients = clientsFor();
    clients.overseerr.search.mockResolvedValue({
      page: 1,
      totalPages: 1,
      totalResults: 3,
      results: [
        { id: DUNE, mediaType: 'movie', title: 'Dune', releaseDate: '2021-10-22' },
        { id: 841, mediaType: 'movie', title: 'Dune', releaseDate: '1984-12-14' },
        { id: 1, mediaType: 'person', name: 'Someone' },
        { id: 90228, mediaType: 'tv', name: 'Dune: Prophecy', firstAirDate: '2024-11-17' },
      ],
    });
    const result = await trace(clients, { title: 'Dune', mediaType: 'movie' });
    expect(result.firstBrokenLink).toBeNull();
    expect(result.candidates).toEqual([
      { mediaType: 'movie', tmdbId: DUNE, title: 'Dune', year: 2021 },
      { mediaType: 'movie', tmdbId: 841, title: 'Dune', year: 1984 },
    ]);
    expect(clients.radarr.listMovies).not.toHaveBeenCalled();
  });

  it('a title with one Overseerr match is traced by its tmdb id', async () => {
    const clients = clientsFor({ movies: [movie({ hasFile: true })] });
    clients.overseerr.search.mockResolvedValue({
      page: 1,
      totalPages: 1,
      totalResults: 1,
      results: [{ id: DUNE, mediaType: 'movie', title: 'Dune', releaseDate: '2021-10-22' }],
    });
    const result = await trace(clients, { title: 'Dune' });
    expect(clients.radarr.listMovies).toHaveBeenCalledWith({ tmdbId: DUNE });
    expect(result.mediaType).toBe('movie');
    expect(result.title).toBe('Dune (2021)');
  });

  it('a title without Overseerr goes through the arr lookup', async () => {
    const { radarr, sonarr } = clientsFor();
    sonarr.lookupSeries.mockResolvedValue([{ title: 'Andor', year: 2022, tvdbId: ANDOR_TVDB }]);
    const result = await trace({ radarr, sonarr }, { title: 'Andor' });
    expect(radarr.lookupMovie).toHaveBeenCalledWith('Andor');
    expect(sonarr.listSeries).toHaveBeenCalledWith({ tvdbId: ANDOR_TVDB });
    expect(result.mediaType).toBe('tv');
  });

  it('a tvdbId traces the series in Sonarr', async () => {
    const { sonarr } = clientsFor();
    const result = await trace({ sonarr }, { tvdbId: ANDOR_TVDB });
    expect(result.mediaType).toBe('tv');
    expect(stage(result, 'record')?.detail).toBe(
      'Sonarr id 7, monitored, 12/12 episode files, quality profile 4, root /tv',
    );
    expect(sonarr.getSeriesHistory).toHaveBeenCalledWith(7);
    expect(result.firstBrokenLink).toBeNull();
  });

  it('a TV tmdbId is mapped to a tvdbId through Overseerr', async () => {
    const { sonarr, overseerr } = clientsFor();
    const result = await trace({ sonarr, overseerr }, { tmdbId: ANDOR_TMDB, mediaType: 'tv' });
    expect(overseerr.getTv).toHaveBeenCalledWith(ANDOR_TMDB);
    expect(sonarr.listSeries).toHaveBeenCalledWith({ tvdbId: ANDOR_TVDB });
    expect(result.title).toBe('Andor (2022)');
  });

  it('an Overseerr request id is traced from the request', async () => {
    const clients = clientsFor({ movies: [movie({ hasFile: true })] });
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(clients.overseerr.getRequest).toHaveBeenCalledWith(5);
    expect(clients.radarr.listMovies).toHaveBeenCalledWith({ tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe(
      'request 5 by Ana approved 2026-10-31, media processing',
    );
  });
});

describe('servarr_trace_title history stage', () => {
  it('returns redacted history summaries, newest first and at most 10', async () => {
    const history = Array.from({ length: 12 }, (_, i) =>
      event('grabbed', `2026-10-${String(i + 10).padStart(2, '0')}T10:00:00Z`, {
        indexer: 'Indexer X',
        downloadUrl: 'http://indexer.test/dl?apikey=SECRET',
        nzbInfoUrl: 'http://indexer.test/info',
        guid: 'http://indexer.test/x?apikey=SECRET',
      }),
    );
    const clients = clientsFor({ history, queue: [queueRow()] });
    const result = await trace(clients, { tmdbId: DUNE });
    const events = stage(result, 'history')?.events ?? [];
    expect(events).toHaveLength(10);
    expect(events[0]?.date).toBe('2026-10-21T10:00:00Z');
    for (const e of events) {
      expect(Object.keys(e).sort()).toEqual(
        ['data', 'date', 'eventType', 'id', 'movieId', 'sourceTitle'].sort(),
      );
      expect(e.data).not.toHaveProperty('downloadUrl');
      expect(e.data).not.toHaveProperty('nzbInfoUrl');
    }
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });
});

describe('servarr_trace_title queue stage', () => {
  it('reads every queue page and keeps this record only', async () => {
    const clients = clientsFor({ history: [event('grabbed', '2026-10-30T10:00:00Z')] });
    const page1 = Array.from({ length: 200 }, (_, i) => queueRow({ id: i, movieId: 1000 + i }));
    clients.radarr.getQueue
      .mockResolvedValueOnce({ page: 1, pageSize: 200, totalRecords: 201, records: page1 })
      .mockResolvedValueOnce({
        page: 2,
        pageSize: 200,
        totalRecords: 201,
        records: [queueRow({ id: 500 })],
      });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(clients.radarr.getQueue).toHaveBeenCalledTimes(2);
    expect(stage(result, 'queue')?.items?.map((i) => i.id)).toEqual([500]);
  });
});

const apiError = (product: string, status?: number, detail = 'boom') =>
  new ArrApiError({
    product,
    method: 'GET',
    path: '/api/v3/x?apikey=SECRET',
    status,
    detail,
    baseUrl: `http://${product.toLowerCase()}.test`,
  });

describe('servarr_trace_title when a product call fails', () => {
  const expectNoLeak = (result: unknown) => {
    const text = JSON.stringify(result);
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('.test');
    expect(text).not.toContain('/api/v3');
  };

  it('Prowlarr 401: the indexer stage is not checked, the rest still comes back', async () => {
    const clients = clientsFor();
    clients.prowlarr.getIndexerStatus.mockRejectedValue(apiError('Prowlarr', 401));
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'indexers')).toEqual({
      stage: 'indexers',
      ok: null,
      detail: 'Prowlarr unreachable: HTTP 401',
    });
    expect(result.stages.map((s) => [s.stage, s.ok])).toEqual([
      ['request', true],
      ['record', true],
      ['history', false],
      ['queue', true],
      ['indexers', null],
    ]);
    expect(result.firstBrokenLink).toBe('history');
    expectNoLeak(result);
  });

  it('Overseerr 5xx: the request stage is not checked, the arr stages still run', async () => {
    const clients = clientsFor({
      movies: [movie({ hasFile: true })],
      history: [event('downloadFolderImported', '2026-10-30T12:00:00Z')],
    });
    clients.overseerr.getMovie.mockRejectedValue(apiError('Overseerr', 503));
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')).toEqual({
      stage: 'request',
      ok: null,
      detail: 'Overseerr unreachable: HTTP 503',
    });
    expect(stage(result, 'record')).toMatchObject({ ok: true });
    expect(stage(result, 'history')).toMatchObject({ ok: true });
    expect(result.firstBrokenLink).toBeNull();
    expectNoLeak(result);
  });

  it('arr history timeout: the history stage is not checked, the queue still comes back', async () => {
    const clients = clientsFor({ queue: [queueRow()] });
    clients.radarr.getMovieHistory.mockRejectedValue(
      apiError('Radarr', undefined, 'no response within 30 s'),
    );
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'history')).toEqual({
      stage: 'history',
      ok: null,
      detail: 'Radarr unreachable: timeout',
    });
    expect(stage(result, 'queue')).toMatchObject({
      ok: true,
      detail: 'downloading 45%, 00:10:00 left',
    });
    expect(stage(result, 'indexers')?.detail).toBe('skipped: history or queue unreadable');
    expect(result.firstBrokenLink).toBeNull();
    expect(clients.prowlarr.getIndexerStatus).not.toHaveBeenCalled();
    expectNoLeak(result);
  });

  it('arr queue unreachable: the queue stage is not checked, history still judged', async () => {
    const clients = clientsFor({
      history: [event('downloadFailed', '2026-10-31T10:00:00Z', { message: 'stalled' })],
    });
    clients.radarr.getQueue.mockRejectedValue(apiError('Radarr', undefined, 'ECONNREFUSED'));
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'queue')).toEqual({
      stage: 'queue',
      ok: null,
      detail: 'Radarr unreachable: connection failed',
    });
    expect(result.firstBrokenLink).toBe('history');
    expectNoLeak(result);
  });

  it('the primary arr lookup failing still fails the call', async () => {
    const clients = clientsFor();
    clients.radarr.listMovies.mockRejectedValue(apiError('Radarr', 500));
    await expect(trace(clients, { tmdbId: DUNE })).rejects.toThrow(/Radarr returned 500/);
  });

  it('a bug in a stage read is thrown, not reported as unreachable', async () => {
    const clients = clientsFor();
    clients.radarr.getMovieHistory.mockRejectedValue(new TypeError('x is not a function'));
    await expect(trace(clients, { tmdbId: DUNE })).rejects.toThrow(TypeError);
  });

  it('a malformed history row is thrown, not reported as unreachable', async () => {
    const clients = clientsFor({ history: [null] });
    await expect(trace(clients, { tmdbId: DUNE })).rejects.toThrow(TypeError);
  });

  it('a bug in the Overseerr read is thrown, not reported as unreachable', async () => {
    const clients = clientsFor();
    clients.overseerr.getMovie.mockRejectedValue(new TypeError('boom'));
    await expect(trace(clients, { tmdbId: DUNE })).rejects.toThrow(TypeError);
  });

  it('a bug in the Prowlarr read is thrown, not reported as unreachable', async () => {
    const clients = clientsFor();
    clients.prowlarr.getIndexerStatus.mockRejectedValue(new TypeError('boom'));
    await expect(trace(clients, { tmdbId: DUNE })).rejects.toThrow(TypeError);
  });

  it('client cancellation stops the trace instead of reading as unreachable', async () => {
    const clients = clientsFor();
    clients.radarr.getMovieHistory.mockRejectedValue(
      apiError('Radarr', undefined, CANCELLED_DETAIL),
    );
    await expect(trace(clients, { tmdbId: DUNE })).rejects.toThrow(CANCELLED_DETAIL);
    expect(clients.prowlarr.getIndexerStatus).not.toHaveBeenCalled();
  });

  it('client cancellation of the Overseerr read stops the trace', async () => {
    const clients = clientsFor();
    clients.overseerr.getMovie.mockRejectedValue(
      apiError('Overseerr', undefined, CANCELLED_DETAIL),
    );
    await expect(trace(clients, { tmdbId: DUNE })).rejects.toThrow(CANCELLED_DETAIL);
    expect(clients.radarr.listMovies).not.toHaveBeenCalled();
  });

  it('client cancellation of the TVDB mapping for a TV request stops the trace', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(
      request(2, { type: 'tv', media: { id: 1, tmdbId: ANDOR_TMDB, status: 3 } }),
    );
    clients.overseerr.getTv.mockRejectedValue(apiError('Overseerr', undefined, CANCELLED_DETAIL));
    await expect(trace(clients, { overseerrRequestId: 5 })).rejects.toThrow(CANCELLED_DETAIL);
    expect(clients.sonarr.listSeries).not.toHaveBeenCalled();
  });

  it('a timeout is classified by the shared timeout detail', async () => {
    const clients = clientsFor();
    clients.prowlarr.getIndexerStatus.mockRejectedValue(
      apiError('Prowlarr', undefined, timeoutDetail(30_000)),
    );
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'indexers')?.detail).toBe('Prowlarr unreachable: timeout');
  });
});

describe('servarr_trace_title not released yet', () => {
  it('a series with no aired episode is not flagged as nothing grabbed', async () => {
    const clients = clientsFor();
    clients.sonarr.listSeries.mockResolvedValue([
      series({
        statistics: { episodeFileCount: 0, episodeCount: 0, totalEpisodeCount: 0, sizeOnDisk: 0 },
      }),
    ]);
    const result = await trace(clients, { tvdbId: ANDOR_TVDB });
    expect(stage(result, 'history')).toMatchObject({
      ok: true,
      detail: 'not released yet (no episode has aired); nothing to grab until it is',
    });
    expect(stage(result, 'indexers')).toEqual({
      stage: 'indexers',
      ok: null,
      detail: 'skipped: not released yet',
    });
    expect(result.firstBrokenLink).toBeNull();
    expect(clients.prowlarr.getIndexerStatus).not.toHaveBeenCalled();
  });

  it('an announced movie is not flagged as nothing grabbed', async () => {
    const clients = clientsFor({ movies: [movie({ status: 'announced', isAvailable: false })] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'history')?.detail).toBe(
      'not released yet (Radarr status announced); nothing to grab until it is',
    );
    expect(result.firstBrokenLink).toBeNull();
  });

  it('a movie in cinemas below its minimum availability is not released yet', async () => {
    const clients = clientsFor({ movies: [movie({ status: 'inCinemas', isAvailable: false })] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'history')).toMatchObject({
      ok: true,
      detail:
        'not released yet (in cinemas, below its minimum availability); nothing to grab until it is',
    });
    expect(result.firstBrokenLink).toBeNull();
  });

  it.each(['tba', 'announced'])(
    'a %s movie that Radarr counts as available is still flagged',
    async (status) => {
      const clients = clientsFor({ movies: [movie({ status, isAvailable: true })] });
      const result = await trace(clients, { tmdbId: DUNE });
      expect(result.firstBrokenLink).toBe('history');
      expect(stage(result, 'history')?.detail).toBe(
        'monitored but nothing grabbed yet; run radarr_search_releases',
      );
    },
  );

  it('a movie without isAvailable is not taken as unreleased', async () => {
    const clients = clientsFor({ movies: [movie({ status: 'tba', isAvailable: undefined })] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('history');
  });

  it('an upcoming series with announced episodes is read as unaired', async () => {
    const clients = clientsFor();
    clients.sonarr.listSeries.mockResolvedValue([
      series({
        status: 'upcoming',
        statistics: { episodeFileCount: 0, episodeCount: 0, totalEpisodeCount: 8, sizeOnDisk: 0 },
      }),
    ]);
    const result = await trace(clients, { tvdbId: ANDOR_TVDB });
    expect(stage(result, 'history')?.detail).toBe(
      'not released yet (no episode has aired); nothing to grab until it is',
    );
    expect(result.firstBrokenLink).toBeNull();
    expect(clients.prowlarr.getIndexerStatus).not.toHaveBeenCalled();
  });

  it('a continuing series with scheduled episodes but none aired is read as unaired', async () => {
    const clients = clientsFor();
    clients.sonarr.listSeries.mockResolvedValue([
      series({
        status: 'continuing',
        statistics: { episodeFileCount: 0, episodeCount: 0, totalEpisodeCount: 8, sizeOnDisk: 0 },
      }),
    ]);
    const result = await trace(clients, { tvdbId: ANDOR_TVDB });
    expect(stage(result, 'history')?.detail).toBe(
      'not released yet (no monitored episode has aired); nothing to grab until it is',
    );
    expect(result.firstBrokenLink).toBeNull();
  });

  it('a continuing series with aired episodes and no files is flagged', async () => {
    const clients = clientsFor();
    clients.sonarr.listSeries.mockResolvedValue([
      series({
        status: 'continuing',
        previousAiring: '2026-11-30T02:00:00Z',
        statistics: { episodeFileCount: 0, episodeCount: 3, totalEpisodeCount: 10, sizeOnDisk: 0 },
      }),
    ]);
    const result = await trace(clients, { tvdbId: ANDOR_TVDB });
    expect(stage(result, 'history')?.detail).toBe(
      'monitored but nothing grabbed yet; run sonarr_search_releases',
    );
    expect(result.firstBrokenLink).toBe('history');
  });

  it('a series with files on disk is not read as unaired', async () => {
    const clients = clientsFor();
    clients.sonarr.listSeries.mockResolvedValue([
      series({
        status: 'upcoming',
        statistics: { episodeFileCount: 2, episodeCount: 0, totalEpisodeCount: 0, sizeOnDisk: 9 },
      }),
    ]);
    const result = await trace(clients, { tvdbId: ANDOR_TVDB });
    expect(stage(result, 'history')?.detail).not.toContain('not released yet');
  });

  it('a series without statistics is not read as unaired', async () => {
    const clients = clientsFor();
    clients.sonarr.listSeries.mockResolvedValue([
      series({ status: 'upcoming', statistics: undefined }),
    ]);
    const result = await trace(clients, { tvdbId: ANDOR_TVDB });
    expect(stage(result, 'history')?.detail).not.toContain('not released yet');
  });

  it('a movie in cinemas that Radarr counts as available is still flagged', async () => {
    const clients = clientsFor({ movies: [movie({ status: 'inCinemas', isAvailable: true })] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('history');
  });
});

describe('servarr_trace_title request stage', () => {
  it('a failed request whose title is on disk is not flagged', async () => {
    const clients = clientsFor({ movies: [movie({ hasFile: true })], requests: [request(4)] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')).toEqual({
      stage: 'request',
      ok: true,
      detail:
        'request 5 by Ana marked failed 2026-10-31 in Overseerr, media processing, ' +
        'but the title is on disk; nothing to retry',
    });
    expect(result.firstBrokenLink).toBeNull();
  });

  it('a failed request with nothing on disk is flagged', async () => {
    const clients = clientsFor({ requests: [request(4)] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('request');
    expect(stage(result, 'request')?.detail).toContain('overseerr_retry_request retries it');
  });

  it('names the other pending, declined or failed requests next to the newest', async () => {
    const clients = clientsFor({
      requests: [
        request(1, { id: 3, createdAt: '2026-09-01T10:00:00Z' }),
        request(2, { id: 6, createdAt: '2026-11-01T10:00:00Z' }),
        request(3, { id: 4, createdAt: '2026-09-02T10:00:00Z' }),
        request(5, { id: 2, createdAt: '2026-08-01T10:00:00Z' }),
        request(2, { id: 1, createdAt: '2026-07-01T10:00:00Z' }),
      ],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe(
      'request 6 by Ana approved 2026-10-31, media processing; ' +
        'also 2 other requests: request 3 pending approval, request 4 declined',
    );
  });

  it('rejects a mediaType that contradicts the Overseerr request', async () => {
    const clients = clientsFor();
    await expect(trace(clients, { overseerrRequestId: 5, mediaType: 'tv' })).rejects.toThrow(
      'mediaType tv does not match Overseerr request 5, which is a movie request',
    );
    expect(clients.radarr.listMovies).not.toHaveBeenCalled();
  });

  it('accepts a mediaType that agrees with the Overseerr request', async () => {
    const clients = clientsFor({ movies: [movie({ hasFile: true })] });
    const result = await trace(clients, { overseerrRequestId: 5, mediaType: 'movie' });
    expect(result.mediaType).toBe('movie');
  });
});

describe('servarr_trace_title queue limits', () => {
  it('carries at most 20 queue items and counts the rest', async () => {
    const clients = clientsFor({
      history: [event('grabbed', '2026-10-30T10:00:00Z')],
      queue: Array.from({ length: 25 }, (_, i) => queueRow({ id: i, timeleft: undefined })),
    });
    const result = await trace(clients, { tmdbId: DUNE });
    const queue = stage(result, 'queue');
    expect(queue?.items).toHaveLength(20);
    expect(queue?.detail).toMatch(/; \+5 more$/);
  });

  it('puts stuck items first when capping', async () => {
    const clients = clientsFor({
      history: [event('grabbed', '2026-10-30T10:00:00Z')],
      queue: [
        ...Array.from({ length: 22 }, (_, i) => queueRow({ id: i })),
        queueRow({ id: 99, trackedDownloadState: 'importBlocked', downloadId: 'HASH9' }),
      ],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    const queue = stage(result, 'queue');
    expect(queue?.items?.[0]?.id).toBe(99);
    expect(queue?.detail).toBe(
      'importBlocked (inspect with radarr_manual_import downloadId HASH9); +3 more',
    );
  });

  it('says when the queue scan stopped at its page limit', async () => {
    const clients = clientsFor({ history: [event('grabbed', '2026-10-30T10:00:00Z')] });
    const full = Array.from({ length: 200 }, (_, i) => queueRow({ id: i, movieId: 1000 + i }));
    clients.radarr.getQueue.mockResolvedValue({
      page: 1,
      pageSize: 200,
      totalRecords: 5000,
      records: full,
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(clients.radarr.getQueue).toHaveBeenCalledTimes(10);
    expect(stage(result, 'queue')).toMatchObject({
      ok: null,
      detail: 'not checked: queue truncated at 2000 rows, none of them for this record',
    });
  });

  it('carries exactly 20 queue items without a count of the rest', async () => {
    const clients = clientsFor({
      history: [event('grabbed', '2026-10-30T10:00:00Z')],
      queue: Array.from({ length: 20 }, (_, i) => queueRow({ id: i, timeleft: undefined })),
    });
    const result = await trace(clients, { tmdbId: DUNE });
    const queue = stage(result, 'queue');
    expect(queue?.items).toHaveLength(20);
    expect(queue?.detail).not.toContain('more');
  });

  it('counts the one item past 20', async () => {
    const clients = clientsFor({
      history: [event('grabbed', '2026-10-30T10:00:00Z')],
      queue: Array.from({ length: 21 }, (_, i) => queueRow({ id: i, timeleft: undefined })),
    });
    const result = await trace(clients, { tmdbId: DUNE });
    const queue = stage(result, 'queue');
    expect(queue?.items).toHaveLength(20);
    expect(queue?.detail).toMatch(/; \+1 more$/);
  });

  it('a truncated scan with no row for this record leaves the queue unchecked', async () => {
    const clients = clientsFor();
    const full = Array.from({ length: 200 }, (_, i) => queueRow({ id: i, movieId: 1000 + i }));
    clients.radarr.getQueue.mockResolvedValue({
      page: 1,
      pageSize: 200,
      totalRecords: 5000,
      records: full,
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'queue')).toEqual({
      stage: 'queue',
      ok: null,
      detail: 'not checked: queue truncated at 2000 rows, none of them for this record',
    });
    // No grab in history, but the queue was not read in full: nothing is concluded.
    expect(stage(result, 'history')?.detail).toBe('no grab, no import yet');
    expect(stage(result, 'history')?.ok).toBe(true);
    expect(stage(result, 'indexers')).toEqual({
      stage: 'indexers',
      ok: null,
      detail: 'skipped: queue truncated',
    });
    expect(clients.prowlarr.getIndexerStatus).not.toHaveBeenCalled();
    expect(result.firstBrokenLink).toBeNull();
  });

  it('a truncated scan that found this record still reports its items', async () => {
    const clients = clientsFor({ history: [event('grabbed', '2026-10-30T10:00:00Z')] });
    const full = [
      queueRow({ id: 1 }),
      ...Array.from({ length: 199 }, (_, i) => queueRow({ id: 10 + i, movieId: 1000 + i })),
    ];
    clients.radarr.getQueue.mockResolvedValue({
      page: 1,
      pageSize: 200,
      totalRecords: 5000,
      records: full,
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'queue')?.ok).toBe(true);
    expect(stage(result, 'queue')?.detail).toMatch(/; queue truncated at 2000 rows$/);
  });
});

describe('createTraceTool', () => {
  it('is a read tool whose description carries the rule table', () => {
    const tool = createTraceTool(clientsFor());
    expect(tool.name).toBe('servarr_trace_title');
    expect(tool.effect).toBe('read');
    expect(tool.description).toContain('firstBrokenLink is the first stage with ok: false');
  });
});

describe('servarr_trace_title title lookup without Overseerr', () => {
  it('lists nothing found by the arr lookup as an input failure', async () => {
    const { radarr, sonarr } = clientsFor();
    const result = await trace({ radarr, sonarr }, { title: 'Nope', mediaType: 'tv' });
    expect(result.mediaType).toBe('tv');
    expect(result.firstBrokenLink).toBe('input');
    expect(result.stages).toEqual([
      { stage: 'input', ok: false, detail: 'Radarr/Sonarr lookup found nothing for "Nope"' },
    ]);
    expect(radarr.lookupMovie).not.toHaveBeenCalled();
  });

  it('a movie lookup match is traced with its year in the title', async () => {
    const { radarr, sonarr } = clientsFor({ movies: [] });
    radarr.lookupMovie.mockResolvedValue([{ title: 'Dune', year: 2021, tmdbId: DUNE }]);
    const result = await trace({ radarr, sonarr }, { title: 'Dune', mediaType: 'movie' });
    expect(sonarr.lookupSeries).not.toHaveBeenCalled();
    expect(radarr.listMovies).toHaveBeenCalledWith({ tmdbId: DUNE });
    expect(result.title).toBe('Dune (2021)');
    expect(stage(result, 'record')?.detail).toBe('not in Radarr');
  });

  it('a match without a year keeps the bare title', async () => {
    const { radarr } = clientsFor({ movies: [] });
    radarr.lookupMovie.mockResolvedValue([{ title: 'Dune', year: 0, tmdbId: DUNE }]);
    const result = await trace({ radarr }, { title: 'Dune' });
    expect(result.title).toBe('Dune');
  });

  it('more than ten matches list ten candidates and say so', async () => {
    const { radarr } = clientsFor();
    radarr.lookupMovie.mockResolvedValue(
      Array.from({ length: 12 }, (_, i) => ({ title: `Dune ${i}`, year: 2000 + i, tmdbId: i + 1 })),
    );
    const result = await trace({ radarr }, { title: 'Dune' });
    expect(result.stages).toEqual([
      {
        stage: 'input',
        ok: null,
        detail:
          '"Dune" matched 12 titles (first 10 listed): ' +
          'call again with the tmdbId or tvdbId of one candidate',
      },
    ]);
    expect(result.candidates).toHaveLength(10);
    expect(result.mediaType).toBeNull();
    expect(result.title).toBeUndefined();
  });

  it('a few matches do not mention a listing limit', async () => {
    const { radarr, sonarr } = clientsFor();
    radarr.lookupMovie.mockResolvedValue([{ title: 'Dune', year: 2021, tmdbId: DUNE }]);
    sonarr.lookupSeries.mockResolvedValue([{ title: 'Dune', year: 0, tvdbId: 5 }]);
    const result = await trace({ radarr, sonarr }, { title: 'Dune' });
    expect(stage(result, 'input')?.detail).toBe(
      '"Dune" matched 2 titles: call again with the tmdbId or tvdbId of one candidate',
    );
    expect(result.candidates).toEqual([
      { mediaType: 'movie', tmdbId: DUNE, title: 'Dune', year: 2021 },
      { mediaType: 'tv', tvdbId: 5, title: 'Dune', year: undefined },
    ]);
  });
});

describe('servarr_trace_title title search through Overseerr', () => {
  it('a single tv result without a date is traced by its tmdb id', async () => {
    const clients = clientsFor();
    clients.overseerr.search.mockResolvedValue({
      page: 1,
      totalPages: 1,
      totalResults: 1,
      results: [{ id: ANDOR_TMDB, mediaType: 'tv', name: 'Andor' }],
    });
    const result = await trace(clients, { title: 'Andor', mediaType: 'tv' });
    expect(result.mediaType).toBe('tv');
    expect(clients.overseerr.getTv).toHaveBeenCalledWith(ANDOR_TMDB);
    expect(clients.sonarr.listSeries).toHaveBeenCalledWith({ tvdbId: ANDOR_TVDB });
  });

  it('a nameless result is listed with an empty title', async () => {
    const clients = clientsFor();
    clients.overseerr.search.mockResolvedValue({
      page: 1,
      totalPages: 1,
      totalResults: 2,
      results: [
        { id: 1, mediaType: 'movie' },
        { id: 2, mediaType: 'movie', title: 'B' },
      ],
    });
    const result = await trace(clients, { title: 'x' });
    expect(result.candidates?.[0]).toEqual({
      mediaType: 'movie',
      tmdbId: 1,
      title: '',
      year: undefined,
    });
  });
});

describe('servarr_trace_title Overseerr request id', () => {
  const tvRequest = (overrides: Record<string, unknown> = {}) =>
    request(2, {
      type: 'tv',
      media: { id: 1, tmdbId: ANDOR_TMDB, status: 3 },
      ...overrides,
    });

  it('rethrows an Overseerr error other than not found', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockRejectedValue(apiError('Overseerr', 500));
    await expect(trace(clients, { overseerrRequestId: 5 })).rejects.toThrow(
      /Overseerr returned 500/,
    );
  });

  it('a tv request maps its TVDB id through Overseerr and names the series', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(tvRequest());
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(result.mediaType).toBe('tv');
    expect(clients.overseerr.getTv).toHaveBeenCalledWith(ANDOR_TMDB);
    expect(clients.sonarr.listSeries).toHaveBeenCalledWith({ tvdbId: ANDOR_TVDB });
    expect(result.title).toBe('Andor (2022)');
    expect(stage(result, 'request')?.detail).toBe(
      'request 5 by Ana approved 2026-10-31, media processing',
    );
  });

  it('a tv request that already carries its TVDB id does not ask Overseerr again', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(
      tvRequest({ media: { id: 1, tmdbId: ANDOR_TMDB, tvdbId: ANDOR_TVDB, status: 3 } }),
    );
    await trace(clients, { overseerrRequestId: 5 });
    expect(clients.overseerr.getTv).not.toHaveBeenCalled();
    expect(clients.sonarr.listSeries).toHaveBeenCalledWith({ tvdbId: ANDOR_TVDB });
  });

  it('a TVDB mapping that fails leaves the record stage to say it has no TVDB id', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(tvRequest());
    clients.overseerr.getTv.mockRejectedValue(apiError('Overseerr', 503));
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(stage(result, 'request')?.ok).toBe(true);
    expect(stage(result, 'record')).toEqual({
      stage: 'record',
      ok: false,
      detail:
        'no TVDB id to find the series by: pass tvdbId (Overseerr maps a TMDB id when configured)',
    });
    expect(clients.sonarr.listSeries).not.toHaveBeenCalled();
  });

  it('a TVDB mapping from externalIds is used when mediaInfo has none', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(tvRequest());
    clients.overseerr.getTv.mockResolvedValue({
      id: ANDOR_TMDB,
      name: 'Andor',
      mediaInfo: { id: 1, tmdbId: ANDOR_TMDB, status: 3, tvdbId: 4242 },
      externalIds: { tvdbId: ANDOR_TVDB },
    });
    await trace(clients, { overseerrRequestId: 5 });
    expect(clients.sonarr.listSeries).toHaveBeenCalledWith({ tvdbId: 4242 });
  });

  it('infers tv from the media type when the request has no type', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(
      tvRequest({
        type: undefined,
        media: { id: 1, tmdbId: ANDOR_TMDB, tvdbId: ANDOR_TVDB, mediaType: 'tv', status: 3 },
      }),
    );
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(result.mediaType).toBe('tv');
  });

  it('with no type anywhere, a TVDB id means tv', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(
      request(2, { type: undefined, media: { id: 1, tvdbId: ANDOR_TVDB, status: 3 } }),
    );
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(result.mediaType).toBe('tv');
  });

  it('with no type anywhere, the given mediaType wins over the TVDB guess', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(
      request(2, { type: undefined, media: { id: 1, tmdbId: DUNE, tvdbId: 9, status: 3 } }),
    );
    const result = await trace(clients, { overseerrRequestId: 5, mediaType: 'movie' });
    expect(result.mediaType).toBe('movie');
  });

  it('with no type anywhere and no TVDB id, it is a movie', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(
      request(2, { type: undefined, media: { id: 1, tmdbId: DUNE, status: 3 } }),
    );
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(result.mediaType).toBe('movie');
  });

  it('a request without media cannot be followed to a movie', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(request(2, { media: undefined }));
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(stage(result, 'record')).toEqual({
      stage: 'record',
      ok: false,
      detail: 'no TMDB id to find the movie by',
    });
    expect(result.firstBrokenLink).toBe('record');
    expect(clients.radarr.listMovies).not.toHaveBeenCalled();
  });
});

describe('servarr_trace_title request lookup by id', () => {
  it('a tvdbId with Overseerr configured leaves the request stage unchecked', async () => {
    const clients = clientsFor();
    const result = await trace(clients, { tvdbId: ANDOR_TVDB });
    expect(stage(result, 'request')).toEqual({
      stage: 'request',
      ok: null,
      detail: 'not checked: Overseerr finds requests by TMDB id; pass tmdbId with mediaType tv',
    });
    expect(clients.overseerr.getTv).not.toHaveBeenCalled();
  });

  it('rejects a tvdbId with mediaType movie', async () => {
    await expect(trace(clientsFor(), { tvdbId: ANDOR_TVDB, mediaType: 'movie' })).rejects.toThrow(
      'tvdbId is a series id: leave out mediaType or set it to tv',
    );
  });

  it('a movie Overseerr does not know reads as not found', async () => {
    const clients = clientsFor();
    clients.overseerr.getMovie.mockRejectedValue(apiError('Overseerr', 404));
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')).toEqual({
      stage: 'request',
      ok: null,
      detail: `Overseerr has no movie with TMDB id ${DUNE}`,
    });
  });

  it('a show Overseerr does not know reads as not found', async () => {
    const clients = clientsFor();
    clients.overseerr.getTv.mockRejectedValue(apiError('Overseerr', 404));
    const result = await trace(clients, { tmdbId: ANDOR_TMDB, mediaType: 'tv' });
    expect(stage(result, 'request')).toEqual({
      stage: 'request',
      ok: null,
      detail: `Overseerr has no tv with TMDB id ${ANDOR_TMDB}`,
    });
    expect(clients.sonarr.listSeries).not.toHaveBeenCalled();
  });

  it('a show with requests is judged and named without a year when it has no air date', async () => {
    const clients = clientsFor();
    clients.overseerr.getTv.mockResolvedValue({
      id: ANDOR_TMDB,
      name: 'Andor',
      mediaInfo: {
        id: 1,
        tmdbId: ANDOR_TMDB,
        tvdbId: ANDOR_TVDB,
        status: 5,
        requests: [request(2, { type: 'tv' })],
      },
    });
    const result = await trace(clients, { tmdbId: ANDOR_TMDB, mediaType: 'tv' });
    expect(result.title).toBe('Andor');
    expect(stage(result, 'request')?.detail).toBe(
      'request 5 by Ana approved 2026-10-31, media available',
    );
  });

  it('a movie without a release date is named without a year', async () => {
    const clients = clientsFor({ movies: [] });
    clients.overseerr.getMovie.mockResolvedValue({ id: DUNE, title: 'Dune' });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.title).toBe('Dune');
    expect(stage(result, 'request')?.detail).toBe(
      'no Overseerr request (added directly, or never requested)',
    );
    expect(stage(result, 'record')?.detail).toBe('not in Radarr');
  });
});

describe('servarr_trace_title shows without a TVDB id', () => {
  const noTvdb =
    'no TVDB id to find the series by: pass tvdbId (Overseerr maps a TMDB id when configured)';

  it('a tmdbId that Overseerr cannot map to a TVDB id fails the record stage', async () => {
    const clients = clientsFor();
    clients.overseerr.getTv.mockResolvedValue({ id: ANDOR_TMDB, name: 'Andor' });
    const result = await trace(clients, { tmdbId: ANDOR_TMDB, mediaType: 'tv' });
    expect(stage(result, 'record')?.detail).toBe(noTvdb);
  });

  it('a request whose show Overseerr cannot map to a TVDB id fails the record stage', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(
      request(2, { type: 'tv', media: { id: 1, tmdbId: ANDOR_TMDB, status: 3 } }),
    );
    clients.overseerr.getTv.mockResolvedValue({ id: ANDOR_TMDB, name: 'Andor' });
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(stage(result, 'record')?.detail).toBe(noTvdb);
  });
});

describe('servarr_trace_title request wording', () => {
  it('names a request by its username, with no media status', async () => {
    const clients = clientsFor();
    clients.overseerr.getMovie.mockResolvedValue({
      id: DUNE,
      title: 'Dune',
      mediaInfo: {
        id: 1,
        tmdbId: DUNE,
        requests: [request(2, { requestedBy: { id: 2, username: 'ana' }, media: undefined })],
      },
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe('request 5 by ana approved 2026-10-31');
  });

  it('a request nobody is named on carries no requester', async () => {
    const clients = clientsFor({ requests: [request(2, { requestedBy: undefined })] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe(
      'request 5 approved 2026-10-31, media processing',
    );
  });

  it('an unknown request or media status is printed as its number', async () => {
    const clients = clientsFor({ requests: [request(9, { media: undefined })] });
    clients.overseerr.getMovie.mockResolvedValue({
      id: DUNE,
      title: 'Dune',
      mediaInfo: { id: 1, tmdbId: DUNE, status: 42, requests: [request(9, { media: undefined })] },
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')).toEqual({
      stage: 'request',
      ok: true,
      detail: 'request 5 by Ana status 9 2026-10-31, media 42',
    });
  });

  it('the media status of the request itself is used when the media info has none', async () => {
    const clients = clientsFor();
    clients.overseerr.getMovie.mockResolvedValue({
      id: DUNE,
      title: 'Dune',
      mediaInfo: { id: 1, tmdbId: DUNE, requests: [request(2)] },
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe(
      'request 5 by Ana approved 2026-10-31, media processing',
    );
  });

  it('says "other request" for a single older one and keeps a failed one', async () => {
    const clients = clientsFor({
      requests: [
        request(2, { id: 6, createdAt: '2026-11-01T10:00:00Z' }),
        request(4, { id: 3, createdAt: '2026-09-01T10:00:00Z' }),
      ],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe(
      'request 6 by Ana approved 2026-10-31, media processing; ' +
        'also 1 other request: request 3 failed',
    );
  });

  it('a pending request names its approval route and any older request', async () => {
    const clients = clientsFor({
      requests: [
        request(1, { id: 8, createdAt: '2026-11-01T10:00:00Z' }),
        request(3, { id: 3, createdAt: '2026-09-01T10:00:00Z' }),
      ],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe(
      'request 8 by Ana pending approval since 2026-11-01; approve it with ' +
        'overseerr_update_request_status; also 1 other request: request 3 declined',
    );
  });

  it('a declined request names the day it was declined', async () => {
    const clients = clientsFor({ requests: [request(3)] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')).toEqual({
      stage: 'request',
      ok: false,
      detail: 'request 5 by Ana declined 2026-10-31',
    });
  });

  it('a request with no dates reads as an unknown date', async () => {
    const clients = clientsFor({
      requests: [request(2, { updatedAt: undefined, requestedBy: undefined })],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe(
      'request 5 approved unknown date, media processing',
    );
  });
});

describe('servarr_trace_title Sonarr records', () => {
  it('a series that is not in Sonarr fails the record stage', async () => {
    const clients = clientsFor();
    clients.sonarr.listSeries.mockResolvedValue([]);
    const result = await trace(clients, { tvdbId: ANDOR_TVDB });
    expect(stage(result, 'record')).toEqual({
      stage: 'record',
      ok: false,
      detail: 'not in Sonarr',
    });
    expect(result.stages.map((s) => s.stage)).toEqual(['request', 'record']);
    expect(result.title).toBeUndefined();
  });

  it('a movie not in Radarr is not blamed on an unsent request without one', async () => {
    const { radarr } = clientsFor({ movies: [] });
    const result = await trace({ radarr }, { tmdbId: DUNE });
    expect(stage(result, 'record')?.detail).toBe('not in Radarr');
  });

  it('the Sonarr stages are skipped when Sonarr is not configured', async () => {
    const { radarr } = clientsFor();
    const result = await trace({ radarr }, { tvdbId: ANDOR_TVDB });
    expect(result.stages.map((s) => [s.stage, s.ok, s.detail])).toEqual([
      ['request', null, 'not configured'],
      ['record', null, 'not configured: Sonarr'],
      ['history', null, 'not configured: Sonarr'],
      ['queue', null, 'not configured: Sonarr'],
      ['indexers', null, 'not configured: Sonarr'],
    ]);
    expect(result.title).toBeUndefined();
  });

  it('an incomplete, unmonitored series names the missing episodes and has no root', async () => {
    const clients = clientsFor();
    clients.sonarr.listSeries.mockResolvedValue([
      series({
        monitored: false,
        rootFolderPath: undefined,
        previousAiring: '2026-11-30T02:00:00Z',
        statistics: { episodeFileCount: 5, episodeCount: 12, sizeOnDisk: 1 },
      }),
    ]);
    const result = await trace(clients, { tvdbId: ANDOR_TVDB });
    expect(stage(result, 'record')).toEqual({
      stage: 'record',
      ok: false,
      detail:
        'unmonitored: Sonarr id 7, unmonitored, 5/12 episode files, quality profile 4' +
        '; sonarr_get_wanted_missing or sonarr_list_episodes name the missing ones',
    });
    expect(result.title).toBe('Andor (2022)');
  });

  it('a series without statistics counts zero episode files', async () => {
    const clients = clientsFor();
    clients.sonarr.listSeries.mockResolvedValue([series({ statistics: undefined })]);
    const result = await trace(clients, { tvdbId: ANDOR_TVDB });
    expect(stage(result, 'record')?.detail).toBe(
      'Sonarr id 7, monitored, 0/0 episode files, quality profile 4, root /tv' +
        '; sonarr_get_wanted_missing or sonarr_list_episodes name the missing ones',
    );
  });

  it('reads Sonarr history and queue for the series', async () => {
    const clients = clientsFor();
    clients.sonarr.getSeriesHistory.mockResolvedValue([
      { ...event('grabbed', '2026-10-30T10:00:00Z', { indexer: 'Indexer X' }), seriesId: 7 },
      { ...event('downloadFolderImported', '2026-10-31T10:00:00Z'), seriesId: 7 },
    ]);
    clients.sonarr.getQueue.mockResolvedValue(
      paged([
        { ...queueRow({ id: 1, trackedDownloadState: 'importBlocked' }), seriesId: 7 },
        { ...queueRow({ id: 2 }), seriesId: 8 },
      ]),
    );
    const result = await trace(clients, { tvdbId: ANDOR_TVDB });
    expect(stage(result, 'history')?.detail).toBe(
      'last grab grabbed 2026-10-30 from Indexer X, last import 2026-10-31',
    );
    expect(stage(result, 'history')?.events?.map((e) => e.eventType)).toEqual([
      'downloadFolderImported',
      'grabbed',
    ]);
    expect(stage(result, 'queue')).toMatchObject({
      ok: false,
      detail: 'importBlocked (inspect with sonarr_manual_import downloadId HASH1)',
    });
    expect(stage(result, 'queue')?.items).toHaveLength(1);
    expect(result.firstBrokenLink).toBe('queue');
  });

  it('Sonarr history and queue that fail are reported against Sonarr', async () => {
    const clients = clientsFor();
    clients.sonarr.listSeries.mockResolvedValue([
      series({ statistics: { episodeFileCount: 5, episodeCount: 12, sizeOnDisk: 1 } }),
    ]);
    clients.sonarr.getSeriesHistory.mockRejectedValue(apiError('Sonarr', 502));
    clients.sonarr.getQueue.mockRejectedValue(apiError('Sonarr', undefined, 'ECONNREFUSED'));
    const result = await trace(clients, { tvdbId: ANDOR_TVDB });
    expect(stage(result, 'history')).toEqual({
      stage: 'history',
      ok: null,
      detail: 'Sonarr unreachable: HTTP 502',
    });
    expect(stage(result, 'queue')).toEqual({
      stage: 'queue',
      ok: null,
      detail: 'Sonarr unreachable: connection failed',
    });
    expect(stage(result, 'indexers')?.detail).toBe('skipped: history or queue unreadable');
  });
});

describe('servarr_trace_title history and indexer wording', () => {
  const grabbed = [event('grabbed', '2026-10-30T10:00:00Z', { indexer: 'Indexer X' })];

  it('a failed import without a message names only the day', async () => {
    const clients = clientsFor({ history: [event('importFailed', '2026-10-31T10:00:00Z')] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'history')).toMatchObject({
      ok: false,
      detail: 'latest event importFailed 2026-10-31',
    });
  });

  it('a grab with no indexer named reads without a source', async () => {
    const clients = clientsFor({
      movies: [movie({ hasFile: true })],
      history: [event('grabbed', '2026-10-30T10:00:00Z')],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'history')?.detail).toBe('last grab grabbed 2026-10-30, no import yet');
  });

  it('a grab that exists with nothing queued skips the indexers as a grab exists', async () => {
    const clients = clientsFor({ history: grabbed });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'indexers')).toEqual({
      stage: 'indexers',
      ok: null,
      detail: 'skipped: a grab exists',
    });
    expect(stage(result, 'history')?.detail).toBe(
      'last grab grabbed 2026-10-30 from Indexer X, no import yet',
    );
    expect(result.firstBrokenLink).toBeNull();
  });

  it('a queued item skips the indexers and quotes the queue detail', async () => {
    const clients = clientsFor({ queue: [queueRow()] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'indexers')).toEqual({
      stage: 'indexers',
      ok: null,
      detail: 'skipped: queued (downloading 45%, 00:10:00 left)',
    });
    expect(clients.prowlarr.getIndexerStatus).not.toHaveBeenCalled();
  });

  it('an unreadable queue skips the indexers', async () => {
    const clients = clientsFor({ history: grabbed });
    clients.radarr.getQueue.mockRejectedValue(apiError('Radarr', 500));
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'indexers')?.detail).toBe('skipped: history or queue unreadable');
  });

  it('a truncated scan with a grab in history says a grab exists', async () => {
    const clients = clientsFor({ history: grabbed });
    const full = Array.from({ length: 200 }, (_, i) => queueRow({ id: i, movieId: 1000 + i }));
    clients.radarr.getQueue.mockResolvedValue({
      page: 1,
      pageSize: 200,
      totalRecords: 5000,
      records: full,
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'indexers')?.detail).toBe('skipped: a grab exists');
  });

  it('a disabled indexer is pointed at from the history stage', async () => {
    const clients = clientsFor({
      indexerStatus: [{ id: 1, indexerId: 3, disabledTill: '2026-12-07T00:00:00Z' }],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'indexers')).toMatchObject({
      ok: false,
      detail: 'indexer 3 disabled till 2026-12-07T00:00:00Z',
    });
    expect(stage(result, 'history')).toMatchObject({
      ok: true,
      detail: 'no grab, no import yet, see indexers',
    });
  });

  it('indexers without a disabledTill are not counted as disabled', async () => {
    const clients = clientsFor({ indexerStatus: [{ id: 1, indexerId: 3 }] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'indexers')).toEqual({
      stage: 'indexers',
      ok: true,
      detail: 'no indexer disabled in Prowlarr',
    });
  });

  it('an unmonitored record with nothing grabbed is not told to search', async () => {
    const clients = clientsFor({ movies: [movie({ monitored: false })] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'history')).toMatchObject({ ok: true, detail: 'no grab, no import yet' });
  });

  it('an unmonitored unreleased record skips the indexers as not released', async () => {
    const clients = clientsFor({
      movies: [movie({ monitored: false, status: 'tba', isAvailable: false })],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'indexers')?.detail).toBe('skipped: not released yet');
    expect(stage(result, 'history')?.detail).toBe('no grab, no import yet');
  });

  it('a movie with an unrecognised status that Radarr marks unavailable is flagged', async () => {
    const clients = clientsFor({ movies: [movie({ status: 'released', isAvailable: false })] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('history');
  });

  it('a movie with no root folder has none in its detail', async () => {
    const clients = clientsFor({ movies: [movie({ rootFolderPath: undefined, hasFile: true })] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'record')?.detail).toBe(
      'Radarr id 12, monitored, file on disk, quality profile 4',
    );
  });

  it('an unmonitored movie with no file says so', async () => {
    const clients = clientsFor({ movies: [movie({ monitored: false })] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'record')?.detail).toBe(
      'unmonitored: Radarr id 12, unmonitored, no file, quality profile 4, root /movies',
    );
  });

  it('a stale Overseerr failure is kept when the title is not on disk', async () => {
    const clients = clientsFor({ requests: [request(4)], history: grabbed });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')).toMatchObject({ ok: false });
  });
});

describe('servarr_trace_title queue wording', () => {
  const grabbed = [event('grabbed', '2026-10-30T10:00:00Z')];

  it('a stuck item without a tracked state or download id reads its status and messages', async () => {
    const clients = clientsFor({
      history: grabbed,
      queue: [
        queueRow({
          trackedDownloadState: undefined,
          downloadId: undefined,
          statusMessages: [{ messages: ['a', 'b'] }],
        }),
      ],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'queue')?.detail).toBe('downloading: a; b');
  });

  it('several stuck items are joined and the truncation note follows', async () => {
    const clients = clientsFor({ history: grabbed });
    const filler = Array.from({ length: 198 }, (_, i) =>
      queueRow({ id: 10 + i, movieId: 1000 + i }),
    );
    const mine = [
      queueRow({ id: 1, trackedDownloadState: 'importPending', downloadId: 'H1' }),
      queueRow({ id: 2, trackedDownloadState: 'failedPending', downloadId: undefined }),
    ];
    clients.radarr.getQueue.mockImplementation(async ({ page }: { page: number }) => ({
      page,
      pageSize: 200,
      totalRecords: 5000,
      records: page === 1 ? [...mine, ...filler] : filler,
    }));
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'queue')).toMatchObject({
      ok: false,
      detail:
        'importPending (inspect with radarr_manual_import downloadId H1) | failedPending' +
        '; queue truncated at 1982 rows',
    });
  });

  it('an empty queue for a finished record says nothing is queued', async () => {
    const clients = clientsFor({ movies: [movie({ hasFile: true })], history: grabbed });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'queue')).toEqual({
      stage: 'queue',
      ok: true,
      detail: 'nothing queued',
      items: [],
    });
  });

  it('a download with no timeleft prints its progress alone', async () => {
    const clients = clientsFor({
      history: grabbed,
      queue: [queueRow({ timeleft: undefined })],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'queue')?.detail).toBe('downloading 45%');
  });
});

describe('createTraceTool handler', () => {
  it('runs the trace for the given input', async () => {
    const clients = clientsFor({ movies: [movie({ hasFile: true })] });
    const tool = createTraceTool(clients);
    const result = (await tool.handler({ tmdbId: DUNE })) as Awaited<ReturnType<typeof traceTitle>>;
    expect(result.mediaType).toBe('movie');
    expect(result.stages.map((s) => s.stage)).toEqual([
      'request',
      'record',
      'history',
      'queue',
      'indexers',
    ]);
  });
});

describe('servarr_trace_title call order', () => {
  it('reads history and queue in parallel after the record, and Prowlarr last', async () => {
    const order: string[] = [];
    const clients = clientsFor();
    const gate = <T>(name: string, value: T) =>
      vi.fn(async () => {
        order.push(`${name} start`);
        await Promise.resolve();
        order.push(`${name} end`);
        return value;
      });
    clients.radarr.getMovieHistory = gate('history', []);
    clients.radarr.getQueue = gate('queue', paged([]));
    clients.prowlarr.getIndexerStatus = gate('indexers', []);
    await trace(clients, { tmdbId: DUNE });
    expect(order).toEqual([
      'history start',
      'queue start',
      'history end',
      'queue end',
      'indexers start',
      'indexers end',
    ]);
  });
});
