import { z, type ZodRawShape } from 'zod';
import { defineTool, type ToolDefinition } from '../mcp/types.js';
import {
  MAX_CANDIDATES,
  buildImportFiles,
  checkSource,
  importFolderConfirmInput,
  importFolderNeedsConfirm,
  importFolderPreview,
  manualImportInput,
  type ManualImportCandidateBase,
  type ManualImportMode,
  type ManualImportSource,
} from './manual-import.js';
import { pickDefined } from './payload.js';

// <prefix>_import_folder and <prefix>_manual_import. What differs per product (the scan command,
// what a candidate maps to, the payload of a file) is passed in; the staging, the guards and the
// command bookkeeping are shared.

type Prefix = 'sonarr' | 'radarr';

interface CommandResult {
  id: number;
  status: string;
}

interface ImportFolderOptions<C, S> {
  description: string;
  /** How the importMode input describes the files ("files" / "the file"). */
  importModeDescription: string;
  /** "DownloadedEpisodesScan" / "DownloadedMoviesScan" */
  scanCommand: string;
  /** "episodes" / "movies", as in "Scanning <path> for <noun> to import". */
  noun: string;
  summarize: (candidate: C) => S;
}

/** `<prefix>_import_folder`: scan a folder, previewing the candidates until confirm is true. */
export function createImportFolderTool<C, S>(
  client: {
    getManualImport(query: { folder: string }): Promise<C[]>;
    runCommand(payload: {
      name: string;
      path: string;
      importMode?: string;
    }): Promise<CommandResult>;
  },
  prefix: Prefix,
  options: ImportFolderOptions<C, S>,
): ToolDefinition {
  return defineTool({
    name: `${prefix}_import_folder`,
    effect: 'destructive',
    group: 'manage',
    description: options.description,
    inputSchema: {
      path: z
        .string()
        .describe(
          `Absolute path to the folder to import, as returned by ${prefix}_list_unmapped_folders (folderPath field)`,
        ),
      importMode: z
        .enum(['Auto', 'Move', 'Copy'])
        .optional()
        .describe(
          `How to handle ${options.importModeDescription}: Auto (default; this tool sends no download-client id, so treat it as Move), Move (relocate to configured library), Copy (keep original, duplicate to library); every mode needs confirm: true`,
        ),
      confirm: importFolderConfirmInput(),
    },
    handler: async ({ path, importMode, confirm }) => {
      if (importFolderNeedsConfirm(confirm)) {
        const candidates = await client.getManualImport({ folder: path });
        return importFolderPreview(prefix, candidates, options.summarize);
      }
      const command = await client.runCommand({
        name: options.scanCommand,
        path,
        ...(importMode && { importMode }),
      });
      return {
        commandId: command.id,
        status: command.status,
        message: `Scanning ${path} for ${options.noun} to import`,
      };
    },
  });
}

/** The arguments of `<prefix>_manual_import` the shared stages read. */
interface ManualImportArgs extends ManualImportSource {
  confirm?: boolean;
  files?: string[];
  overrideRejections?: boolean;
  replaceExisting?: boolean;
  importMode?: ManualImportMode;
}

interface ManualImportOptions<K extends string, C, F> {
  description: string;
  /** The product's own input, "seriesId" / "movieId": narrows what the arr matches. */
  idKey: K;
  idInput: z.ZodType;
  summarize: (candidate: C) => unknown;
  /** The command file for one candidate, or why it cannot be imported. */
  toFile: (candidate: C, args: ManualImportArgs) => F | string;
}

/**
 * `<prefix>_manual_import`: stage one lists the arr's candidates, stage two (confirm: true)
 * queues one ManualImport command for the chosen files.
 */
export function createManualImportTool<K extends string, C extends ManualImportCandidateBase, F>(
  client: {
    getManualImport(query: ManualImportSource & Partial<Record<K, number>>): Promise<C[]>;
    runCommand(payload: {
      name: string;
      importMode: ManualImportMode;
      files: F[];
    }): Promise<CommandResult>;
  },
  prefix: Prefix,
  options: ManualImportOptions<K, C, F>,
): ToolDefinition {
  const { idKey } = options;
  const run = async (args: ManualImportArgs & Partial<Record<K, number>>) => {
    checkSource(args);
    const candidates = await client.getManualImport(
      pickDefined(args, ['downloadId', 'folder', idKey]),
    );
    if (!args.confirm) {
      return {
        total: candidates.length,
        candidates: candidates.slice(0, MAX_CANDIDATES).map(options.summarize),
        confirmRequired: true,
        note: 'Nothing imported. Call again with confirm: true and files (paths from candidates) to import.',
      };
    }
    if (!args.files) throw new Error('confirm: true needs files, the candidate paths to import');
    const { paths, files } = buildImportFiles(candidates, args.files, {
      overrideRejections: args.overrideRejections,
      toFile: (candidate) => options.toFile(candidate, args),
    });
    const command = await client.runCommand({
      name: 'ManualImport',
      importMode: args.importMode ?? 'auto',
      files,
    });
    return {
      commandId: command.id,
      status: command.status,
      files: paths,
      message: `Importing ${paths.length} file(s); poll commandId with ${prefix}_get_command`,
    };
  };
  const inputSchema: ZodRawShape = { ...manualImportInput(), [idKey]: options.idInput };
  return defineTool({
    name: `${prefix}_manual_import`,
    effect: 'destructive',
    group: 'manage',
    description: options.description,
    inputSchema,
    // The MCP layer has already validated the arguments against inputSchema.
    handler: (args) => run(args as ManualImportArgs & Partial<Record<K, number>>),
  });
}
