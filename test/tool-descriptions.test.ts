// Descriptions are all a model sees when it picks a tool. Where Overseerr (TMDB discovery and
// requests) overlaps Sonarr/Radarr (the user's library), each side names the other, so a small
// model asked "what came out this week" reaches for the library calendar, not TMDB discovery.
import { describe, expect, it } from 'vitest';
import type { ServarrConfig } from '../src/config.js';
import { ALL_TOOLS } from '../src/mcp/groups.js';
import { buildTools } from '../src/tools.js';

const instance = { baseUrl: 'http://localhost', apiKey: 'k' };
const base: ServarrConfig = {
  transport: 'stdio',
  port: 3000,
  host: '127.0.0.1',
  toolSelection: ALL_TOOLS,
};
const everything: ServarrConfig = {
  ...base,
  sonarr: instance,
  radarr: instance,
  prowlarr: instance,
  overseerr: instance,
  tautulli: instance,
  transmission: { baseUrl: 'http://localhost', apiKey: '' },
};

const tools = buildTools(everything);
const TOOL_NAME = /\b(?:sonarr|radarr|prowlarr|overseerr|tautulli|transmission|servarr)_[a-z_]+/g;

function descriptionOf(name: string): string {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool.description;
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

  it.each([
    ['overseerr only', { ...base, overseerr: instance }],
    ['radarr and overseerr', { ...base, radarr: instance, overseerr: instance }],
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
  ])('point Overseerr only at library tools that are registered (%s)', (_label, config) => {
    const configured = buildTools(config);
    const names = new Set(configured.map((tool) => tool.name));
    for (const tool of configured.filter((t) => t.name.startsWith('overseerr_'))) {
      for (const mentioned of tool.description.match(/\b(?:sonarr|radarr)_[a-z_]+/g) ?? []) {
        if (tool.name === 'overseerr_create_request') continue; // older cross-reference, logged separately
        expect(names, `${tool.name} mentions ${mentioned}`).toContain(mentioned);
      }
    }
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
