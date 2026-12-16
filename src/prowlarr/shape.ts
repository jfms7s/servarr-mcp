import type {
  Application,
  DownloadClient,
  HistoryRecord,
  Indexer,
  IndexerStats,
  IndexerStatus,
  Release,
} from './types.js';
import { redactHistoryData } from '../arr/redact.js';

interface ReleaseSummary {
  guid: string;
  title: string;
  indexer: string;
  indexerId: number;
  sizeGb: number;
  seeders?: number;
  leechers?: number;
  publishDate: string;
  protocol: string;
  categories?: string[];
}

export function summarizeRelease(release: Release): ReleaseSummary {
  return {
    guid: release.guid,
    title: release.title,
    indexer: release.indexer,
    indexerId: release.indexerId,
    sizeGb: Math.round((release.size / 1024 ** 3) * 100) / 100,
    seeders: release.seeders,
    leechers: release.leechers,
    publishDate: release.publishDate,
    protocol: release.protocol,
    categories: release.categories?.map((category) => category.name),
  };
}

// Shape in the tools, not the client: prowlarr_test_indexer round-trips fields[] untouched.

interface IndexerSummary {
  id: number;
  name: string;
  protocol: string;
  enable: boolean;
  priority: number;
  privacy?: string;
  categoryCount: number;
}

export function summarizeIndexer(indexer: Indexer): IndexerSummary {
  return {
    id: indexer.id,
    name: indexer.name,
    protocol: indexer.protocol,
    enable: indexer.enable,
    priority: indexer.priority,
    privacy: indexer.privacy,
    categoryCount: indexer.capabilities?.categories?.length ?? 0,
  };
}

interface IndexerDetail extends IndexerSummary {
  appProfileId?: number;
  tags: number[];
  fields: Array<{ name: string; value?: unknown }>;
}

export function summarizeIndexerDetail(indexer: Indexer): IndexerDetail {
  return {
    ...summarizeIndexer(indexer),
    appProfileId: indexer.appProfileId,
    tags: indexer.tags ?? [],
    fields: (indexer.fields ?? []).map((field) => ({ name: field.name, value: field.value })),
  };
}

interface HistorySummary {
  id: number;
  indexerId: number;
  eventType: string;
  date: string;
  successful?: boolean;
  data?: Record<string, string>;
}

export function summarizeHistoryRecord(record: HistoryRecord): HistorySummary {
  return {
    id: record.id,
    indexerId: record.indexerId,
    eventType: record.eventType,
    date: record.date,
    successful: record.successful,
    data: redactHistoryData(record.data),
  };
}

interface ApplicationSummary {
  id: number;
  name: string;
  syncLevel: string;
  implementation: string;
  tags?: number[];
}

export function summarizeApplication(application: Application): ApplicationSummary {
  return {
    id: application.id,
    name: application.name,
    syncLevel: application.syncLevel,
    implementation: application.implementation,
    tags: application.tags,
  };
}

interface DownloadClientSummary {
  id: number;
  name: string;
  enable: boolean;
  protocol: string;
  priority: number;
  implementation: string;
}

export function summarizeDownloadClient(client: DownloadClient): DownloadClientSummary {
  return {
    id: client.id,
    name: client.name,
    enable: client.enable,
    protocol: client.protocol,
    priority: client.priority,
    implementation: client.implementation,
  };
}

interface IndexerHealthSummary {
  indexerId: number;
  name?: string;
  queries?: number;
  grabs?: number;
  failedQueries?: number;
  failedGrabs?: number;
  averageResponseTimeMs?: number;
  /** Set while Prowlarr has the indexer in backoff after failures. */
  disabledTill?: string;
  mostRecentFailure?: string;
  initialFailure?: string;
}

/**
 * One row per indexer, joining /indexerstats (activity) with /indexerstatus (backoff). An
 * indexer appears when either endpoint reports it; the backoff fields are absent when it is
 * healthy.
 */
export function summarizeIndexerHealth(
  stats: IndexerStats,
  statuses: IndexerStatus[],
): IndexerHealthSummary[] {
  const rows = new Map<number, IndexerHealthSummary>();
  for (const stat of stats.indexers ?? []) {
    rows.set(stat.indexerId, {
      indexerId: stat.indexerId,
      name: stat.indexerName,
      queries: stat.numberOfQueries,
      grabs: stat.numberOfGrabs,
      failedQueries: stat.numberOfFailedQueries,
      failedGrabs: stat.numberOfFailedGrabs,
      averageResponseTimeMs: stat.averageResponseTime,
    });
  }
  for (const status of statuses) {
    const row = rows.get(status.indexerId) ?? { indexerId: status.indexerId };
    rows.set(status.indexerId, {
      ...row,
      disabledTill: status.disabledTill,
      mostRecentFailure: status.mostRecentFailure,
      initialFailure: status.initialFailure,
    });
  }
  return [...rows.values()];
}
