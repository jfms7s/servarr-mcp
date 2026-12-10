import {
  summarizeHistoryRecord as summarizeMovieHistory,
  summarizeQueueRecord as summarizeMovieQueue,
} from '../../radarr/shape.js';
import {
  summarizeHistoryRecord as summarizeSeriesHistory,
  summarizeQueueRecord as summarizeSeriesQueue,
} from '../../sonarr/shape.js';
import type { PagedResponse } from '../../arr/types.js';
import { attempt, day } from './shared.js';
import type {
  ArrRecord,
  DownloadFacts,
  HistoryEvent,
  QueueItem,
  QueueScan,
  Read,
  TraceClients,
  TraceStage,
} from './types.js';

const MAX_EVENTS = 10;
const QUEUE_PAGE_SIZE = 200;
const MAX_QUEUE_PAGES = 10;
const MAX_QUEUE_ITEMS = 20;
const FAILURE_EVENTS = new Set(['downloadfailed', 'importfailed']);
const STUCK_STATES = new Set(['importpending', 'importblocked', 'failedpending']);

const newestFirst = (events: HistoryEvent[]) => events.sort((a, b) => b.date.localeCompare(a.date));

async function readHistory(
  record: ArrRecord,
  clients: TraceClients,
): Promise<Read<HistoryEvent[]>> {
  if (record.arr === 'radarr') {
    const read = await attempt('Radarr', () => clients.radarr!.getMovieHistory(record.id));
    return 'error' in read ? read : { value: newestFirst(read.value.map(summarizeMovieHistory)) };
  }
  const read = await attempt('Sonarr', () => clients.sonarr!.getSeriesHistory(record.id));
  return 'error' in read ? read : { value: newestFirst(read.value.map(summarizeSeriesHistory)) };
}

/** Pages through the queue, keeping the rows `mine` picks. */
async function scanQueue<Row>(
  getPage: (params: { page: number; pageSize: number }) => Promise<PagedResponse<Row>>,
  mine: (row: Row) => boolean,
): Promise<QueueScan<Row>> {
  const items: Row[] = [];
  let rows = 0;
  for (let page = 1; page <= MAX_QUEUE_PAGES; page++) {
    const response = await getPage({ page, pageSize: QUEUE_PAGE_SIZE });
    items.push(...response.records.filter(mine));
    rows += response.records.length;
    if (response.records.length === 0 || page * QUEUE_PAGE_SIZE >= response.totalRecords)
      return { items };
  }
  return { items, truncatedAt: rows };
}

async function readQueue(
  record: ArrRecord,
  clients: TraceClients,
): Promise<Read<QueueScan<QueueItem>>> {
  if (record.arr === 'radarr') {
    const read = await attempt('Radarr', () =>
      scanQueue(
        (params) => clients.radarr!.getQueue(params),
        (row) => row.movieId === record.id,
      ),
    );
    return 'error' in read
      ? read
      : { value: { ...read.value, items: read.value.items.map(summarizeMovieQueue) } };
  }
  const read = await attempt('Sonarr', () =>
    scanQueue(
      (params) => clients.sonarr!.getQueue(params),
      (row) => row.seriesId === record.id,
    ),
  );
  return 'error' in read
    ? read
    : { value: { ...read.value, items: read.value.items.map(summarizeSeriesQueue) } };
}

const isStuck = (item: QueueItem) =>
  STUCK_STATES.has(item.trackedDownloadState?.toLowerCase() ?? '') ||
  (item.statusMessages?.length ?? 0) > 0;

