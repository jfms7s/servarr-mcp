// Descriptions are all a model sees when it picks a tool. Where Overseerr (TMDB discovery and
// requests) overlaps Sonarr/Radarr (the user's library), each side names the other, so a small
// model asked "what came out this week" reaches for the library calendar, not TMDB discovery.
import { describe, expect, it } from 'vitest';
import type { ServarrConfig } from '../src/config.js';
import { TOOL_GROUPS } from '../src/mcp/groups.js';
import { buildTools } from '../src/tools.js';
import {
  TOOL_NAME,
  baseConfig as base,
  everythingConfig as everything,
  instance,
} from './helpers/config.js';
import { findTool } from './helpers/tools.js';

const tools = buildTools(everything);

function descriptionOf(name: string): string {
  return findTool(tools, name).description;
}

describe('tool descriptions', () => {
  it('name only tools that exist', () => {
    const names = new Set(tools.map((tool) => tool.name));
    for (const tool of tools) {
      for (const mentioned of tool.description.match(TOOL_NAME) ?? []) {
        expect(names, `${tool.name} mentions ${mentioned}`).toContain(mentioned);
      }
    }
  });

  it.each<[string, ServarrConfig]>([
    ...(['sonarr', 'radarr', 'prowlarr', 'overseerr', 'transmission'] as const).map(
      (product): [string, ServarrConfig] => [`${product} only`, { ...base, [product]: instance }],
    ),
    ['radarr and overseerr', { ...base, radarr: instance, overseerr: instance }],
    ...TOOL_GROUPS.map((group): [string, ServarrConfig] => [
      `every product, ${group} group only`,
      { ...everything, toolSelection: { readOnly: false, groups: [{ product: '*', group }] } },
    ]),
    [
      'every product, read-only',
      { ...everything, toolSelection: { ...everything.toolSelection, readOnly: true } },
    ],
    [
      'overseerr with the sonarr groups off',
      {
        ...everything,
        toolSelection: {
          readOnly: false,
          groups: [
            { product: 'overseerr', group: '*' },
            { product: 'radarr', group: '*' },
          ],
        },
      },
    ],
  ])("name another product's tool only when it is registered (%s)", (_label, config) => {
    const configured = buildTools(config);
    const names = new Set(configured.map((tool) => tool.name));
    for (const tool of configured) {
      const own = tool.name.slice(0, tool.name.indexOf('_') + 1);
      for (const mentioned of tool.description.match(TOOL_NAME) ?? []) {
        if (mentioned.startsWith(own)) continue;
        expect(names, `${tool.name} mentions ${mentioned}`).toContain(mentioned);
      }
    }
  });

  it('keep every cross-product sentence when everything is configured', () => {
    const household =
      "Household requests go through Overseerr (overseerr_create_request) so they're tracked " +
      'and approved; use radarr_add_movie / sonarr_add_series for direct adds by the owner.';
    for (const name of ['overseerr_create_request', 'sonarr_add_series', 'radarr_add_movie']) {
      expect(descriptionOf(name)).toContain(household);
    }
    expect(descriptionOf('prowlarr_grab_release')).toContain(
      'For a TV episode or movie, use sonarr_grab_release or radarr_grab_release instead.',
    );
    expect(descriptionOf('sonarr_grab_release')).toContain(
      'imported by Sonarr (unlike prowlarr_grab_release, which bypasses Sonarr).',
    );
    expect(descriptionOf('radarr_grab_release')).toContain(
      'tracks and imports (unlike prowlarr_grab_release, which bypasses Radarr).',
    );
    expect(descriptionOf('transmission_remove_torrent')).toContain(
      'To drop a stuck arr queue item, prefer sonarr_delete_queue_item / radarr_delete_queue_item.',
    );
  });

  it('keep the warnings when the other product is not configured', () => {
    for (const [product, warning] of [
      ['sonarr', 'Starts a real download tracked and imported by Sonarr.'],
      ['radarr', 'This starts a real download that Radarr tracks and imports.'],
    ] as const) {
      const grab = findTool(
        buildTools({ ...base, [product]: instance }),
        `${product}_grab_release`,
      );
      expect(grab.description.endsWith(warning), grab.description).toBe(true);
    }
    const prowlarr = buildTools({ ...base, prowlarr: instance });
    expect(findTool(prowlarr, 'prowlarr_grab_release').description).toContain(
      'This bypasses Sonarr and Radarr: they will not track or import the download.',
    );
  });

  it.each([
    ['sonarr', 'For a TV episode, use sonarr_grab_release instead.'],
    ['radarr', 'For a movie, use radarr_grab_release instead.'],
  ] as const)('send only the media type %s handles to its grab', (product, sentence) => {
    const configured = buildTools({ ...base, prowlarr: instance, [product]: instance });
    expect(findTool(configured, 'prowlarr_grab_release').description).toContain(sentence);
  });

  it('names only the registered library tool when one arr is configured', () => {
    const configured = buildTools({ ...base, radarr: instance, overseerr: instance });
    const trending = configured.find((t) => t.name === 'overseerr_get_trending');
    expect(trending?.description).toContain('radarr_get_calendar');
    expect(trending?.description).toMatch(/not the user's library/i);
  });

  it('point TMDB discovery at the library calendars', () => {
    expect(descriptionOf('overseerr_discover_tv')).toContain('sonarr_get_calendar');
    expect(descriptionOf('overseerr_discover_movies')).toContain('radarr_get_calendar');
    expect(descriptionOf('overseerr_get_trending')).toContain('sonarr_get_calendar');
    expect(descriptionOf('overseerr_get_trending')).toContain('radarr_get_calendar');
    for (const name of [
      'overseerr_discover_tv',
      'overseerr_discover_movies',
      'overseerr_get_trending',
    ]) {
      expect(descriptionOf(name)).toMatch(/not the user's library/i);
      expect(descriptionOf(name)).not.toMatch(/upcoming/i);
    }
  });

  it('point Overseerr lookups at the arr libraries', () => {
    for (const name of ['overseerr_search', 'overseerr_list_media']) {
      expect(descriptionOf(name)).toContain('sonarr_list_series');
      expect(descriptionOf(name)).toContain('radarr_list_movies');
    }
  });

  it('say the calendars answer what came out', () => {
    for (const name of ['sonarr_get_calendar', 'radarr_get_calendar']) {
      expect(descriptionOf(name)).toMatch(/came out/i);
      expect(descriptionOf(name)).toMatch(/library/i);
    }
  });

  it('say the arr lookups search outside the library', () => {
    for (const name of ['sonarr_lookup_series', 'radarr_lookup_movie']) {
      expect(descriptionOf(name)).toMatch(/not the user's library/i);
    }
  });
});
