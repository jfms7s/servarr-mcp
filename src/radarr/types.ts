import type {
  BlocklistRecordBase,
  HistoryRecordBase,
  ManualImportCandidateFields,
  ManualImportFileFields,
  QueueRecordBase,
  ReleaseBase,
} from '../arr/types.js';
export type {
  CommandResource,
  DiskSpace,
  GrabReleasePayload,
  HealthCheck,
  PageParams,
  PagedResponse,
  QualityProfile,
  RootFolder,
  SystemStatus,
  Tag,
  UnmappedFolder,
} from '../arr/types.js';

export interface Language {
  id: number;
  name: string;
}

export interface Movie {
  id: number;
  title: string;
  originalTitle?: string;
  sortTitle?: string;
  status: string;
  overview?: string;
  year: number;
  runtime?: number;
  monitored: boolean;
  qualityProfileId: number;
  rootFolderPath?: string;
  path?: string;
  folderName?: string;
  tmdbId: number;
  imdbId?: string;
  tags: number[];
  hasFile: boolean;
  isAvailable?: boolean;
  minimumAvailability?: string;
  sizeOnDisk?: number;
  added?: string;
  collection?: { title?: string; tmdbId?: number };
  ratings?: Record<string, { value?: number; votes?: number }>;
  genres?: string[];
  originalLanguage?: Language;
  /** Present on GET /movie/{id} when the movie has a file. */
  movieFile?: MovieFile;
}

export interface AddMoviePayload {
  title: string;
  tmdbId: number;
  qualityProfileId: number;
  rootFolderPath: string;
  monitored?: boolean;
  minimumAvailability?: string;
  tags?: number[];
  addOptions?: { searchForMovie?: boolean };
}

export interface MovieFile {
  id: number;
  movieId: number;
  relativePath: string;
  path: string;
  size: number;
  dateAdded: string;
  quality?: { quality: { id: number; name: string } };
}

export interface QueueRecord extends QueueRecordBase {
  movieId?: number;
}

export interface HistoryRecord extends HistoryRecordBase {
  movieId: number;
}

export interface BlocklistRecord extends BlocklistRecordBase {
  movieId: number;
}

export interface Collection {
  id: number;
  title: string;
  tmdbId: number;
  monitored: boolean;
  qualityProfileId?: number;
  rootFolderPath?: string;
  movies?: Array<{ tmdbId: number; title: string; monitored?: boolean }>;
}

export interface CommandPayload {
  name: string;
  movieId?: number;
  movieIds?: number[];
  path?: string;
  importMode?: string;
  /** ManualImport only. */
  files?: RadarrManualImportFile[];
}

/** One row of GET /manualimport: a file the arr found, its mapping, and why it would refuse it. */
export interface RadarrManualImportCandidate extends ManualImportCandidateFields {
  movie?: { id: number; title: string; year?: number; movieFileId?: number; hasFile?: boolean };
}

/** One file of the ManualImport command, built from a candidate. */
export interface RadarrManualImportFile extends ManualImportFileFields {
  movieId: number;
}

export interface Release extends ReleaseBase {
  edition?: string;
}

export interface MovieEditorPayload {
  movieIds: number[];
  monitored?: boolean;
  qualityProfileId?: number;
  minimumAvailability?: string;
  rootFolderPath?: string;
  tags?: number[];
  applyTags?: 'add' | 'remove' | 'replace';
  moveFiles?: boolean;
}

export interface RenameMovieResource {
  id: number;
  movieId: number;
  movieFileId: number;
  existingPath?: string;
  newPath?: string;
}
