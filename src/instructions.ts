import type { ToolDefinition } from './mcp/types.js';

/**
 * The MCP `instructions` the server sends at initialize: a few lines telling the model which
 * product answers which kind of question. Small models otherwise reach for Overseerr's TMDB
 * discovery tools when asked what came out this week. Open WebUI appends these to the system
 * prompt of every chat, so they stay short.
 *
 * Built from the tool list the server registers, like the prompts, so a line appears only when
 * the tools it names are there: an unconfigured product, a switched-off group or the read-only
 * token narrow it the same way they narrow the tools.
 */
export function buildInstructions(tools: ToolDefinition[]): string | undefined {
  const names = new Set(tools.map((tool) => tool.name));
  const present = (...candidates: string[]) => candidates.filter((name) => names.has(name));
  const either = (items: string[]) => items.map((item) => `\`${item}\``).join(' or ');
  const lines: string[] = [];

  const calendars = present('sonarr_get_calendar', 'radarr_get_calendar');
  if (calendars.length > 0) {
    const libraryOf = [
      names.has('sonarr_get_calendar') ? "Sonarr holds the user's TV shows" : undefined,
      names.has('radarr_get_calendar') ? "Radarr holds the user's movies" : undefined,
    ].filter((part) => part !== undefined);
    lines.push(
      `${libraryOf.join('; ')}. For what aired, is airing or came out in a period, ` +
        `call ${either(calendars)} with explicit start and end dates.`,
    );
  }

  const libraries = present('sonarr_list_series', 'radarr_list_movies');
  if (libraries.length > 0) {
    lines.push(`For what is in the library ("do I have X"), call ${either(libraries)}.`);
  }

  if (names.has('overseerr_search')) {
    lines.push(
      'Overseerr is TMDB discovery and requests: use the `overseerr_*` tools (start with ' +
        '`overseerr_search`) to find titles not in the library, see trending titles, or file ' +
        'and manage requests. Not for library or calendar questions.',
    );
  }

  const queues = present('sonarr_get_queue', 'radarr_get_queue');
  if (queues.length > 0) lines.push(`For downloads in progress, call ${either(queues)}.`);
  if (names.has('transmission_list_torrents')) {
    lines.push('For torrent state, call `transmission_list_torrents`.');
  }

  if (names.has('prowlarr_list_indexers')) {
    lines.push('Prowlarr manages the indexers (`prowlarr_*` tools).');
  }

  if (names.has('servarr_trace_title')) {
    lines.push('For why a title has not downloaded, call `servarr_trace_title`.');
  }

  if (lines.length === 0) return undefined;

  if (tools.some((tool) => tool.effect !== 'read')) {
    lines.push('Ask the user before calling any tool that adds, changes or deletes something.');
  }

  return ['servarr-mcp: which tool to use.', ...lines.map((line) => `- ${line}`)].join('\n');
}
