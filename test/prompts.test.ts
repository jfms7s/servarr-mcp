import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import type { ServarrConfig } from '../src/config.js';
import { ALL_TOOLS, type ToolSelection } from '../src/mcp/groups.js';
import { createServer } from '../src/mcp/server.js';
import { buildPrompts } from '../src/prompts.js';
import { buildToolSets, buildTools } from '../src/tools.js';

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

const TOOL_NAME = /\b(?:sonarr|radarr|prowlarr|overseerr|tautulli|transmission|servarr)_[a-z_]+/g;
const NOW = new Date('2026-12-20T10:00:00Z');

async function connect(config: ServarrConfig) {
  const server = createServer(buildTools(config));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

function promptNames(config: ServarrConfig): string[] {
  return buildPrompts(buildTools(config)).map((p) => p.name);
}

function rendered(config: ServarrConfig, name: string): string {
  const prompt = buildPrompts(buildTools(config)).find((p) => p.name === name);
  if (!prompt) throw new Error(`no prompt ${name}`);
  return prompt.render({}, NOW);
}

const configs: Record<string, ServarrConfig> = {
  everything,
  'sonarr only': { ...base, sonarr: instance },
  'radarr only': { ...base, radarr: instance },
  'radarr and tautulli': { ...base, radarr: instance, tautulli: instance },
  'read-only switch': {
    ...everything,
    toolSelection: { ...ALL_TOOLS, readOnly: true } satisfies ToolSelection,
  },
};

describe('buildPrompts', () => {
  it('offers all three v1 prompts when Sonarr, Radarr and Tautulli are configured', () => {
    expect(promptNames(everything)).toEqual([
      'queue-triage',
      'whats-on-this-week',
      'free-up-space',
    ]);
  });

  it('offers no arr prompts when neither Sonarr nor Radarr is configured', () => {
    expect(promptNames({ ...base, prowlarr: instance, overseerr: instance })).toEqual([]);
    expect(promptNames({ ...base, tautulli: instance })).toEqual([]);
  });

  it('offers free-up-space only with the cleanup report', () => {
    expect(promptNames({ ...base, sonarr: instance, radarr: instance })).toEqual([
      'queue-triage',
      'whats-on-this-week',
    ]);
  });

  it.each(Object.entries(configs))(
    'names only tools the server registers (%s)',
    (_label, config) => {
      const tools = new Set(buildTools(config).map((t) => t.name));
      for (const prompt of buildPrompts(buildTools(config))) {
        const named = prompt.render({}, NOW).match(TOOL_NAME) ?? [];
        expect(named.length, prompt.name).toBeGreaterThan(0);
        for (const name of named) expect(tools, `${prompt.name} names ${name}`).toContain(name);
      }
    },
  );

  it('names no sonarr tool when only Radarr is configured', () => {
    const text = rendered({ ...base, radarr: instance }, 'queue-triage');
    expect(text).toContain('radarr_get_queue');
    expect(text).not.toMatch(/sonarr_/);
  });

  it('only offers read steps on the read-only tool set', () => {
    const sets = buildToolSets(everything);
    const prompts = buildPrompts(sets.readOnly);
    const triage = prompts.find((p) => p.name === 'queue-triage')?.render({}) ?? '';
    const cleanup = prompts.find((p) => p.name === 'free-up-space')?.render({}) ?? '';
    expect(triage).not.toMatch(/delete_queue_item|grab_release|manual_import/);
    expect(triage).toMatch(/can only read/);
    expect(cleanup).not.toMatch(/_delete_/);
  });

  it('tells queue-triage to wait for confirmation before changing anything', () => {
    const text = rendered(everything, 'queue-triage');
    expect(text).toContain('sonarr_delete_queue_item');
    expect(text).toMatch(/until I confirm/);
  });

  it('renders whats-on-this-week with a concrete date window', () => {
    const prompt = buildPrompts(buildTools(everything)).find(
      (p) => p.name === 'whats-on-this-week',
    );
    expect(prompt?.render({}, NOW)).toContain('start 2026-12-20 and end 2026-12-27');
    expect(prompt?.render({ days: '3' }, NOW)).toContain('start 2026-12-20 and end 2026-12-23');
  });
});

describe('prompts over MCP', () => {
  it('lists the v1 prompts', async () => {
    const client = await connect(everything);
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual([
      'queue-triage',
      'whats-on-this-week',
      'free-up-space',
    ]);
    expect(prompts.find((p) => p.name === 'whats-on-this-week')?.arguments).toEqual([
      expect.objectContaining({ name: 'days', required: false }),
    ]);
  });

  it('lists no prompts when only Prowlarr and Overseerr are configured', async () => {
    const client = await connect({ ...base, prowlarr: instance, overseerr: instance });
    // No prompts registered means the server declares no prompts capability at all.
    expect(client.getServerCapabilities()?.prompts).toBeUndefined();
  });

  it('returns one user message for prompts/get', async () => {
    const client = await connect(everything);
    const result = await client.getPrompt({ name: 'queue-triage' });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).toMatchObject({
      role: 'user',
      content: { type: 'text', text: expect.stringContaining('sonarr_get_queue') },
    });
  });

  it('passes the days argument through', async () => {
    const client = await connect(everything);
    const result = await client.getPrompt({
      name: 'whats-on-this-week',
      arguments: { days: '14' },
    });
    expect(result.messages[0]?.content).toMatchObject({
      text: expect.stringContaining('next 14 days'),
    });
  });

  it.each(['0', '32', 'x'])('rejects days=%s', async (days) => {
    const client = await connect(everything);
    await expect(
      client.getPrompt({ name: 'whats-on-this-week', arguments: { days } }),
    ).rejects.toThrow();
  });
});
