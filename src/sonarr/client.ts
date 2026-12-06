import type { InstanceConfig } from '../config.js';
import { LIBRARY_TTL_MS, cached, invalidating } from '../http/cache.js';
import { EDITOR_TIMEOUT_MS, SEARCH_TIMEOUT_MS, createArrClient } from '../http/client.js';
import type {
  AddSeriesPayload,
  BlocklistRecord,
  CommandPayload,
  CommandResource,
  DiskSpace,
  Episode,
  EpisodeFile,
  GrabReleasePayload,
  HealthCheck,
  SonarrManualImportCandidate,
  HistoryRecord,
  PageParams,
  PagedResponse,
  QualityProfile,
  QueueRecord,
  Release,
  RenameEpisodeResource,
  RootFolder,
  Series,
  SeriesBulkEditPayload,
  SystemStatus,
  Tag,
} from './types.js';

export interface DeleteSeriesOptions {
  deleteFiles?: boolean;
  addImportListExclusion?: boolean;
}

export interface UpdateSeriesOptions {
  moveFiles?: boolean;
}

export interface CalendarOptions {
  start?: string;
  end?: string;
  includeSeries?: boolean;
}

export type QueueOptions = PageParams;

export interface DeleteQueueItemOptions {
  removeFromClient?: boolean;
  blocklist?: boolean;
}

export interface HistoryOptions extends PageParams {
  eventType?: number;
}

export interface WantedOptions extends PageParams {
  includeSeries?: boolean;
  includeEpisodeFile?: boolean;
}

export interface ListSeriesOptions {
  /** Skip the cached library and download it again. */
  refresh?: boolean;
  /** Only the series with this TVDB id (0 or 1 rows); asks Sonarr directly, never the cache. */
  tvdbId?: number;
}

/** Commands that change what GET /series returns once they run. */
const LIBRARY_COMMANDS = new Set(
  ['RefreshSeries', 'RescanSeries', 'RenameFiles', 'DownloadedEpisodesScan', 'ManualImport'].map(
    (n) => n.toLowerCase(),
  ),
);
const changesLibrary = (name: string | undefined) =>
  name !== undefined && LIBRARY_COMMANDS.has(name.toLowerCase());

export interface ManualImportQuery {
  downloadId?: string;
  folder?: string;
  seriesId?: number;
}

export interface SonarrClient {
  /**
   * The whole library, cached for LIBRARY_TTL_MS. Every write through this client
   * invalidates it; changes made elsewhere show up once the TTL passes or with refresh.
   * With tvdbId, only that series, fetched fresh (GET /series?tvdbId=).
   */
  listSeries(options?: ListSeriesOptions): Promise<Series[]>;
  getSeries(id: number): Promise<Series>;
  lookupSeries(term: string): Promise<Series[]>;
  addSeries(payload: AddSeriesPayload): Promise<Series>;
  updateSeries(id: number, payload: Series, options?: UpdateSeriesOptions): Promise<Series>;
  bulkEditSeries(payload: SeriesBulkEditPayload): Promise<Series[]>;
  deleteSeries(id: number, options?: DeleteSeriesOptions): Promise<void>;
  listEpisodes(seriesId: number, seasonNumber?: number): Promise<Episode[]>;
  getEpisode(id: number): Promise<Episode>;
  monitorEpisodes(episodeIds: number[], monitored: boolean): Promise<Episode[]>;
  listEpisodeFiles(seriesId: number): Promise<EpisodeFile[]>;
  getEpisodeFile(id: number): Promise<EpisodeFile>;
  deleteEpisodeFile(id: number): Promise<void>;
  getCalendar(options?: CalendarOptions): Promise<Episode[]>;
  getQueue(options?: QueueOptions): Promise<PagedResponse<QueueRecord>>;
  deleteQueueItem(id: number, options?: DeleteQueueItemOptions): Promise<void>;
  getHistory(options?: HistoryOptions): Promise<PagedResponse<HistoryRecord>>;
  /** GET /history/series: every history event for one series, unpaged. */
  getSeriesHistory(seriesId: number): Promise<HistoryRecord[]>;
  getWantedMissing(options?: WantedOptions): Promise<PagedResponse<Episode>>;
  /** Episodes with a file below the quality profile's cutoff: the upgrade list. */
  getWantedCutoff(options?: WantedOptions): Promise<PagedResponse<Episode>>;
  getBlocklist(options?: PageParams): Promise<PagedResponse<BlocklistRecord>>;
  deleteBlocklistItem(id: number): Promise<void>;
  getRenamePreview(seriesId: number, seasonNumber?: number): Promise<RenameEpisodeResource[]>;
  /** GET /manualimport: the files the arr would import from a download or folder, with rejections. */
  getManualImport(query: ManualImportQuery): Promise<SonarrManualImportCandidate[]>;
  runCommand(payload: CommandPayload): Promise<CommandResource>;
  getCommand(id: number): Promise<CommandResource>;
  /** Commands the arr still holds: queued, running and recently finished. */
  listCommands(): Promise<CommandResource[]>;
  listQualityProfiles(): Promise<QualityProfile[]>;
  listRootFolders(): Promise<RootFolder[]>;
  listTags(): Promise<Tag[]>;
  getSystemStatus(): Promise<SystemStatus>;
  getHealth(): Promise<HealthCheck[]>;
  getDiskSpace(): Promise<DiskSpace[]>;
  searchReleases(params: {
    episodeId?: number;
    seriesId?: number;
    seasonNumber?: number;
  }): Promise<Release[]>;
  grabRelease(payload: GrabReleasePayload): Promise<Release>;
}

