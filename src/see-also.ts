import type { ToolDefinition } from './mcp/types.js';

/**
 * Sentences that point an Overseerr tool at the Sonarr/Radarr tool that answers library
 * questions, so a small model asked "what came out this week" doesn't answer from TMDB. Each is
 * added only for the candidates actually registered: a description that names a tool the server
 * doesn't offer sends the model to a call that fails.
 */
interface SeeAlso {
  tool: string;
  lead: string;
  candidates: string[];
}

const LIBRARY_LISTS = ['sonarr_list_series', 'radarr_list_movies'];

const SEE_ALSO: SeeAlso[] = [
  {
    tool: 'overseerr_discover_tv',
    lead: 'For library episodes that aired or came out in a period, use',
    candidates: ['sonarr_get_calendar'],
  },
  {
    tool: 'overseerr_discover_movies',
    lead: 'For library movies released in a period, use',
    candidates: ['radarr_get_calendar'],
  },
  {
    tool: 'overseerr_get_trending',
    lead: 'For what aired or came out in the library, use',
    candidates: ['sonarr_get_calendar', 'radarr_get_calendar'],
  },
  { tool: 'overseerr_search', lead: 'To check the library itself, use', candidates: LIBRARY_LISTS },
  {
    tool: 'overseerr_list_media',
    lead: 'To check the library itself, use',
    candidates: LIBRARY_LISTS,
  },
];

/** Returns the tools with each applicable see-also sentence appended to its description. */
export function withSeeAlso(tools: ToolDefinition[]): ToolDefinition[] {
  const names = new Set(tools.map((tool) => tool.name));
  return tools.map((tool) => {
    const sentences = SEE_ALSO.filter((entry) => entry.tool === tool.name).flatMap((entry) => {
      const present = entry.candidates.filter((name) => names.has(name));
      return present.length > 0 ? [`${entry.lead} ${present.join(' or ')}.`] : [];
    });
    return sentences.length > 0
      ? { ...tool, description: `${tool.description} ${sentences.join(' ')}` }
      : tool;
  });
}
