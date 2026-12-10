import { describe, expect, it } from 'vitest';
import { CANCELLED_DETAIL, timeoutDetail } from '../../src/http/errors.js';
import {
  DUNE,
  ANDOR_TVDB,
  movie,
  series,
  event,
  queueRow,
  trace,
  stage,
  expectSearchAdvice,
  scheduleSeries,
  apiError,
  clientsFor,
  tvRequest,
} from './trace-fixtures.js';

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
    clients.overseerr.getRequest.mockResolvedValue(tvRequest());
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
      expectSearchAdvice(await trace(clients, { tmdbId: DUNE }));
    },
  );

  it('a movie without isAvailable is not taken as unreleased', async () => {
    const clients = clientsFor({ movies: [movie({ status: 'tba', isAvailable: undefined })] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('history');
  });

  it('an upcoming series with announced episodes is read as unaired', async () => {
    const clients = clientsFor();
    scheduleSeries(clients, 'upcoming');
    const result = await trace(clients, { tvdbId: ANDOR_TVDB });
    expect(stage(result, 'history')?.detail).toBe(
      'not released yet (no episode has aired); nothing to grab until it is',
    );
    expect(result.firstBrokenLink).toBeNull();
    expect(clients.prowlarr.getIndexerStatus).not.toHaveBeenCalled();
  });

  it('a continuing series with scheduled episodes but none aired is read as unaired', async () => {
    const clients = clientsFor();
    scheduleSeries(clients, 'continuing');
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
    expectSearchAdvice(result, 'sonarr');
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