/** The queue stage: stuck items first, at most MAX_QUEUE_ITEMS of them carried. */
function describeQueue(scan: QueueScan<QueueItem>, arr: ArrRecord['arr']): TraceStage {
  const stuck = scan.items.filter(isStuck);
  const shown = [...stuck, ...scan.items.filter((item) => !isStuck(item))].slice(
    0,
    MAX_QUEUE_ITEMS,
  );
  const notes: string[] = [];
  const extra = scan.items.length - shown.length;
  if (extra > 0) notes.push(`+${extra} more`);
  if (scan.truncatedAt !== undefined) notes.push(`queue truncated at ${scan.truncatedAt} rows`);
  const tail = notes.map((note) => `; ${note}`).join('');
  if (stuck.length > 0)
    return {
      stage: 'queue',
      ok: false,
      detail:
        shown
          .filter(isStuck)
          .map(
            (item) =>
              `${item.trackedDownloadState ?? item.status}` +
              (item.statusMessages?.length ? `: ${item.statusMessages.join('; ')}` : '') +
              (item.downloadId
                ? ` (inspect with ${arr}_manual_import downloadId ${item.downloadId})`
                : ''),
          )
          .join(' | ') + tail,
      items: shown,
    };
  return {
    stage: 'queue',
    ok: true,
    detail:
      (shown.length === 0
        ? 'nothing queued'
        : shown
            .map(
              (item) =>
                `${item.status} ${item.percentComplete}%` +
                (item.timeleft ? `, ${item.timeleft} left` : ''),
            )
            .join(' | ')) + tail,
    items: shown,
  };
}

function describeEvent(event: HistoryEvent): string {
  const indexer = event.data?.indexer ? ` from ${event.data.indexer}` : '';
  const message = event.data?.message ? `: ${event.data.message}` : '';
  return `${event.eventType} ${day(event.date)}${event.eventType === 'grabbed' ? indexer : message}`;
}

async function traceIndexers(clients: TraceClients, now: Date): Promise<TraceStage> {
  const prowlarr = clients.prowlarr;
  if (!prowlarr) return { stage: 'indexers', ok: null, detail: 'not configured' };
  const read = await attempt('Prowlarr', () => prowlarr.getIndexerStatus());
  if ('error' in read) return { stage: 'indexers', ok: null, detail: read.error };
  const statuses = read.value;
  const disabled = statuses.filter(
    (s) => s.disabledTill !== undefined && new Date(s.disabledTill).getTime() > now.getTime(),
  );
  if (disabled.length === 0)
    return { stage: 'indexers', ok: true, detail: 'no indexer disabled in Prowlarr' };
  const list = disabled
    .map(
      (s) =>
        `indexer ${s.indexerId} disabled till ${s.disabledTill}` +
        (s.mostRecentFailure ? ` (last failure ${s.mostRecentFailure})` : ''),
    )
    .join('; ');
  return { stage: 'indexers', ok: false, detail: list };
}

function valueOf<T>(read: Read<T>): T | undefined {
  return 'value' in read ? read.value : undefined;
}

/** The newest event, the last grab and the last import in newest-first history. */
function historyFacts(events: HistoryEvent[] | undefined) {
  return {
    latest: events?.[0],
    lastGrab: events?.find((e) => e.eventType === 'grabbed'),
    lastImport: events?.find((e) => /imported$/i.test(e.eventType)),
  };
}

function readFacts(
  record: ArrRecord,
  historyRead: Read<HistoryEvent[]>,
  queueRead: Read<QueueScan<QueueItem>>,
): DownloadFacts {
  const events = valueOf(historyRead);
  const scan = valueOf(queueRead);
  const queued = scan?.items.length ?? 0;
  const queueTruncated = scan?.truncatedAt !== undefined && queued === 0;
  const history = historyFacts(events);
  const readInFull = events !== undefined && scan !== undefined && !queueTruncated;
  const nothingGrabbed = !record.complete && readInFull && !history.lastGrab && queued === 0;
  return {
    events,
    scan,
    queued,
    queueTruncated,
    ...history,
    nothingGrabbed,
    notReleased: nothingGrabbed && record.unreleased !== undefined,
  };
}

function queueStageFor(
  queueRead: Read<QueueScan<QueueItem>>,
  facts: DownloadFacts,
  arr: ArrRecord['arr'],
): TraceStage {
  if ('error' in queueRead) return { stage: 'queue', ok: null, detail: queueRead.error };
  if (facts.queueTruncated)
    return {
      stage: 'queue',
      ok: null,
      detail: `not checked: queue truncated at ${queueRead.value.truncatedAt} rows, none of them for this record`,
    };
  return describeQueue(queueRead.value, arr);
}

