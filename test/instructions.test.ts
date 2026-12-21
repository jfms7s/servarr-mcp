import { describe, expect, it } from 'vitest';
import type { ServarrConfig } from '../src/config.js';
import { buildInstructions } from '../src/instructions.js';
import { ALL_TOOLS } from '../src/mcp/groups.js';
import { buildTools } from '../src/tools.js';
import {
  TOOL_NAME,
  baseConfig as base,
  everythingConfig as everything,
  instance,
} from './helpers/config.js';
import { connectClient } from './helpers/mcp-client.js';

const readOnly: ServarrConfig = { ...everything, toolSelection: { ...ALL_TOOLS, readOnly: true } };
const overseerrOnly: ServarrConfig = { ...base, overseerr: instance };

function instructionsFor(config: ServarrConfig): string {
  const text = buildInstructions(buildTools(config));
  if (text === undefined) throw new Error('no instructions');
  return text;
}

function connect(config: ServarrConfig) {
  return connectClient(buildTools(config));
}

describe('buildInstructions', () => {
  it.each([
    ['everything', everything],
    ['sonarr only', { ...base, sonarr: instance }],
    ['overseerr only', overseerrOnly],
    ['read-only switch', readOnly],
  ])('names only tools in the list it was built from (%s)', (_label, config) => {
    const names = new Set(buildTools(config).map((tool) => tool.name));
    const mentioned = instructionsFor(config).match(TOOL_NAME) ?? [];
    expect(mentioned.length).toBeGreaterThan(0);
    for (const name of mentioned) expect(names).toContain(name);
  });

  it('routes calendar questions to sonarr and radarr', () => {
    const text = instructionsFor(everything);
    expect(text).toContain('sonarr_get_calendar');
    expect(text).toContain('radarr_get_calendar');
    expect(text).toMatch(/Overseerr.*not .*library/i);
  });

  it('tells the model nothing about sonarr or radarr when only overseerr is configured', () => {
    const text = instructionsFor(overseerrOnly);
    expect(text).not.toMatch(/sonarr_|radarr_/);
    expect(text).toMatch(/Overseerr/);
  });

  it('mentions only the configured arr', () => {
    const text = instructionsFor({ ...base, sonarr: instance });
    expect(text).toMatch(/Sonarr/);
    expect(text).not.toMatch(/Radarr/i);
  });

  it('asks for confirmation only when write tools are listed', () => {
    expect(instructionsFor(everything)).toMatch(/ask the user/i);
    expect(instructionsFor(readOnly)).not.toMatch(/ask the user/i);
  });

  it('stays under 250 words with everything configured', () => {
    expect(instructionsFor(everything).split(/\s+/).length).toBeLessThan(250);
  });

  it('returns undefined for an empty tool list', () => {
    expect(buildInstructions([])).toBeUndefined();
  });
});

describe('createServer instructions', () => {
  it.each([
    ['everything', everything],
    ['prowlarr only', { ...base, prowlarr: instance }],
  ])('sends the instructions at initialize (%s)', async (_label, config) => {
    const client = await connect(config);
    expect(client.getInstructions()).toBe(buildInstructions(buildTools(config)));
    expect(client.getInstructions()).toBeTruthy();
  });
});
