import type {
  BlocklistRecord,
  Episode,
  EpisodeFile,
  HistoryRecord,
  QueueRecord,
  Release,
  RenameEpisodeResource,
  Series,
  SonarrManualImportCandidate,
} from './types.js';
import {
  summarizeArrBlocklistRecord,
  summarizeArrHistoryRecord,
  summarizeArrManualImportCandidate,
  summarizeArrQueueRecord,
  summarizeMediaFileRef,
  toGb,
  type BlocklistSummaryBase,
  type HistorySummaryBase,
  type ManualImportCandidateSummaryBase,
  type MediaFileRef,
  type QueueSummaryBase,
  type SummaryOptions,
} from '../arr/shape.js';
import { truncateOverview } from '../text.js';

export interface SeriesSummary {
  id: number;
  title: string;
  year: number;
  status: string;
  network?: string;
  monitored: boolean;
  qualityProfileId: number;
  tvdbId: number;
  path?: string;
  tags: number[];
  seasonCount: number;
  episodeFileCount?: number;
  episodeCount?: number;
  sizeOnDisk?: number;
  overview?: string;
  genres?: string[];
  originalLanguage?: string;
  seriesType?: string;
}

export function summarizeSeries(series: Series, options: SummaryOptions = {}): SeriesSummary {
  return {
    id: series.id,
    title: series.title,
    year: series.year,
    status: series.status,
    network: series.network,
    monitored: series.monitored,
    qualityProfileId: series.qualityProfileId,
    tvdbId: series.tvdbId,
    path: series.path,
    tags: series.tags ?? [],
    seasonCount: series.seasons?.length ?? 0,
    episodeFileCount: series.statistics?.episodeFileCount,
    episodeCount: series.statistics?.episodeCount,
    sizeOnDisk: series.statistics?.sizeOnDisk,
    ...(options.overview !== false && { overview: truncateOverview(series.overview) }),
    genres: series.genres,
    originalLanguage: series.originalLanguage?.name,
    seriesType: series.seriesType,
  };
}

// Get-by-id tools return these by default (full: true gives the raw record): the list
// summary plus what a caller needs to act on one record, without images,
// alternateTitles, ratings or mediaInfo, which made up most of the raw payload.

export interface SeriesDetail extends SeriesSummary {
  seasons: Array<{
    seasonNumber: number;
    monitored: boolean;
    episodeFileCount?: number;
    episodeCount?: number;
  }>;
  rootFolderPath?: string;
  seasonFolder?: boolean;
  added?: string;
}

export function summarizeSeriesDetail(series: Series): SeriesDetail {
  return {
    ...summarizeSeries(series),
    seasons: (series.seasons ?? []).map((season) => ({
      seasonNumber: season.seasonNumber,
      monitored: season.monitored,
      episodeFileCount: season.statistics?.episodeFileCount,
      episodeCount: season.statistics?.episodeCount,
    })),
    rootFolderPath: series.rootFolderPath,
    seasonFolder: series.seasonFolder,
    added: series.added,
  };
}

export interface EpisodeSummary {
  id: number;
  seriesId: number;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  airDateUtc?: string;
  hasFile: boolean;
  monitored: boolean;
  seriesTitle?: string;
  overview?: string;
}

export function summarizeEpisode(episode: Episode, options: SummaryOptions = {}): EpisodeSummary {
  return {
    id: episode.id,
    seriesId: episode.seriesId,
    seasonNumber: episode.seasonNumber,
    episodeNumber: episode.episodeNumber,
    title: episode.title,
    airDateUtc: episode.airDateUtc,
    hasFile: episode.hasFile,
    monitored: episode.monitored,
    seriesTitle: episode.series?.title,
    ...(options.overview !== false && { overview: truncateOverview(episode.overview) }),
  };
}

export interface EpisodeDetail extends EpisodeSummary {
  episodeFile?: MediaFileRef;
}

export function summarizeEpisodeDetail(episode: Episode): EpisodeDetail {
  return {
    ...summarizeEpisode(episode),
    episodeFile: episode.episodeFile ? summarizeMediaFileRef(episode.episodeFile) : undefined,
  };
}

export interface QueueSummary extends QueueSummaryBase {
  seriesId?: number;
  episodeId?: number;
}

export function summarizeQueueRecord(record: QueueRecord): QueueSummary {
  return summarizeArrQueueRecord(record, {
    seriesId: record.seriesId,
    episodeId: record.episodeId,
  });
}

