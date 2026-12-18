import type {
  BlocklistRecordBase,
  HistoryRecordBase,
  ManualImportCandidateFields,
  ManualImportFileFields,
  QueueRecordBase,
  ReleaseBase,
} from '../arr/types.js';
export type { PageParams, PagedResponse, QualityProfile, UnmappedFolder } from '../arr/types.js';

/** Monitor modes Sonarr accepts in `addOptions.monitor` when adding a series. */
export const MONITOR_TYPES = [
  'all',
  'future',
  'missing',
  'existing',
  'firstSeason',
  'lastSeason',
  'latestSeason',
  'pilot',
  'recent',
  'monitorSpecials',
  'unmonitorSpecials',
  'none',
] as const;
export type MonitorType = (typeof MONITOR_TYPES)[number];

/** Whether episodes of seasons that appear later are monitored automatically. */
export const NEW_ITEM_MONITOR_TYPES = ['all', 'none'] as const;
export type NewItemMonitorType = (typeof NEW_ITEM_MONITOR_TYPES)[number];

export interface Season {
  seasonNumber: number;
  monitored: boolean;
  statistics?: { episodeFileCount: number; episodeCount: number; percentOfEpisodes: number };
}

export interface Series {
  id: number;
  title: string;
  sortTitle?: string;
  status: string;
  overview?: string;
  network?: string;
  year: number;
  seasonCount?: number;
  monitored: boolean;
  qualityProfileId: number;
  rootFolderPath?: string;
  path?: string;
  folder?: string;
  tvdbId: number;
  imdbId?: string;
  tags: number[];
  seasons: Season[];
  seasonFolder?: boolean;
  statistics?: {
    episodeFileCount: number;
    /** Monitored episodes that have aired, plus any with a file. */
    episodeCount: number;
    /** Every episode Sonarr knows of, monitored or not, aired or not. */
    totalEpisodeCount?: number;
    sizeOnDisk: number;
  };
  /**
   * Air date of the latest monitored episode that has aired. Sent with the statistics and
   * left out when no monitored episode has aired yet.
   */
  previousAiring?: string;
  added?: string;
  ended?: boolean;
  genres?: string[];
  seriesType?: string;
  monitorNewItems?: NewItemMonitorType;
  originalLanguage?: { id: number; name: string };
}

export interface AddSeriesPayload {
  title: string;
  tvdbId: number;
  qualityProfileId: number;
  rootFolderPath: string;
  monitored?: boolean;
  seasonFolder?: boolean;
  languageProfileId?: number;
  tags?: number[];
  seriesType?: string;
  monitorNewItems?: NewItemMonitorType;
  addOptions?: { monitor?: MonitorType; searchForMissingEpisodes?: boolean };
}

export interface Episode {
  id: number;
  seriesId: number;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  airDateUtc?: string;
  overview?: string;
  hasFile: boolean;
  monitored: boolean;
  episodeFileId?: number;
  series?: Series;
  /** Present on GET /episode/{id} when the episode has a file. */
  episodeFile?: EpisodeFile;
}

export interface EpisodeFile {
  id: number;
  seriesId: number;
  seasonNumber: number;
  relativePath: string;
  path: string;
  size: number;
  dateAdded: string;
  quality?: { quality: { id: number; name: string } };
}

export interface QueueRecord extends QueueRecordBase {
  seriesId?: number;
  episodeId?: number;
}

export interface HistoryRecord extends HistoryRecordBase {
  episodeId: number;
  seriesId: number;
}

export interface BlocklistRecord extends BlocklistRecordBase {
  seriesId: number;
}

export interface CommandPayload {
  name: string;
  seriesId?: number;
  seriesIds?: number[];
  episodeIds?: number[];
  seasonNumber?: number;
  path?: string;
  importMode?: string;
  /** ManualImport only. */
  files?: SonarrManualImportFile[];
}

/** One row of GET /manualimport: a file the arr found, its mapping, and why it would refuse it. */
export interface SonarrManualImportCandidate extends ManualImportCandidateFields {
  series?: { id: number; title: string };
  seasonNumber?: number;
  episodes?: Array<{
    id: number;
    seasonNumber: number;
    episodeNumber: number;
    title?: string;
    hasFile?: boolean;
    episodeFileId?: number;
  }>;
  releaseType?: string;
}

/** One file of the ManualImport command, built from a candidate. */
export interface SonarrManualImportFile extends ManualImportFileFields {
  seriesId: number;
  episodeIds: number[];
  releaseType?: string;
}

export interface Release extends ReleaseBase {
  fullSeason?: boolean;
  seasonNumber?: number;
}

export interface RenameEpisodeResource {
  id: number;
  seriesId: number;
  seasonNumber: number;
  episodeNumbers?: number[];
  episodeFileId?: number;
  existingPath?: string;
  newPath?: string;
}

export interface SeriesBulkEditPayload {
  seriesIds: number[];
  monitored?: boolean;
  qualityProfileId?: number;
  seriesType?: string;
  seasonFolder?: boolean;
  rootFolderPath?: string;
  tags?: number[];
  applyTags?: string;
  moveFiles?: boolean;
}
