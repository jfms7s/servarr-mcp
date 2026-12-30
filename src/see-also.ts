import type { ToolDefinition } from './mcp/types.js';

/**
 * The sentences in which one product's tool names another's, e.g. pointing an Overseerr tool at
 * the Sonarr/Radarr tool that answers library questions, so a small model asked "what came out
 * this week" doesn't answer from TMDB. Each names only tools actually registered: a description
 * that names a tool the server doesn't offer sends the model to a call that fails. A warning that
 * holds without the other product stays in the tool's own description.
 */
interface SeeAlso {
  tool: string;
  /** The text for the registered tool `names`, or undefined to add nothing. */
  text: (names: ReadonlySet<string>) => string | undefined;
  /** Put the text in brackets inside the description's last sentence, not after it. */
  aside?: boolean;
}

/** "<lead> a or b.", naming the registered candidates; nothing when there are none. */
function pointer(lead: string, candidates: string[]): SeeAlso['text'] {
  return (names) => {
    const present = candidates.filter((name) => names.has(name));
    return present.length > 0 ? `${lead} ${present.join(' or ')}.` : undefined;
  };
}

const LIBRARY_LISTS = ['sonarr_list_series', 'radarr_list_movies'];

/** Said by the request tool and both direct-add tools, so it needs the request tool. */
const household: SeeAlso['text'] = (names) => {
  if (!names.has('overseerr_create_request')) return undefined;
  const adds = ['radarr_add_movie', 'sonarr_add_series'].filter((name) => names.has(name));
  const direct = adds.length > 0 ? `; use ${adds.join(' / ')} for direct adds by the owner` : '';
  return `Household requests go through Overseerr (overseerr_create_request) so they're tracked and approved${direct}.`;
};

const ARR_GRABS = [
  { name: 'sonarr_grab_release', media: 'TV episode' },
  { name: 'radarr_grab_release', media: 'movie' },
];

/** Names only the media types whose arr can grab: a movie must not be sent to Sonarr. */
const arrGrab: SeeAlso['text'] = (names) => {
  const present = ARR_GRABS.filter((grab) => names.has(grab.name));
  if (present.length === 0) return undefined;
  const media = present.map((grab) => grab.media).join(' or ');
  return `For a ${media}, use ${present.map((grab) => grab.name).join(' or ')} instead.`;
};

/** The arr grab tools' contrast with Prowlarr's direct grab. */
function unlikeProwlarr(product: string): SeeAlso['text'] {
  return (names) =>
    names.has('prowlarr_grab_release')
      ? `unlike prowlarr_grab_release, which bypasses ${product}`
      : undefined;
}

/** Prefers the arrs' queue removal to removing the torrent behind their backs. */
const queueRemoval: SeeAlso['text'] = (names) => {
  const present = ['sonarr_delete_queue_item', 'radarr_delete_queue_item'].filter((name) =>
    names.has(name),
  );
  return present.length > 0
    ? `To drop a stuck arr queue item, prefer ${present.join(' / ')}.`
    : undefined;
};

const SEE_ALSO: SeeAlso[] = [
  {
    tool: 'overseerr_discover_tv',
    text: pointer('For library episodes that aired or came out in a period, use', [
      'sonarr_get_calendar',
    ]),
  },
  {
    tool: 'overseerr_discover_movies',
    text: pointer('For library movies released in a period, use', ['radarr_get_calendar']),
  },
  {
    tool: 'overseerr_get_trending',
    text: pointer('For what aired or came out in the library, use', [
      'sonarr_get_calendar',
      'radarr_get_calendar',
    ]),
  },
  { tool: 'overseerr_search', text: pointer('To check the library itself, use', LIBRARY_LISTS) },
  {
    tool: 'overseerr_list_media',
    text: pointer('To check the library itself, use', LIBRARY_LISTS),
  },
  { tool: 'overseerr_create_request', text: household },
  { tool: 'sonarr_add_series', text: household },
  { tool: 'radarr_add_movie', text: household },
  { tool: 'prowlarr_grab_release', text: arrGrab },
  { tool: 'sonarr_grab_release', text: unlikeProwlarr('Sonarr'), aside: true },
  { tool: 'radarr_grab_release', text: unlikeProwlarr('Radarr'), aside: true },
  { tool: 'transmission_remove_torrent', text: queueRemoval },
];

/** Returns the tools with each applicable see-also text added to its description. */
export function withSeeAlso(tools: ToolDefinition[]): ToolDefinition[] {
  const names = new Set(tools.map((tool) => tool.name));
  return tools.map((tool) => {
    let description = tool.description;
    for (const entry of SEE_ALSO.filter((e) => e.tool === tool.name)) {
      const text = entry.text(names);
      if (text === undefined) continue;
      description = entry.aside
        ? description.replace(/\.$/, () => ` (${text}).`)
        : `${description} ${text}`;
    }
    return description === tool.description ? tool : { ...tool, description };
  });
}
