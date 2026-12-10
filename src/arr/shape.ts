import { rejectionReasons } from './manual-import.js';
import { redactHistoryData } from './redact.js';
import type {
  BlocklistRecordBase,
  DiskSpace,
  HealthCheck,
  HistoryRecordBase,
  ManualImportCandidateFields,
  QualityProfile,
  QueueRecordBase,
  RootFolder,
  SystemStatus,
  UnmappedFolder,
} from './types.js';

// Lists pass { overview: false }: a plot summary is the bulk of a list row
// (about 300 of 700 characters) and rarely what a list query is after.
// Lookups, add and update keep it -- they are few rows, and the overview
// helps pick the right title.
export interface SummaryOptions {
  overview?: boolean;
}

export function toGb(bytes: number): number {
  return Math.round((bytes / 1024 ** 3) * 100) / 100;
}

export interface QualityProfileSummary {
  id: number;
  name: string;
  upgradeAllowed: boolean;
  cutoff: number;
}

export function summarizeQualityProfile(profile: QualityProfile): QualityProfileSummary {
  return {
    id: profile.id,
    name: profile.name,
    upgradeAllowed: profile.upgradeAllowed,
    cutoff: profile.cutoff,
  };
}

export interface RootFolderSummary {
  id: number;
  path: string;
  accessible: boolean;
  freeSpace?: number;
  unmappedFolderCount: number;
}

/** A root folder without its unmappedFolders list, which *_list_unmapped_folders returns. */
export function summarizeRootFolder(rootFolder: RootFolder): RootFolderSummary {
  return {
    id: rootFolder.id,
    path: rootFolder.path,
    accessible: rootFolder.accessible,
    freeSpace: rootFolder.freeSpace,
    unmappedFolderCount: rootFolder.unmappedFolders?.length ?? 0,
  };
}

/** The media file embedded in a get-by-id record, without its mediaInfo block. */
export interface MediaFileRef {
  id: number;
  relativePath: string;
  size: number;
  quality?: string;
}

export function summarizeMediaFileRef(file: {
  id: number;
  relativePath: string;
  size: number;
  quality?: { quality: { name: string } };
}): MediaFileRef {
  return {
    id: file.id,
    relativePath: file.relativePath,
    size: file.size,
    quality: file.quality?.quality.name,
  };
}

export interface UnmappedFolderSummary {
  rootFolderId: number;
  rootFolderPath: string;
  folderName?: string;
  folderPath?: string;
  relativePath?: string;
}

/** One unmapped folder, flattened with the root folder it sits in. */
export function summarizeUnmappedFolder(
  rootFolder: RootFolder,
  folder: UnmappedFolder,
): UnmappedFolderSummary {
  return {
    rootFolderId: rootFolder.id,
    rootFolderPath: rootFolder.path,
    folderName: folder.name,
    folderPath: folder.path,
    relativePath: folder.relativePath,
  };
}

export interface SystemStatusSummary {
  appName: string;
  version: string;
  branch?: string;
  osName?: string;
  osVersion?: string;
  isDocker?: boolean;
  startTime?: string;
}

/** The version and host facts of /system/status, without paths, auth or build internals. */
export function summarizeSystemStatus(status: SystemStatus): SystemStatusSummary {
  return {
    appName: status.appName,
    version: status.version,
    branch: status.branch,
    osName: status.osName,
    osVersion: status.osVersion,
    isDocker: status.isDocker,
    startTime: status.startTime,
  };
}

export interface HealthCheckSummary {
  source: string;
  type: string;
  message: string;
  wikiUrl?: string;
}

export function summarizeHealthCheck(check: HealthCheck): HealthCheckSummary {
  return { source: check.source, type: check.type, message: check.message, wikiUrl: check.wikiUrl };
}

export interface DiskSpaceSummary {
  path: string;
  label: string;
  freeSpace: number;
  totalSpace: number;
}

