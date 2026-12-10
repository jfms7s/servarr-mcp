import { describe, expect, it } from 'vitest';
import { ArrApiError } from '../../src/http/errors.js';
import {
  DUNE,
  movie,
  event,
  queueRow,
  request,
  trace,
  stage,
  expectSearchAdvice,
  clientsFor,
} from './trace-fixtures.js';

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
    expectSearchAdvice(result);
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