// The four summaries below exist because a TypeScript interface does not
// filter anything at runtime. The list tools used to return whatever
// JSON.parse produced, which for these four record types is several times
// what the declared interface admits to -- quality profiles carry every
// known quality with its allowed flag, episode files carry a full mediaInfo
// block, and history/blocklist records carry the whole embedded series.
// Asserting the exact key set is how the tests pin that down.

export { summarizeQualityProfile, type QualityProfileSummary } from '../arr/shape.js';

export interface EpisodeFileSummary {
  id: number;
  seriesId: number;
  seasonNumber: number;
  relativePath: string;
  sizeGb: number;
  dateAdded: string;
  quality?: string;
}

export function summarizeEpisodeFile(file: EpisodeFile): EpisodeFileSummary {
  return {
    id: file.id,
    seriesId: file.seriesId,
    seasonNumber: file.seasonNumber,
    // relativePath alone -- the absolute path adds the series folder prefix
    // to every row and tells the caller nothing it can act on.
    relativePath: file.relativePath,
    sizeGb: toGb(file.size),
    dateAdded: file.dateAdded,
    quality: file.quality?.quality.name,
  };
}

export interface HistorySummary extends HistorySummaryBase {
  episodeId: number;
  seriesId: number;
}

export function summarizeHistoryRecord(record: HistoryRecord): HistorySummary {
  return summarizeArrHistoryRecord(record, {
    episodeId: record.episodeId,
    seriesId: record.seriesId,
  });
}

export interface BlocklistSummary extends BlocklistSummaryBase {
  seriesId: number;
}

export function summarizeBlocklistRecord(record: BlocklistRecord): BlocklistSummary {
  return summarizeArrBlocklistRecord(record, { seriesId: record.seriesId });
}

// A raw search returned 13 releases as ~64 KB (~5 KB each), and rejections are kept
// verbatim because they are the exact reasons Sonarr declines a release.
export interface ReleaseSummary {
  rank: number;
  guid: string;
  indexerId: number;
  title: string;
  quality?: string;
  sizeGb: number;
  ageDays: number;
  indexer: string;
  protocol: string;
  seeders?: number;
  leechers?: number;
  releaseGroup?: string;
  languages: string[];
  customFormatScore?: number;
  fullSeason?: boolean;
  approved: boolean;
  rejections: string[];
}

export function summarizeRelease(release: Release, rank: number): ReleaseSummary {
  return {
    rank,
    guid: release.guid,
    indexerId: release.indexerId,
    title: release.title,
    quality: release.quality?.quality.name,
    sizeGb: toGb(release.size),
    ageDays: release.age,
    indexer: release.indexer,
    protocol: release.protocol,
    seeders: release.seeders,
    leechers: release.leechers,
    releaseGroup: release.releaseGroup,
    languages: release.languages?.map((lang) => lang.name) ?? [],
    customFormatScore: release.customFormatScore,
    fullSeason: release.fullSeason,
    approved: release.approved,
    rejections: release.rejections ?? [],
  };
}

export interface RenamePreviewSummary {
  episodeFileId?: number;
  seasonNumber: number;
  episodeNumbers?: number[];
  existingPath?: string;
  newPath?: string;
}

export function summarizeRenamePreview(resource: RenameEpisodeResource): RenamePreviewSummary {
  return {
    episodeFileId: resource.episodeFileId,
    seasonNumber: resource.seasonNumber,
    episodeNumbers: resource.episodeNumbers,
    existingPath: resource.existingPath,
    newPath: resource.newPath,
  };
}

export { summarizeUnmappedFolder, type UnmappedFolderSummary } from '../arr/shape.js';

export interface SonarrManualImportCandidateSummary extends ManualImportCandidateSummaryBase {
  series?: { id: number; title: string };
  seasonNumber?: number;
  episodes?: Array<{ id: number; seasonNumber: number; episodeNumber: number; title?: string }>;
}

/** Whether importing the candidate would replace a file already in the library. */
export function candidateReplacesFile(candidate: SonarrManualImportCandidate): boolean {
  return (candidate.episodes ?? []).some(
    (episode) => episode.hasFile === true || (episode.episodeFileId ?? 0) > 0,
  );
}

export function summarizeManualImportCandidate(
  candidate: SonarrManualImportCandidate,
): SonarrManualImportCandidateSummary {
  const mapping = {
    series: candidate.series && { id: candidate.series.id, title: candidate.series.title },
    seasonNumber: candidate.seasonNumber,
    episodes: candidate.episodes?.map(({ id, seasonNumber, episodeNumber, title }) => ({
      id,
      seasonNumber,
      episodeNumber,
      title,
    })),
  };
  return summarizeArrManualImportCandidate(candidate, mapping, candidateReplacesFile(candidate));
}
