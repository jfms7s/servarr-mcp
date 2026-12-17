import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';
import { startupReport } from '../src/startup.js';
import { buildToolSets } from '../src/tools.js';

const LONG = 'f'.repeat(40);
const LONG_RO = 'r'.repeat(40);
const sonarr = { SONARR_URL: 'http://localhost', SONARR_API_KEY: 'k' };
const http = { SERVARR_MCP_TRANSPORT: 'http', SERVARR_MCP_TOKEN: LONG };

function report(env: Record<string, string>) {
  const config = loadConfig({ ...sonarr, ...env });
  return startupReport(config, buildToolSets(config));
}

describe('startupReport', () => {
  it('summarises the tools, products and selection with no warnings by default', () => {
    expect(report({})).toEqual({
      summary: '32 of 32 tools from Sonarr (groups: *:*, read-only: false)',
      warnings: [],
    });
  });

  it('counts the kept tools against what was available', () => {
    expect(report({ SERVARR_MCP_READ_ONLY: 'true' }).summary).toBe(
      '20 of 32 tools from Sonarr (groups: *:*, read-only: true)',
    );
  });

  it('adds the read-only token count over HTTP', () => {
    expect(report({ ...http, SERVARR_MCP_TOKEN_READONLY: LONG_RO })).toEqual({
      summary:
        '32 of 32 tools from Sonarr (groups: *:*, read-only: false); read-only token: 20 tools',
      warnings: [],
    });
  });

  it('fails startup when the selection leaves no tool', () => {
    expect(() => report({ SERVARR_MCP_TOOL_GROUPS: 'radarr:*' })).toThrow(
      new ConfigError(
        'SERVARR_MCP_TOOL_GROUPS/SERVARR_MCP_READ_ONLY leave none of the 32 tools (groups: radarr:*, read-only: false)',
      ),
    );
  });

  it('warns about short tokens over HTTP, naming each variable but never the token', () => {
    const { warnings } = report({
      SERVARR_MCP_TRANSPORT: 'http',
      SERVARR_MCP_TOKEN: 'shortfull',
      SERVARR_MCP_TOKEN_READONLY: 'shortro',
    });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/^SERVARR_MCP_TOKEN is 9 characters/);
    expect(warnings[1]).toMatch(/^SERVARR_MCP_TOKEN_READONLY is 7 characters/);
    expect(warnings.join(' ')).not.toMatch(/shortfull|shortro/);
  });

  it('warns when the read-only token would see no tools', () => {
    const { summary, warnings } = report({
      ...http,
      SERVARR_MCP_TOKEN_READONLY: LONG_RO,
      SERVARR_MCP_TOOL_GROUPS: '*:add',
    });
    expect(summary).toMatch(/read-only token: 0 tools$/);
    expect(warnings).toEqual([
      'SERVARR_MCP_TOKEN_READONLY is set but SERVARR_MCP_TOOL_GROUPS registers no read tools, so its requests see no tools at all',
    ]);
  });

  it('warns that the read-only token does nothing on stdio, and leaves it out of the summary', () => {
    const { summary, warnings } = report({ SERVARR_MCP_TOKEN_READONLY: LONG_RO });
    expect(summary).not.toContain('read-only token');
    expect(warnings).toEqual([
      'SERVARR_MCP_TOKEN_READONLY is ignored on the stdio transport; this session gets every registered tool (use SERVARR_MCP_READ_ONLY=true to restrict it)',
    ]);
  });

  it('does not warn about a short token on stdio, where tokens are unused', () => {
    expect(report({ SERVARR_MCP_TOKEN: 'short' }).warnings).toEqual([]);
  });
});
