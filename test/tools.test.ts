import { describe, expect, it } from 'vitest';
import { ALL_TOOLS } from '../src/mcp/groups.js';
import type { ServarrConfig } from '../src/config.js';
import { annotationsFor } from '../src/mcp/types.js';
import { buildTools } from '../src/tools.js';

const instance = { baseUrl: 'http://localhost', apiKey: 'k' };
const base: ServarrConfig = {
  transport: 'stdio',
  port: 3000,
  host: '127.0.0.1',
  toolSelection: ALL_TOOLS,
};

describe('buildTools', () => {
  it('registers only the configured products', () => {
    const names = buildTools({ ...base, sonarr: instance }).map((t) => t.name);
    expect(names.some((n) => n.startsWith('sonarr_'))).toBe(true);
    expect(names.some((n) => n.startsWith('radarr_'))).toBe(false);
    expect(names.some((n) => n.startsWith('prowlarr_'))).toBe(false);
    expect(names.some((n) => n.startsWith('overseerr_'))).toBe(false);
  });

  it('registers every product when all four are configured', () => {
    const names = buildTools({
      ...base,
      sonarr: instance,
      radarr: instance,
      prowlarr: instance,
      overseerr: instance,
    }).map((t) => t.name);

    expect(names.filter((n) => n.startsWith('sonarr_'))).toHaveLength(31);
    expect(names.filter((n) => n.startsWith('radarr_'))).toHaveLength(29);
    expect(names.filter((n) => n.startsWith('prowlarr_'))).toHaveLength(11);
    expect(names.filter((n) => n.startsWith('overseerr_'))).toHaveLength(21);
  });

  it('registers the four Transmission tools from a URL alone', () => {
    const names = buildTools({
      ...base,
      transmission: { baseUrl: 'http://localhost', apiKey: '' },
    }).map((t) => t.name);
    expect(names).toEqual([
      'transmission_list_torrents',
      'transmission_get_torrent',
      'transmission_control_torrents',
      'transmission_remove_torrent',
    ]);
  });

  it('produces globally unique tool names', () => {
    const names = buildTools({
      ...base,
      sonarr: instance,
      radarr: instance,
      prowlarr: instance,
      overseerr: instance,
    }).map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('registers a partial stack without the missing product', () => {
    const names = buildTools({ ...base, sonarr: instance, prowlarr: instance }).map((t) => t.name);
    expect(names.some((n) => n.startsWith('prowlarr_'))).toBe(true);
    expect(names.some((n) => n.startsWith('radarr_'))).toBe(false);
    expect(names.some((n) => n.startsWith('overseerr_'))).toBe(false);
  });

  it('registers overseerr when configured', () => {
    const names = buildTools({ ...base, overseerr: instance }).map((t) => t.name);
    expect(names.every((n) => n.startsWith('overseerr_'))).toBe(true);
    expect(names).toHaveLength(21);
  });

  it('registers servarr_trace_title when Sonarr or Radarr is configured, and only then', () => {
    const has = (
      config: Pick<ServarrConfig, 'sonarr' | 'radarr' | 'prowlarr' | 'overseerr' | 'transmission'>,
    ) => buildTools({ ...base, ...config }).some((t) => t.name === 'servarr_trace_title');
    expect(has({ sonarr: instance })).toBe(true);
    expect(has({ radarr: instance })).toBe(true);
    expect(has({ radarr: instance, prowlarr: instance, overseerr: instance })).toBe(true);
    expect(has({ prowlarr: instance })).toBe(false);
    expect(has({ overseerr: instance })).toBe(false);
    expect(has({ prowlarr: instance, overseerr: instance })).toBe(false);
    expect(has({ transmission: { baseUrl: 'http://localhost', apiKey: '' } })).toBe(false);
  });

  it('marks servarr_trace_title read-only', () => {
    const tool = buildTools({ ...base, radarr: instance }).find(
      (t) => t.name === 'servarr_trace_title',
    );
    expect(tool && annotationsFor(tool.effect)).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
    });
  });

  describe('effects and annotations', () => {
    const all = buildTools({
      ...base,
      sonarr: instance,
      radarr: instance,
      prowlarr: instance,
      overseerr: instance,
    });

    it('classifies every tool', () => {
      for (const tool of all) {
        expect(['read', 'write', 'destructive'], tool.name).toContain(tool.effect);
        expect(typeof annotationsFor(tool.effect).readOnlyHint, tool.name).toBe('boolean');
      }
    });

    it('marks every delete, update, bulk edit, grab and import tool destructive', () => {
      const destructive = all.filter((t) =>
        /_(delete_|update_|bulk_edit_|grab_release$|import_folder$|manual_import$)/.test(t.name),
      );
      expect(destructive.length).toBeGreaterThan(0);
      for (const tool of destructive)
        expect(annotationsFor(tool.effect), tool.name).toEqual({
          readOnlyHint: false,
          destructiveHint: true,
        });
    });

    it('never marks a destructive tool read-only', () => {
      for (const tool of all.filter((t) => t.effect === 'destructive')) {
        expect(annotationsFor(tool.effect).readOnlyHint, tool.name).toBe(false);
      }
    });
  });

  it('tells the request and add tools apart in their descriptions', () => {
    const all = buildTools({ ...base, sonarr: instance, radarr: instance, overseerr: instance });
    for (const name of ['overseerr_create_request', 'radarr_add_movie', 'sonarr_add_series']) {
      const tool = all.find((t) => t.name === name);
      expect(tool?.description, name).toContain(
        "Household requests go through Overseerr (overseerr_create_request) so they're tracked and approved; " +
          'use radarr_add_movie / sonarr_add_series for direct adds by the owner.',
      );
    }
  });
});
