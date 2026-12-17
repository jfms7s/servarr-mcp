import { describe, expect, it } from 'vitest';
import { loadConfig, type ServarrConfig } from '../src/config.js';
import { ALL_TOOLS, TOOL_GROUPS } from '../src/mcp/groups.js';
import { annotationsFor } from '../src/mcp/types.js';
import { buildToolSets, buildTools } from '../src/tools.js';

const instance = { baseUrl: 'http://localhost', apiKey: 'k' };
const stack: ServarrConfig = {
  transport: 'stdio',
  port: 3000,
  host: '127.0.0.1',
  toolSelection: ALL_TOOLS,
  sonarr: instance,
  radarr: instance,
  prowlarr: instance,
  overseerr: instance,
  tautulli: instance,
  transmission: { baseUrl: 'http://localhost', apiKey: '' },
};

/** The whole stack with the selection the env would give. */
const withEnv = (env: Record<string, string>) => {
  const { toolSelection } = loadConfig({
    SONARR_URL: 'http://localhost',
    SONARR_API_KEY: 'k',
    ...env,
  });
  return buildToolSets({ ...stack, toolSelection });
};
const names = (env: Record<string, string>) => withEnv(env).full.map((t) => t.name);

/** Every tool that is not in `read`, by group. Changing a tool's group means changing this. */
const NON_READ_GROUPS = {
  add: [
    'overseerr_create_request',
    'overseerr_retry_request',
    'prowlarr_run_command',
    'prowlarr_test_indexer',
    'radarr_add_movie',
    'radarr_grab_release',
    'radarr_run_command',
    'sonarr_add_series',
    'sonarr_grab_release',
    'sonarr_run_command',
  ],
  manage: [
    'overseerr_update_request',
    'overseerr_update_request_status',
    'radarr_bulk_edit_movies',
    'radarr_import_folder',
    'radarr_manual_import',
    'radarr_update_movie',
    'sonarr_bulk_edit_series',
    'sonarr_import_folder',
    'sonarr_manual_import',
    'sonarr_monitor_episodes',
    'sonarr_update_series',
    'transmission_control_torrents',
  ],
  destroy: [
    'overseerr_delete_media',
    'overseerr_delete_request',
    'radarr_delete_blocklist_item',
    'radarr_delete_movie',
    'radarr_delete_movie_file',
    'radarr_delete_queue_item',
    'sonarr_delete_blocklist_item',
    'sonarr_delete_episode_file',
    'sonarr_delete_queue_item',
    'sonarr_delete_series',
    'transmission_remove_torrent',
  ],
  grab: ['prowlarr_grab_release'],
};

describe('tool groups', () => {
  const all = buildTools(stack);

  it('gives every tool a known group', () => {
    expect(all).toHaveLength(98);
    for (const tool of all) expect(TOOL_GROUPS, tool.name).toContain(tool.group);
  });

  it('puts exactly the read tools in read', () => {
    for (const tool of all) expect(tool.group === 'read', tool.name).toBe(tool.effect === 'read');
  });

  it('pins the group of every tool that changes something', () => {
    for (const [group, members] of Object.entries(NON_READ_GROUPS)) {
      const actual = all
        .filter((t) => t.group === group)
        .map((t) => t.name)
        .sort();
      expect(actual, group).toEqual(members);
    }
  });

  it('puts every delete in destroy', () => {
    for (const tool of all.filter((t) => /_delete_|_remove_/.test(t.name)))
      expect(tool.group, tool.name).toBe('destroy');
  });
});

describe('buildToolSets', () => {
  it('registers every tool when nothing is set, as before groups existed', () => {
    const sets = withEnv({});
    expect(sets.available).toBe(98);
    expect(sets.full).toHaveLength(98);
    expect(sets.full.map((t) => t.name)).toEqual(buildTools(stack).map((t) => t.name));
  });

  it('keeps only read tools with SERVARR_MCP_READ_ONLY=true', () => {
    const kept = names({ SERVARR_MCP_READ_ONLY: 'true' });
    expect(kept).toHaveLength(64);
    expect(kept).toContain('radarr_list_movies');
    expect(kept).toContain('servarr_trace_title');
    for (const gone of ['radarr_delete_movie', 'sonarr_bulk_edit_series', 'prowlarr_grab_release'])
      expect(kept).not.toContain(gone);
    expect(kept.filter((n) => /delete_|bulk_edit_|grab_release/.test(n))).toEqual([]);
  });

  it('gives *:read the same tools as read-only', () => {
    expect(names({ SERVARR_MCP_TOOL_GROUPS: '*:read' })).toEqual(
      names({ SERVARR_MCP_READ_ONLY: 'true' }),
    );
  });

  it('filters per product and group, with servarr naming the cross-product tools', () => {
    expect(names({ SERVARR_MCP_TOOL_GROUPS: 'transmission:*' })).toEqual([
      'transmission_list_torrents',
      'transmission_get_torrent',
      'transmission_control_torrents',
      'transmission_remove_torrent',
    ]);
    expect(names({ SERVARR_MCP_TOOL_GROUPS: 'servarr:read' })).toEqual([
      'servarr_media_cleanup_report',
      'servarr_trace_title',
    ]);
    expect(names({ SERVARR_MCP_TOOL_GROUPS: '*:destroy,prowlarr:grab' }).sort()).toEqual(
      [...NON_READ_GROUPS.destroy, ...NON_READ_GROUPS.grab].sort(),
    );
  });

  it('applies read-only on top of the groups', () => {
    expect(
      names({ SERVARR_MCP_TOOL_GROUPS: 'overseerr:*', SERVARR_MCP_READ_ONLY: 'true' }).every(
        (n) => n.startsWith('overseerr_') && !/create|retry|update|delete/.test(n),
      ),
    ).toBe(true);
  });

  it('still feeds the cross-product tools when their products are filtered out', () => {
    // Clients are built from the configured products, not from the selected tools.
    expect(names({ SERVARR_MCP_TOOL_GROUPS: 'servarr:*' })).toContain(
      'servarr_media_cleanup_report',
    );
  });

  it('derives the read-only token set from the full set, so it never sees more', () => {
    const sets = withEnv({ SERVARR_MCP_TOOL_GROUPS: 'sonarr:*,radarr:read' });
    expect(sets.readOnly.length).toBeGreaterThan(0);
    for (const tool of sets.readOnly) {
      expect(sets.full).toContain(tool);
      expect(annotationsFor(tool.effect), tool.name).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
      });
    }
    expect(sets.readOnly.map((t) => t.name)).toEqual(
      sets.full.filter((t) => t.effect === 'read').map((t) => t.name),
    );
  });

  it('counts what was available before filtering', () => {
    const sets = withEnv({ SERVARR_MCP_TOOL_GROUPS: 'prowlarr:grab' });
    expect(sets.available).toBe(98);
    expect(sets.full.map((t) => t.name)).toEqual(['prowlarr_grab_release']);
  });
});
