import type { ManualImportRejection } from './manual-import.js';

// Types the Servarr-family APIs (Sonarr, Radarr, and for the last two Prowlarr) share verbatim.
// Each product's types.ts re-exports the ones it uses, so product imports stay unchanged.

export interface QualityProfile {
  id: number;
  name: string;
  upgradeAllowed: boolean;
  cutoff: number;
}

export interface RootFolder {
  id: number;
  path: string;
  accessible: boolean;
  freeSpace?: number;
  unmappedFolders?: UnmappedFolder[];
}

export interface UnmappedFolder {
  name?: string;
  path?: string;
  relativePath?: string;
}

export interface Tag {
  id: number;
  label: string;
}

export interface DiskSpace {
  path: string;
  label: string;
  freeSpace: number;
  totalSpace: number;
}

export interface PageParams {
  page?: number;
  pageSize?: number;
}

export interface HealthCheck {
  source: string;
  type: string;
  message: string;
  wikiUrl?: string;
}

export interface PagedResponse<T> {
  page: number;
  pageSize: number;
  totalRecords: number;
  records: T[];
}

export interface SystemStatus {
  appName: string;
  version: string;
  buildTime?: string;
  branch?: string;
  osName?: string;
  osVersion?: string;
  isDocker?: boolean;
  startTime?: string;
}

export interface CommandResource {
  id: number;
  name: string;
  status: string;
  queued?: string;
  started?: string;
  ended?: string;
  message?: string;
}

export interface GrabReleasePayload {
  guid: string;
  indexerId: number;
}

/** A named quality as the arr nests it on files, releases and manual-import candidates. */
interface QualityRef {
  quality: { id: number; name: string };
}

/** A queue row without the ids that tie it to a product's media (movieId; seriesId, episodeId). */
export interface QueueRecordBase {
  id: number;
  title: string;
  status: string;
  trackedDownloadStatus?: string;
  trackedDownloadState?: string;
  /** The download client's id for the item (the torrent hash for Transmission). */
  downloadId?: string;
  size: number;
  sizeleft: number;
  timeleft?: string;
  errorMessage?: string;
  downloadClient?: string;
  indexer?: string;
  statusMessages?: Array<{ title?: string; messages: string[] }>;
}

export interface HistoryRecordBase {
  id: number;
  sourceTitle: string;
  eventType: string;
  date: string;
  data?: Record<string, string>;
}

export interface BlocklistRecordBase {
  id: number;
  sourceTitle: string;
  date: string;
  protocol?: string;
  indexer?: string;
}

/** A release search result without the fields only one product sends. */
export interface ReleaseBase {
  guid: string;
  title: string;
  indexerId: number;
  indexer: string;
  size: number;
  age: number;
  protocol: string;
  seeders?: number;
  leechers?: number;
  releaseGroup?: string;
  languages?: Array<{ id: number; name: string }>;
  quality?: QualityRef;
  customFormatScore?: number;
  approved: boolean;
  rejections?: string[];
}

/** The fields of a GET /manualimport row both products send; each adds how it maps the file. */
export interface ManualImportCandidateFields {
  path: string;
  relativePath?: string;
  folderName?: string;
  name?: string;
  size: number;
  releaseGroup?: string;
  quality?: QualityRef;
  languages?: Array<{ id: number; name: string }>;
  indexerFlags?: number;
  downloadId?: string;
  rejections?: ManualImportRejection[];
}

/** The fields of one ManualImport command file both products send. */
export interface ManualImportFileFields {
  path: string;
  folderName?: string;
  quality?: QualityRef;
  languages?: Array<{ id: number; name: string }>;
  releaseGroup?: string;
  indexerFlags?: number;
  downloadId?: string;
}