export function summarizeDiskSpace(disk: DiskSpace): DiskSpaceSummary {
  return {
    path: disk.path,
    label: disk.label,
    freeSpace: disk.freeSpace,
    totalSpace: disk.totalSpace,
  };
}

export interface QueueSummaryBase {
  id: number;
  title: string;
  status: string;
  /** The arr's verdict on the import: ok, warning or error. */
  trackedDownloadStatus?: string;
  trackedDownloadState?: string;
  /** The download client's id, the join key into the client. */
  downloadId?: string;
  percentComplete: number;
  timeleft?: string;
  indexer?: string;
  downloadClient?: string;
  errorMessage?: string;
  statusMessages?: string[];
}

/** A queue row; `ids` (movieId, or seriesId and episodeId) goes right after the row's own id. */
export function summarizeArrQueueRecord<Ids extends object>(
  record: QueueRecordBase,
  ids: Ids,
): QueueSummaryBase & Ids {
  const percentComplete =
    record.size > 0 ? Math.round(((record.size - record.sizeleft) / record.size) * 100) : 0;
  const statusMessages = record.statusMessages?.flatMap((entry) => entry.messages);

  return {
    id: record.id,
    ...ids,
    title: record.title,
    status: record.status,
    trackedDownloadStatus: record.trackedDownloadStatus,
    trackedDownloadState: record.trackedDownloadState,
    downloadId: record.downloadId,
    percentComplete,
    timeleft: record.timeleft,
    indexer: record.indexer,
    downloadClient: record.downloadClient,
    errorMessage: record.errorMessage,
    statusMessages: statusMessages?.length ? statusMessages : undefined,
  };
}

export interface HistorySummaryBase {
  id: number;
  sourceTitle: string;
  eventType: string;
  date: string;
  data?: Record<string, string>;
}

/** A history row; `ids` goes right after the row's own id. */
export function summarizeArrHistoryRecord<Ids extends object>(
  record: HistoryRecordBase,
  ids: Ids,
): HistorySummaryBase & Ids {
  return {
    id: record.id,
    ...ids,
    sourceTitle: record.sourceTitle,
    eventType: record.eventType,
    date: record.date,
    // Kept but filtered: the event's own detail (why an import was rejected,
    // where a file landed) is the substance of a history row, but its URL
    // fields embed indexer API keys, so those are dropped and credentials scrubbed.
    data: redactHistoryData(record.data),
  };
}

export interface BlocklistSummaryBase {
  id: number;
  sourceTitle: string;
  date: string;
  protocol?: string;
  indexer?: string;
}

/** A blocklist row; `ids` goes right after the row's own id. */
export function summarizeArrBlocklistRecord<Ids extends object>(
  record: BlocklistRecordBase,
  ids: Ids,
): BlocklistSummaryBase & Ids {
  return {
    id: record.id,
    ...ids,
    sourceTitle: record.sourceTitle,
    date: record.date,
    protocol: record.protocol,
    indexer: record.indexer,
  };
}

export interface ManualImportCandidateSummaryBase {
  path: string;
  size: number;
  quality?: string;
  languages?: string[];
  releaseGroup?: string;
  /** True when importing would replace a file already in the library. */
  replacesExistingFile: boolean;
  /** The arr's reasons for refusing the file; empty when it would import it. */
  rejections: string[];
}

/** A manual-import row; `mapping` (the movie, or series and episodes) sits between the file's own fields and the verdict. */
export function summarizeArrManualImportCandidate<Mapping extends object>(
  candidate: ManualImportCandidateFields,
  mapping: Mapping,
  replacesExistingFile: boolean,
): ManualImportCandidateSummaryBase & Mapping {
  return {
    path: candidate.path,
    size: candidate.size,
    quality: candidate.quality?.quality.name,
    languages: candidate.languages?.map((language) => language.name),
    releaseGroup: candidate.releaseGroup,
    ...mapping,
    replacesExistingFile,
    rejections: rejectionReasons(candidate.rejections),
  };
}