/** Why Prowlarr was not asked, in the order the reasons are checked. */
function indexersSkipReason(
  record: ArrRecord,
  facts: DownloadFacts,
  queueStage: TraceStage,
): string {
  if (record.complete) return 'skipped: available';
  if (facts.events === undefined || facts.scan === undefined)
    return 'skipped: history or queue unreadable';
  if (facts.queued > 0) return `skipped: queued (${queueStage.detail})`;
  if (facts.queueTruncated && !facts.lastGrab) return 'skipped: queue truncated';
  if (facts.notReleased) return 'skipped: not released yet';
  return 'skipped: a grab exists';
}

/** Prowlarr is asked only when nothing was grabbed and the title is out. */
async function indexersStage(
  record: ArrRecord,
  facts: DownloadFacts,
  queueStage: TraceStage,
  clients: TraceClients,
  now: Date,
): Promise<TraceStage> {
  if (facts.nothingGrabbed && !facts.notReleased) return traceIndexers(clients, now);
  return {
    stage: 'indexers',
    ok: null,
    detail: indexersSkipReason(record, facts, queueStage),
  };
}

/** A history verdict that overrides the summary: a failure, not released yet, or no grab. */
function historyVerdict(
  record: ArrRecord,
  facts: DownloadFacts,
  indexerStage: TraceStage,
): TraceStage | undefined {
  const { latest, nothingGrabbed, notReleased } = facts;
  if (latest && FAILURE_EVENTS.has(latest.eventType.toLowerCase()))
    return { stage: 'history', ok: false, detail: `latest event ${describeEvent(latest)}` };
  if (notReleased && record.monitored)
    return {
      stage: 'history',
      ok: true,
      detail: `not released yet (${record.unreleased}); nothing to grab until it is`,
    };
  if (nothingGrabbed && record.monitored && indexerStage.ok !== false)
    return {
      stage: 'history',
      ok: false,
      detail: `monitored but nothing grabbed yet; run ${record.arr}_search_releases`,
    };
  return undefined;
}

function historySummary(facts: DownloadFacts, indexerStage: TraceStage): TraceStage {
  const { lastGrab, lastImport, nothingGrabbed } = facts;
  const parts = [
    lastGrab ? `last grab ${describeEvent(lastGrab)}` : 'no grab',
    lastImport ? `last import ${day(lastImport.date)}` : 'no import yet',
  ];
  if (nothingGrabbed && indexerStage.ok === false) parts.push('see indexers');
  return { stage: 'history', ok: true, detail: parts.join(', ') };
}

/** The history stage once both reads are in: what the latest events say about the grab. */
function judgeHistory(
  record: ArrRecord,
  facts: DownloadFacts,
  indexerStage: TraceStage,
): TraceStage {
  return historyVerdict(record, facts, indexerStage) ?? historySummary(facts, indexerStage);
}

function historyStageFor(
  historyRead: Read<HistoryEvent[]>,
  record: ArrRecord,
  facts: DownloadFacts,
  indexerStage: TraceStage,
): TraceStage {
  const stage: TraceStage =
    'error' in historyRead
      ? { stage: 'history', ok: null, detail: historyRead.error }
      : judgeHistory(record, facts, indexerStage);
  if (facts.events) stage.events = facts.events.slice(0, MAX_EVENTS);
  return stage;
}

/** The history, queue and indexers stages for a record the arr holds. */
export async function traceDownload(
  record: ArrRecord,
  clients: TraceClients,
  now: Date,
): Promise<TraceStage[]> {
  const [historyRead, queueRead] = await Promise.all([
    readHistory(record, clients),
    readQueue(record, clients),
  ]);
  const facts = readFacts(record, historyRead, queueRead);
  const queueStage = queueStageFor(queueRead, facts, record.arr);
  const indexerStage = await indexersStage(record, facts, queueStage, clients, now);
  return [historyStageFor(historyRead, record, facts, indexerStage), queueStage, indexerStage];
}
