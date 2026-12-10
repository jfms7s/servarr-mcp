import type { OverseerrClient } from '../../overseerr/client.js';
import type { MediaRequest } from '../../overseerr/types.js';
import type { ProwlarrClient } from '../../prowlarr/client.js';
import type { RadarrClient } from '../../radarr/client.js';
import type {
  summarizeHistoryRecord as summarizeMovieHistory,
  summarizeQueueRecord as summarizeMovieQueue,
} from '../../radarr/shape.js';
import type { SonarrClient } from '../../sonarr/client.js';
import type {
  summarizeHistoryRecord as summarizeSeriesHistory,
  summarizeQueueRecord as summarizeSeriesQueue,
} from '../../sonarr/shape.js';

export type TraceMediaType = 'movie' | 'tv';
export type TraceStageName = 'input' | 'request' | 'record' | 'history' | 'queue' | 'indexers';

export interface TraceClients {
  radarr?: Pick<RadarrClient, 'listMovies' | 'lookupMovie' | 'getMovieHistory' | 'getQueue'>;
  sonarr?: Pick<SonarrClient, 'listSeries' | 'lookupSeries' | 'getSeriesHistory' | 'getQueue'>;
  prowlarr?: Pick<ProwlarrClient, 'getIndexerStatus'>;
  overseerr?: Pick<OverseerrClient, 'search' | 'getRequest' | 'getMovie' | 'getTv'>;
}

export interface TraceInput {
  title?: string;
  tmdbId?: number;
  tvdbId?: number;
  overseerrRequestId?: number;
  mediaType?: TraceMediaType;
}

export type HistoryEvent = ReturnType<typeof summarizeMovieHistory | typeof summarizeSeriesHistory>;
export type QueueItem = ReturnType<typeof summarizeMovieQueue | typeof summarizeSeriesQueue>;

export interface TraceStage {
  stage: TraceStageName;
  /** true passed, false failed, null not checked (product not configured, or not needed). */
  ok: boolean | null;
  detail: string;
  /** History summaries (data redacted), newest first. */
  events?: HistoryEvent[];
  /** Queue summaries for this record. */
  items?: QueueItem[];
}

export interface TraceCandidate {
  mediaType: TraceMediaType;
  tmdbId?: number;
  tvdbId?: number;
  title: string;
  year?: number;
}

export interface TraceResult {
  input: TraceInput;
  mediaType: TraceMediaType | null;
  title?: string;
  stages: TraceStage[];
  /** The first stage with ok: false, or null when nothing failed. */
  firstBrokenLink: TraceStageName | null;
  /** Set when a title matched more than one item: call again with one of these ids. */
  candidates?: TraceCandidate[];
}

export interface TraceOptions {
  /** Injected in tests. */
  now?: Date;
}

export type OverseerrClientLike = NonNullable<TraceClients['overseerr']>;

export type Read<T> = { value: T } | { error: string };

/** The id the trace follows, resolved from whichever input was given. */
export interface Target {
  mediaType: TraceMediaType;
  tmdbId?: number;
  tvdbId?: number;
  title?: string;
  /** Set when the input was an Overseerr request id. */
  request?: MediaRequest;
}

export type Resolved =
  { target: Target } | { fail: string } | { candidates: TraceCandidate[]; total: number };

export interface RequestOutcome {
  stage: TraceStage;
  /** Declined: nothing downstream is meaningful. */
  stop: boolean;
  status?: number;
  /** Status 4 only: the stage as it reads once the arr shows the title on disk. */
  staleFailure?: TraceStage;
}

/** One arr record, reduced to what the later stages need. */
export interface ArrRecord {
  arr: 'radarr' | 'sonarr';
  id: number;
  title: string;
  monitored: boolean;
  complete: boolean;
  /** Set when there is nothing to grab yet: why, for the history stage. */
  unreleased?: string;
  detail: string;
}

export interface QueueScan<T> {
  /** This record's rows. */
  items: T[];
  /** Rows read; set only when the scan stopped at its page limit with more rows left. */
  truncatedAt?: number;
}

/** What the history and queue reads say, and so whether anything was grabbed. */
export interface DownloadFacts {
  events?: HistoryEvent[];
  scan?: QueueScan<QueueItem>;
  queued: number;
  /** A scan that stopped at its limit without finding this record cannot say nothing is queued. */
  queueTruncated: boolean;
  latest?: HistoryEvent;
  lastGrab?: HistoryEvent;
  lastImport?: HistoryEvent;
  /** Only when both reads came back in full can the trace say nothing was grabbed. */
  nothingGrabbed: boolean;
  notReleased: boolean;
}
