import { describe, expect, it, vi } from 'vitest';
import { ArrApiError } from '../../src/http/errors.js';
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

describe('createTraceTool', () => {
  it('is a read tool whose description carries the rule table', () => {
    const tool = createTraceTool(clientsFor());
    expect(tool.name).toBe('servarr_trace_title');
    expect(tool.effect).toBe('read');
    expect(tool.description).toContain('firstBrokenLink is the first stage with ok: false');
  });
});
