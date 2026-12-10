import { describe, expect, it } from 'vitest';
import {
  DUNE,
  movie,
  event,
  queueRow,
  request,
  trace,
  stage,
  truncateQueue,
  queueStageOf,
  apiError,
  clientsFor,
} from './trace-fixtures.js';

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

describe('servarr_trace_title queue limits', () => {
  it('carries at most 20 queue items and counts the rest', async () => {
    const queue = await queueStageOf(25);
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
    truncateQueue(clients);
    const result = await trace(clients, { tmdbId: DUNE });
    expect(clients.radarr.getQueue).toHaveBeenCalledTimes(10);
    expect(stage(result, 'queue')).toMatchObject({
      ok: null,
      detail: 'not checked: queue truncated at 2000 rows, none of them for this record',
    });
  });

  it('carries exactly 20 queue items without a count of the rest', async () => {
    const queue = await queueStageOf(20);
    expect(queue?.items).toHaveLength(20);
    expect(queue?.detail).not.toContain('more');
  });

  it('counts the one item past 20', async () => {
    const queue = await queueStageOf(21);
    expect(queue?.items).toHaveLength(20);
    expect(queue?.detail).toMatch(/; \+1 more$/);
  });

  it('a truncated scan with no row for this record leaves the queue unchecked', async () => {
    const clients = clientsFor();
    truncateQueue(clients);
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
    truncateQueue(clients, [queueRow({ id: 1 })]);
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'queue')?.ok).toBe(true);
    expect(stage(result, 'queue')?.detail).toMatch(/; queue truncated at 2000 rows$/);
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
    truncateQueue(clients);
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
