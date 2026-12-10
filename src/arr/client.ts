import { invalidating, type Cached } from '../http/cache.js';
import { SEARCH_TIMEOUT_MS, type ArrHttpClient } from '../http/client.js';
import type { ArrCommonClient } from './tools.js';
import type { CommandResource, GrabReleasePayload, PageParams, PagedResponse } from './types.js';

type QueueOptions = PageParams;

interface DeleteQueueItemOptions {
  removeFromClient?: boolean;
  blocklist?: boolean;
}

interface HistoryOptions extends PageParams {
  eventType?: number;
}

/** What differs between the products in the calls Sonarr's and Radarr's clients share. */
export interface ArrRecordTypes {
  queue: unknown;
  history: unknown;
  blocklist: unknown;
  /** A GET /manualimport row. */
  candidate: unknown;
  release: unknown;
  /** The GET /manualimport query: downloadId, folder and the product's own id. */
  importQuery: object;
  /** The POST /command body. */
  command: { name: string };
}

/** The calls Sonarr's and Radarr's clients share, typed with each product's records. */
export interface ArrClient<R extends ArrRecordTypes> extends ArrCommonClient {
  getQueue(options?: QueueOptions): Promise<PagedResponse<R['queue']>>;
  deleteQueueItem(id: number, options?: DeleteQueueItemOptions): Promise<void>;
  getHistory(options?: HistoryOptions): Promise<PagedResponse<R['history']>>;
  getBlocklist(options?: PageParams): Promise<PagedResponse<R['blocklist']>>;
  deleteBlocklistItem(id: number): Promise<void>;
  /** GET /manualimport: the files the arr would import from a download or folder, with rejections. */
  getManualImport(query: R['importQuery']): Promise<Array<R['candidate']>>;
  runCommand(payload: R['command']): Promise<CommandResource>;
  getCommand(id: number): Promise<CommandResource>;
  /** Commands the arr still holds: queued, running and recently finished. */
  listCommands(): Promise<CommandResource[]>;
  grabRelease(payload: GrabReleasePayload): Promise<R['release']>;
}

/**
 * The shared calls over one product's HTTP client. `library` is the product's cached library
 * and `libraryCommands` the command names that change it once they run; a command that does
 * invalidates the cache, like every other write through the client.
 */
export function createArrClientMethods<R extends ArrRecordTypes>(
  http: ArrHttpClient,
  library: Cached<unknown>,
  libraryCommands: readonly string[],
): ArrClient<R> {
  const commands = new Set(libraryCommands.map((name) => name.toLowerCase()));
  const changesLibrary = (name: string | undefined) =>
    name !== undefined && commands.has(name.toLowerCase());
  const write = <T>(run: () => Promise<T>) => invalidating(library, run);

  return {
    getQueue: (options) => http.get('/queue', { ...options }),
    deleteQueueItem: (id, options) => http.del(`/queue/${id}`, { ...options }),
    getHistory: (options) => http.get('/history', { ...options }),
    getBlocklist: (options) => http.get('/blocklist', { ...options }),
    deleteBlocklistItem: (id) => http.del(`/blocklist/${id}`),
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
    grabRelease: (payload) => http.post('/release', payload),
    listQualityProfiles: () => http.get('/qualityprofile'),
    listRootFolders: () => http.get('/rootfolder'),
    listTags: () => http.get('/tag'),
    getSystemStatus: () => http.get('/system/status'),
    getHealth: () => http.get('/health'),
    getDiskSpace: () => http.get('/diskspace'),
  };
}
