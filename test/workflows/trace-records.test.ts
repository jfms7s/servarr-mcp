import { describe, expect, it, vi } from 'vitest';
import { createTraceTool, type traceTitle } from '../../src/workflows/trace.js';
import {
  DUNE,
  ANDOR_TVDB,
  movie,
  series,
  event,
  paged,
  queueRow,
  trace,
  stage,
  apiError,
  clientsFor,
} from './trace-fixtures.js';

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

describe('createTraceTool', () => {
  it('is a read tool whose description carries the rule table', () => {
    const tool = createTraceTool(clientsFor());
    expect(tool.name).toBe('servarr_trace_title');
    expect(tool.effect).toBe('read');
    expect(tool.description).toContain('firstBrokenLink is the first stage with ok: false');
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