export function createSonarrClient(config: InstanceConfig): SonarrClient {
  const http = createArrClient({
    product: 'Sonarr',
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    apiBase: '/api/v3',
  });
  const library = cached(() => http.get<Series[]>('/series'), LIBRARY_TTL_MS);
  const write = <T>(run: () => Promise<T>) => invalidating(library, run);

  return {
    listSeries: (options) => {
      if (options?.tvdbId !== undefined) return http.get('/series', { tvdbId: options.tvdbId });
      if (options?.refresh) library.invalidate();
      return library.get();
    },
    getSeries: (id) => http.get(`/series/${id}`),
    lookupSeries: (term) => http.get('/series/lookup', { term }),
    addSeries: (payload) => write(() => http.post('/series', payload)),
    updateSeries: (id, payload, options) =>
      write(() => http.put(`/series/${id}`, payload, { moveFiles: options?.moveFiles })),
    bulkEditSeries: (payload) =>
      write(() => http.put('/series/editor', payload, undefined, { timeoutMs: EDITOR_TIMEOUT_MS })),
    deleteSeries: (id, options) => write(() => http.del(`/series/${id}`, { ...options })),
    listEpisodes: (seriesId, seasonNumber) => http.get('/episode', { seriesId, seasonNumber }),
    getEpisode: (id) => http.get(`/episode/${id}`),
    // Series statistics count monitored episodes, so this changes GET /series too.
    monitorEpisodes: (episodeIds, monitored) =>
      write(() => http.put('/episode/monitor', { episodeIds, monitored })),
    listEpisodeFiles: (seriesId) => http.get('/episodefile', { seriesId }),
    getEpisodeFile: (id) => http.get(`/episodefile/${id}`),
    deleteEpisodeFile: (id) => write(() => http.del(`/episodefile/${id}`)),
    getCalendar: (options) => http.get('/calendar', { ...options }),
    getQueue: (options) => http.get('/queue', { ...options }),
    deleteQueueItem: (id, options) => http.del(`/queue/${id}`, { ...options }),
    getHistory: (options) => http.get('/history', { ...options }),
    getSeriesHistory: (seriesId) => http.get('/history/series', { seriesId }),
    getWantedMissing: (options) => http.get('/wanted/missing', { ...options }),
    getWantedCutoff: (options) => http.get('/wanted/cutoff', { ...options }),
    getBlocklist: (options) => http.get('/blocklist', { ...options }),
    deleteBlocklistItem: (id) => http.del(`/blocklist/${id}`),
    getRenamePreview: (seriesId, seasonNumber) => http.get('/rename', { seriesId, seasonNumber }),
    // The arr probes every file it finds, so a large folder takes a while.
    getManualImport: (query) =>
      http.get(
        '/manualimport',
        { ...query, filterExistingFiles: true },
        { timeoutMs: SEARCH_TIMEOUT_MS },
      ),
    runCommand: (payload) => {
      const run = () => http.post<CommandResource>('/command', payload);
      return changesLibrary(payload.name) ? write(run) : run();
    },
    listCommands: () => http.get('/command'),
    getCommand: async (id) => {
      const command = await http.get<CommandResource>(`/command/${id}`);
      // Commands run in the background, so the library changes when they finish, not
      // when they are queued.
      if (command.status === 'completed' && changesLibrary(command.name)) library.invalidate();
      return command;
    },
    listQualityProfiles: () => http.get('/qualityprofile'),
    listRootFolders: () => http.get('/rootfolder'),
    listTags: () => http.get('/tag'),
    getSystemStatus: () => http.get('/system/status'),
    getHealth: () => http.get('/health'),
    getDiskSpace: () => http.get('/diskspace'),
    searchReleases: (params) =>
      http.get('/release', { ...params }, { timeoutMs: SEARCH_TIMEOUT_MS }),
    grabRelease: (payload) => http.post('/release', payload),
  };
}
