import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';

const sonarr = { SONARR_URL: 'http://localhost:8989', SONARR_API_KEY: 'k' };
const transmission = { TRANSMISSION_URL: 'http://transmission:9091' };

function messageOf(env: NodeJS.ProcessEnv): string {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as Error).message;
  }
  throw new Error('expected loadConfig to throw');
}

describe('instance validation messages', () => {
  it('names the missing half of a key product', () => {
    expect(messageOf({ SONARR_API_KEY: 'k' })).toBe(
      'Sonarr: SONARR_API_KEY is set but SONARR_URL is not',
    );
    expect(messageOf({ SONARR_URL: 'http://h' })).toBe(
      'Sonarr: SONARR_URL is set but SONARR_API_KEY is not',
    );
  });

  it('treats whitespace-only values as unset', () => {
    expect(messageOf({ SONARR_URL: ' ', SONARR_API_KEY: ' ' })).toMatch(/^No products configured/);
  });

  it('reports a key without a URL before an invalid URL', () => {
    expect(messageOf({ SONARR_URL: 'nope' })).toBe(
      'Sonarr: SONARR_URL is set but SONARR_API_KEY is not',
    );
  });

  it('gives the exact messages for an unparseable URL, one with credentials and a bad scheme', () => {
    expect(messageOf({ ...sonarr, SONARR_URL: 'not a url' })).toBe(
      'Sonarr: SONARR_URL is not a valid URL',
    );
    expect(messageOf({ ...sonarr, SONARR_URL: 'http://u:p@h' })).toBe(
      'Sonarr: SONARR_URL must not contain credentials (user:password@); use the API key only',
    );
    expect(messageOf({ ...sonarr, SONARR_URL: 'ftp://h' })).toBe(
      'Sonarr: SONARR_URL must start with http:// or https://',
    );
    expect(messageOf({ ...sonarr, SONARR_URL: 'http://h/?a=1' })).toBe(
      'Sonarr: SONARR_URL must not contain a query string or fragment',
    );
  });

  it('checks credentials, then scheme, then query, in that order', () => {
    expect(messageOf({ ...sonarr, SONARR_URL: 'ftp://u:p@h/?a' })).toMatch(
      /must not contain credentials/,
    );
    expect(messageOf({ ...sonarr, SONARR_URL: 'ftp://h/?a' })).toMatch(/must start with/);
  });

  it('ignores the Basic-auth variables for a key product, and the key for a Basic-auth one', () => {
    expect(loadConfig({ ...sonarr, SONARR_USERNAME: 'u' }).sonarr).toEqual({
      baseUrl: 'http://localhost:8989',
      apiKey: 'k',
    });
    expect(messageOf({ TRANSMISSION_API_KEY: 'k' })).toMatch(/^No products configured/);
    expect(loadConfig({ ...transmission, TRANSMISSION_API_KEY: 'k' }).transmission).toEqual({
      baseUrl: 'http://transmission:9091',
      apiKey: '',
    });
  });

  it('gives the exact messages for a Basic-auth product', () => {
    expect(messageOf({ TRANSMISSION_USERNAME: 'u' })).toBe(
      'Transmission: TRANSMISSION_USERNAME/TRANSMISSION_PASSWORD is set but TRANSMISSION_URL is not',
    );
    expect(messageOf({ ...transmission, TRANSMISSION_PASSWORD: 'p' })).toBe(
      'Transmission: set both TRANSMISSION_USERNAME and TRANSMISSION_PASSWORD, or neither',
    );
    expect(
      messageOf({ ...transmission, TRANSMISSION_USERNAME: 'a:b', TRANSMISSION_PASSWORD: 'p' }),
    ).toBe('Transmission: TRANSMISSION_USERNAME must not contain a colon');
    expect(messageOf({ TRANSMISSION_URL: 'http://u:p@t:9091' })).toBe(
      'Transmission: TRANSMISSION_URL must not contain credentials (user:password@); use TRANSMISSION_USERNAME and TRANSMISSION_PASSWORD',
    );
    expect(messageOf({ TRANSMISSION_URL: 'http://t:9091/transmission/rpc' })).toBe(
      "Transmission: TRANSMISSION_URL is the daemon's base URL (for example http://host:9091); the server adds /transmission/rpc",
    );
  });

  it('checks the username/password pair before the colon and before the URL shape', () => {
    expect(messageOf({ TRANSMISSION_URL: 'bad', TRANSMISSION_USERNAME: 'a:b' })).toMatch(
      /set both/,
    );
    expect(
      messageOf({
        TRANSMISSION_URL: 'bad',
        TRANSMISSION_USERNAME: 'a',
        TRANSMISSION_PASSWORD: 'p',
      }),
    ).toMatch(/not a valid URL/);
  });

  it('trims the username and keeps credentials only when both are present', () => {
    expect(
      loadConfig({ ...transmission, TRANSMISSION_USERNAME: ' u ', TRANSMISSION_PASSWORD: ' p ' })
        .transmission,
    ).toEqual({ baseUrl: 'http://transmission:9091', apiKey: '', username: 'u', password: 'p' });
  });

  it('does not apply the Transmission path rule to a key product', () => {
    expect(loadConfig({ ...sonarr, SONARR_URL: 'http://h/transmission' }).sonarr?.baseUrl).toBe(
      'http://h/transmission',
    );
  });

  it('reports the legacy prefix in its own messages', () => {
    expect(messageOf({ OVERSEERR_API_KEY: 'k' })).toBe(
      'Overseerr: OVERSEERR_API_KEY is set but OVERSEERR_URL is not',
    );
  });
});

describe('loadConfig transport and token', () => {
  it('requires a token for http with the exact message', () => {
    expect(messageOf({ ...sonarr, SERVARR_MCP_TRANSPORT: 'http', SERVARR_MCP_TOKEN: ' ' })).toBe(
      'SERVARR_MCP_TOKEN is required when SERVARR_MCP_TRANSPORT is "http"',
    );
  });

  it('keeps an optional trimmed token for stdio', () => {
    expect(loadConfig({ ...sonarr, SERVARR_MCP_TOKEN: ' t ' }).token).toBe('t');
    expect(loadConfig({ ...sonarr }).token).toBeUndefined();
  });

  it('validates the port range', () => {
    expect(messageOf({ ...sonarr, SERVARR_MCP_PORT: '0' })).toBe(
      'SERVARR_MCP_PORT must be an integer between 1 and 65535 (got: 0)',
    );
    expect(messageOf({ ...sonarr, SERVARR_MCP_PORT: '65536' })).toMatch(/65535/);
    expect(loadConfig({ ...sonarr, SERVARR_MCP_PORT: '65535' }).port).toBe(65535);
  });

  it('checks products before the transport, and the transport before the port', () => {
    expect(messageOf({ SERVARR_MCP_TRANSPORT: 'x' })).toMatch(/^No products/);
    expect(messageOf({ ...sonarr, SERVARR_MCP_TRANSPORT: 'x', SERVARR_MCP_PORT: 'x' })).toMatch(
      /TRANSPORT/,
    );
  });

  it('names the companion product with its single required pair order', () => {
    expect(
      messageOf({ TAUTULLI_URL: 'http://t', TAUTULLI_API_KEY: 'k', TRANSMISSION_URL: 'http://x' }),
    ).toBe(
      'Tautulli: TAUTULLI_URL is set, but Tautulli only feeds reports that also need ' +
        'RADARR_URL/RADARR_API_KEY or SONARR_URL/SONARR_API_KEY',
    );
  });
});
