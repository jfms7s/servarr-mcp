import { z } from 'zod';
import type { ToolDefinition } from './mcp/types.js';

/**
 * A named prompt (a slash command in Claude Code) for a recurring chore. Each one renders a single
 * user message that names the exact tools to call. Prompts are built from the tool list the
 * server registers, so a prompt only names tools that list holds: a product that isn't
 * configured, a tool group that is switched off or the read-only token all narrow it the same way
 * they narrow the tools.
 */
export interface PromptDefinition {
  name: string;
  title: string;
  description: string;
  /** MCP prompt arguments are strings; each schema here takes optional strings only. */
  argsSchema?: z.ZodObject<Record<string, z.ZodOptional<z.ZodType<string>>>>;
  render: (args: Record<string, string | undefined>, now?: Date) => string;
}

const ARRS = ['sonarr', 'radarr'] as const;

const DAYS_DEFAULT = 7;
const DAYS_MAX = 31;

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function list(items: string[]): string {
  return items.map((item) => `\`${item}\``).join(', ');
}

interface ToolIndex {
  has: (name: string) => boolean;
  /** Registered and changes something (not a read tool). */
  canChange: (name: string) => boolean;
}

function queueTriage({ has, canChange }: ToolIndex): PromptDefinition | undefined {
  const arrs = ARRS.filter((arr) => has(`${arr}_get_queue`));
  if (arrs.length === 0) return undefined;

  const read = (suffix: string) => arrs.map((arr) => `${arr}_${suffix}`).filter(has);
  const fixes = [
    ...arrs.map((arr) => `${arr}_delete_queue_item`),
    ...arrs.map((arr) => `${arr}_grab_release`),
    ...arrs.map((arr) => `${arr}_manual_import`),
  ].filter(canChange);

  const steps = [
    `1. Call ${list(read('get_queue'))} to see everything that is downloading or waiting to import.`,
  ];
  const lookups = [...read('get_history'), ...read('get_blocklist')];
  if (lookups.length > 0) {
    steps.push(
      `2. For items that are stuck, failed or show warnings, look them up with ${list(lookups)}.`,
    );
  }
  const status = read('get_status');
  if (status.length > 0) {
    steps.push(
      `${steps.length + 1}. Call ${list(status)} and note any health warnings that explain the stuck items (disk space, indexers, download client).`,
    );
  }
  steps.push(
    `${steps.length + 1}. Group what is wrong by cause, and list items that are fine only as a count.`,
  );
  steps.push(
    fixes.length > 0
      ? `${steps.length + 1}. Propose a fix for each group with the exact tool call (for example ${list(fixes)}). Do not run any tool that changes or deletes anything until I confirm which fixes to apply.`
      : `${steps.length + 1}. Propose a fix for each group. This session can only read, so describe the change for me to make; don't try to make it.`,
  );

  return {
    name: 'queue-triage',
    title: 'Queue triage',
    description:
      'Check the download queues, blocklists and health across the configured arrs, group what ' +
      'is stuck by cause and propose fixes. Changes nothing without your confirmation.',
    render: () => `Triage my download queue.\n\n${steps.join('\n')}`,
  };
}

const daysArg = z
  .string()
  .regex(/^\d{1,2}$/, 'days must be a whole number')
  .refine((value) => Number(value) >= 1 && Number(value) <= DAYS_MAX, {
    message: `days must be between 1 and ${DAYS_MAX}`,
  })
  .optional()
  .describe(`How many days ahead to look, 1 to ${DAYS_MAX} (default ${DAYS_DEFAULT})`);

function whatsOnThisWeek({ has }: ToolIndex): PromptDefinition | undefined {
  const calendars = ARRS.map((arr) => `${arr}_get_calendar`).filter(has);
  if (calendars.length === 0) return undefined;

  return {
    name: 'whats-on-this-week',
    title: "What's on this week",
    description:
      'List the episodes and movies due in the next days (7 by default) from the configured ' +
      'arr calendars, by day, flagging unmonitored items and ones already on disk.',
    argsSchema: z.object({ days: daysArg }),
    render: ({ days }, now = new Date()) => {
      const count = days === undefined ? DAYS_DEFAULT : Number(days);
      const start = isoDate(now);
      const end = isoDate(new Date(now.getTime() + count * 24 * 60 * 60 * 1000));
      return [
        `What's coming up in the next ${count} days?`,
        '',
        `1. Call ${list(calendars)} with start ${start} and end ${end}. If a result reports more matches than it returned, page through with offset.`,
        '2. List everything by day, earliest first: the title (series with season and episode, or movie) and whether it is monitored and already has a file.',
        "3. Flag unmonitored items, since they won't be downloaded. Read only: change nothing.",
      ].join('\n');
    },
  };
}

function freeUpSpace({ has, canChange }: ToolIndex): PromptDefinition | undefined {
  if (!has('servarr_media_cleanup_report')) return undefined;
  const deletes = ['radarr_delete_movie', 'sonarr_delete_series'].filter(canChange);

  const steps = [
    '1. Call `servarr_media_cleanup_report` (defaults are fine unless I said otherwise).',
    '2. Show the largest items first: title, size on disk, last played and how it was matched. Point out rows matched only by title, since those are a best guess.',
  ];
  steps.push(
    deletes.length > 0
      ? `3. Ask me which items to delete. Delete nothing until I pick. For each one I pick, call the tool its deleteWith names (${list(deletes)}) with its arrId, show me the preview it returns, and pass its confirm flag only after I say yes to that preview.`
      : "3. This session can't delete, so stop at the list: tell me how much space each item would free.",
  );

  return {
    name: 'free-up-space',
    title: 'Free up space',
    description:
      'Find unwatched movies and shows taking the most disk space (Tautulli plays joined to ' +
      'Radarr and Sonarr), then delete only the ones you confirm, each after a preview.',
    render: () => `Help me free up disk space.\n\n${steps.join('\n')}`,
  };
}

export function buildPrompts(tools: ToolDefinition[]): PromptDefinition[] {
  const effects = new Map(tools.map((tool) => [tool.name, tool.effect]));
  const index: ToolIndex = {
    has: (name) => effects.has(name),
    canChange: (name) => effects.has(name) && effects.get(name) !== 'read',
  };
  return [queueTriage(index), whatsOnThisWeek(index), freeUpSpace(index)].filter(
    (prompt): prompt is PromptDefinition => prompt !== undefined,
  );
}
