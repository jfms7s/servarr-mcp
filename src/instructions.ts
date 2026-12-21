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

/** One routing line: rendered with the `tools` that are registered, skipped when there are none. */
interface Route {
  tools: string[];
  render: (present: string[]) => string;
}

const ARR_LIBRARY: Record<string, string> = {
  sonarr_get_calendar: "Sonarr holds the user's TV shows",
  radarr_get_calendar: "Radarr holds the user's movies",
};

function either(names: string[]): string {
  return names.map((name) => `\`${name}\``).join(' or ');
}

const ROUTES: Route[] = [
  {
    tools: ['sonarr_get_calendar', 'radarr_get_calendar'],
    render: (present) =>
      `${present.map((name) => ARR_LIBRARY[name]).join('; ')}. For what aired, is airing or ` +
      `came out in a period, call ${either(present)} with explicit start and end dates.`,
  },
  {
    tools: ['sonarr_list_series', 'radarr_list_movies'],
    render: (present) => `For what is in the library ("do I have X"), call ${either(present)}.`,
  },
  {
    tools: ['overseerr_search'],
    render: () =>
      'Overseerr is TMDB discovery and requests: use the `overseerr_*` tools (start with ' +
      '`overseerr_search`) to find titles not in the library, see trending titles, or file ' +
      'and manage requests. Not for library or calendar questions.',
  },
  {
    tools: ['sonarr_get_queue', 'radarr_get_queue'],
    render: (present) => `For downloads in progress, call ${either(present)}.`,
  },
  {
    tools: ['transmission_list_torrents'],
    render: () => 'For torrent state, call `transmission_list_torrents`.',
  },
  {
    tools: ['prowlarr_list_indexers'],
    render: () => 'Prowlarr manages the indexers (`prowlarr_*` tools).',
  },
  {
    tools: ['servarr_trace_title'],
    render: () => 'For why a title has not downloaded, call `servarr_trace_title`.',
  },
];

const CONFIRM = 'Ask the user before calling any tool that adds, changes or deletes something.';

export function buildInstructions(tools: ToolDefinition[]): string | undefined {
  const names = new Set(tools.map((tool) => tool.name));
  const lines = ROUTES.flatMap((route) => {
    const present = route.tools.filter((name) => names.has(name));
    return present.length > 0 ? [route.render(present)] : [];
  });
  if (lines.length === 0) return undefined;
  if (tools.some((tool) => tool.effect !== 'read')) lines.push(CONFIRM);
  return ['servarr-mcp: which tool to use.', ...lines.map((line) => `- ${line}`)].join('\n');
}
