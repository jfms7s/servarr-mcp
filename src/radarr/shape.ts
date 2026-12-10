import type {
  BlocklistRecord,
  Collection,
  HistoryRecord,
  Movie,
  MovieFile,
  QueueRecord,
  Release,
  RadarrManualImportCandidate,
  RenameMovieResource,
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

export interface MovieSummary {
  id: number;
  title: string;
  year: number;
  status: string;
  monitored: boolean;
  hasFile: boolean;
  qualityProfileId: number;
  tmdbId: number;
  imdbId?: string;
  path?: string;
  runtime?: number;
  sizeOnDisk?: number;
  tags: number[];
  overview?: string;
  genres?: string[];
  originalLanguage?: string;
}

export function summarizeMovie(movie: Movie, options: SummaryOptions = {}): MovieSummary {
  return {
    id: movie.id,
    title: movie.title,
    year: movie.year,
    status: movie.status,
    monitored: movie.monitored,
    hasFile: movie.hasFile,
    qualityProfileId: movie.qualityProfileId,
    tmdbId: movie.tmdbId,
    imdbId: movie.imdbId,
    path: movie.path,
    runtime: movie.runtime,
    sizeOnDisk: movie.sizeOnDisk,
    tags: movie.tags ?? [],
    ...(options.overview !== false && { overview: truncateOverview(movie.overview) }),
    genres: movie.genres,
    originalLanguage: movie.originalLanguage?.name,
  };
}

// radarr_get_movie returns this by default (full: true gives the raw record): the list
// summary plus what a caller needs to act on one movie, without images,
// alternateTitles, ratings or the file's mediaInfo.
export interface MovieDetail extends MovieSummary {
  rootFolderPath?: string;
  added?: string;
  minimumAvailability?: string;
  movieFile?: MediaFileRef;
}

export function summarizeMovieDetail(movie: Movie): MovieDetail {
  return {
    ...summarizeMovie(movie),
    rootFolderPath: movie.rootFolderPath,
    added: movie.added,
    minimumAvailability: movie.minimumAvailability,
    movieFile: movie.movieFile ? summarizeMediaFileRef(movie.movieFile) : undefined,
  };
}

export interface QueueSummary extends QueueSummaryBase {
  movieId?: number;
}

export function summarizeQueueRecord(record: QueueRecord): QueueSummary {
  return summarizeArrQueueRecord(record, { movieId: record.movieId });
}

// See the note on sonarr/shape.ts's list summaries: a TypeScript interface
// filters nothing at runtime, so these tools returned the full upstream
// record until now. Collections are the Radarr-only case -- the movies[]
// array is kept but reduced to identity, since an upstream collection
// carries a full Movie object per entry.

export { summarizeQualityProfile, type QualityProfileSummary } from '../arr/shape.js';

export interface MovieFileSummary {
  id: number;
  movieId: number;
  relativePath: string;
  sizeGb: number;
  dateAdded: string;
  quality?: string;
}

export function summarizeMovieFile(file: MovieFile): MovieFileSummary {
  return {
    id: file.id,
    movieId: file.movieId,
    relativePath: file.relativePath,
    sizeGb: toGb(file.size),
    dateAdded: file.dateAdded,
    quality: file.quality?.quality.name,
  };
}

export interface HistorySummary extends HistorySummaryBase {
  movieId: number;
}

export function summarizeHistoryRecord(record: HistoryRecord): HistorySummary {
  return summarizeArrHistoryRecord(record, { movieId: record.movieId });
}

export interface BlocklistSummary extends BlocklistSummaryBase {
  movieId: number;
}

export function summarizeBlocklistRecord(record: BlocklistRecord): BlocklistSummary {
  return summarizeArrBlocklistRecord(record, { movieId: record.movieId });
}

export interface CollectionSummary {
  id: number;
  title: string;
  tmdbId: number;
  monitored: boolean;
  qualityProfileId?: number;
  rootFolderPath?: string;
  movieCount: number;
  movies?: Array<{ tmdbId: number; title: string; monitored?: boolean }>;
}

export function summarizeCollection(collection: Collection): CollectionSummary {
  return {
    id: collection.id,
    title: collection.title,
    tmdbId: collection.tmdbId,
    monitored: collection.monitored,
    qualityProfileId: collection.qualityProfileId,
    rootFolderPath: collection.rootFolderPath,
    movieCount: collection.movies?.length ?? 0,
    movies: collection.movies?.map((movie) => ({
      tmdbId: movie.tmdbId,
      title: movie.title,
      monitored: movie.monitored,
    })),
  };
}

// Raw release payloads are ~5 KB each, and rejections are kept verbatim
// because they are the exact reasons Radarr declines a release.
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
  edition?: string;
  languages: string[];
  customFormatScore?: number;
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
    edition: release.edition,
    languages: release.languages?.map((lang) => lang.name) ?? [],
    customFormatScore: release.customFormatScore,
    approved: release.approved,
    rejections: release.rejections ?? [],
  };
}

export interface RenamePreviewSummary {
  id: number;
  movieId: number;
  movieFileId: number;
  existingPath?: string;
  newPath?: string;
}

export function summarizeRenamePreview(resource: RenameMovieResource): RenamePreviewSummary {
  return {
    id: resource.id,
    movieId: resource.movieId,
    movieFileId: resource.movieFileId,
    existingPath: resource.existingPath,
    newPath: resource.newPath,
  };
}

export { summarizeUnmappedFolder, type UnmappedFolderSummary } from '../arr/shape.js';

export interface RadarrManualImportCandidateSummary extends ManualImportCandidateSummaryBase {
  movie?: { id: number; title: string; year?: number };
}

/** Whether importing the candidate would replace the movie's file already in the library. */
export function candidateReplacesFile(candidate: RadarrManualImportCandidate): boolean {
  return candidate.movie?.hasFile === true || (candidate.movie?.movieFileId ?? 0) > 0;
}

export function summarizeManualImportCandidate(
  candidate: RadarrManualImportCandidate,
): RadarrManualImportCandidateSummary {
  const movie = candidate.movie && {
    id: candidate.movie.id,
    title: candidate.movie.title,
    year: candidate.movie.year,
  };
  return summarizeArrManualImportCandidate(candidate, { movie }, candidateReplacesFile(candidate));
}
