import { describe, expect, it } from 'vitest';
import {
  ALL_TOOLS,
  describeSelection,
  filterTools,
  isReadTool,
  parseToolGroups,
  type ToolGroup,
} from '../../src/mcp/groups.js';

const products = ['sonarr', 'radarr', 'prowlarr'];

describe('parseToolGroups', () => {
  it('means every tool when unset or blank', () => {
    expect(parseToolGroups(undefined, products)).toEqual(ALL_TOOLS.groups);
    expect(parseToolGroups('', products)).toEqual(ALL_TOOLS.groups);
    expect(parseToolGroups(' , ', products)).toEqual(ALL_TOOLS.groups);
  });

  it('parses product:group entries, trimming and lower-casing them', () => {
    expect(parseToolGroups(' Sonarr:READ , radarr:add,', products)).toEqual([
      { product: 'sonarr', group: 'read' },
      { product: 'radarr', group: 'add' },
    ]);
  });

  it('allows * on either side and alone', () => {
    expect(parseToolGroups('*:read,sonarr:*,*', products)).toEqual([
      { product: '*', group: 'read' },
      { product: 'sonarr', group: '*' },
      { product: '*', group: '*' },
    ]);
  });

  it('rejects an unknown product, naming it and the entry', () => {
    expect(() => parseToolGroups('lidarr:read', products)).toThrow(
      'unknown product "lidarr" in "lidarr:read" (one of sonarr, radarr, prowlarr)',
    );
  });

  it('rejects an unknown group, naming it and the entry', () => {
    expect(() => parseToolGroups('sonarr:delete', products)).toThrow(
      'unknown group "delete" in "sonarr:delete" (one of read, add, manage, destroy, grab)',
    );
  });

  it('rejects an entry that is not product:group', () => {
    expect(() => parseToolGroups('sonarr', products)).toThrow('"sonarr" is not <product>:<group>');
    expect(() => parseToolGroups('sonarr:read:x', products)).toThrow('is not <product>:<group>');
    expect(() => parseToolGroups(':read', products)).toThrow('unknown product ""');
  });
});

describe('filterTools', () => {
  const tool = (name: string, effect: string, group: ToolGroup) => ({ name, effect, group });
  const owned = [
    { product: 'sonarr', tool: tool('sonarr_list', 'read', 'read') },
    { product: 'sonarr', tool: tool('sonarr_add', 'write', 'add') },
    { product: 'sonarr', tool: tool('sonarr_delete', 'destructive', 'destroy') },
    { product: 'radarr', tool: tool('radarr_list', 'read', 'read') },
    { product: 'radarr', tool: tool('radarr_update', 'destructive', 'manage') },
    { product: 'prowlarr', tool: tool('prowlarr_grab', 'destructive', 'grab') },
  ];
  const names = (groups: string, readOnly = false) =>
    filterTools(owned, { readOnly, groups: parseToolGroups(groups, products) }).map((t) => t.name);

  it('keeps everything by default, in order', () => {
    expect(filterTools(owned, ALL_TOOLS)).toEqual(owned.map((o) => o.tool));
  });

  it('keeps the tools any rule matches', () => {
    expect(names('sonarr:read,radarr:*')).toEqual(['sonarr_list', 'radarr_list', 'radarr_update']);
    expect(names('*:destroy,prowlarr:grab')).toEqual(['sonarr_delete', 'prowlarr_grab']);
  });

  it('keeps only read tools when read-only, whatever the groups say', () => {
    expect(names('*', true)).toEqual(['sonarr_list', 'radarr_list']);
    expect(names('sonarr:*', true)).toEqual(['sonarr_list']);
    expect(names('*:destroy', true)).toEqual([]);
  });

  it('gives *:read and read-only the same tools', () => {
    expect(names('*:read')).toEqual(names('*', true));
  });
});

describe('isReadTool', () => {
  it('needs both the read effect and the read group', () => {
    expect(isReadTool({ effect: 'read', group: 'read' })).toBe(true);
    expect(isReadTool({ effect: 'write', group: 'read' })).toBe(false);
    expect(isReadTool({ effect: 'read', group: 'add' })).toBe(false);
  });
});

describe('describeSelection', () => {
  it('names the groups and the read-only switch', () => {
    expect(describeSelection(ALL_TOOLS)).toBe('groups: *:*, read-only: false');
    expect(
      describeSelection({ readOnly: true, groups: parseToolGroups('sonarr:read,*:add', products) }),
    ).toBe('groups: sonarr:read,*:add, read-only: true');
  });
});
