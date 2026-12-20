import { describe, expect, it } from 'vitest';
import { ConfigError, MIN_TOKEN_LENGTH, loadConfig, weakTokenWarning } from '../src/config.js';

const base = {
  SONARR_URL: 'http://localhost:8989',
  SONARR_API_KEY: 'sonarr-key',
};

describe('loadConfig', () => {
  it('enables a product when both url and key are present', () => {
    const config = loadConfig({ ...base });
    expect(config.sonarr).toEqual({ baseUrl: 'http://localhost:8989', apiKey: 'sonarr-key' });
    expect(config.radarr).toBeUndefined();
    expect(config.prowlarr).toBeUndefined();
  });

  it('strips a trailing slash from the base url', () => {
    const config = loadConfig({ ...base, SONARR_URL: 'http://localhost:8989/' });
    expect(config.sonarr?.baseUrl).toBe('http://localhost:8989');
  });

  it('throws when a product has a url but no key', () => {
    expect(() => loadConfig({ SONARR_URL: 'http://localhost:8989' })).toThrow(ConfigError);
  });

  it('throws when a product has a key but no url', () => {
    expect(() => loadConfig({ SONARR_API_KEY: 'k' })).toThrow(ConfigError);
  });

  it('throws when no product is configured at all', () => {
    expect(() => loadConfig({})).toThrow(/at least one/i);
  });

  it('keeps the exact no-products message', () => {
    expect(() => loadConfig({})).toThrow(
      'No products configured. Set at least one of SONARR_URL/SONARR_API_KEY, ' +
        'RADARR_URL/RADARR_API_KEY, PROWLARR_URL/PROWLARR_API_KEY, ' +
        'SEERR_URL/SEERR_API_KEY (or OVERSEERR_URL/OVERSEERR_API_KEY), TRANSMISSION_URL.',
    );
  });

  it('loads Tautulli next to an arr', () => {
    const config = loadConfig({
      ...base,
      TAUTULLI_URL: 'http://localhost:8181/',
      TAUTULLI_API_KEY: 'tautulli-key',
    });
    expect(config.tautulli).toEqual({ baseUrl: 'http://localhost:8181', apiKey: 'tautulli-key' });
  });

  it('rejects TAUTULLI_URL without its key, and the key without the URL', () => {
    expect(() => loadConfig({ ...base, TAUTULLI_URL: 'http://localhost:8181' })).toThrow(
      'Tautulli: TAUTULLI_URL is set but TAUTULLI_API_KEY is not',
    );
    expect(() => loadConfig({ ...base, TAUTULLI_API_KEY: 'k' })).toThrow(ConfigError);
  });

  it('rejects Tautulli alone, naming the products it needs', () => {
    expect(() =>
      loadConfig({ TAUTULLI_URL: 'http://localhost:8181', TAUTULLI_API_KEY: 'k' }),
    ).toThrow(/Tautulli only feeds reports that also need RADARR_URL\/RADARR_API_KEY/);
  });

  it('rejects Tautulli without Radarr or Sonarr, naming both', () => {
    expect(() =>
      loadConfig({
        PROWLARR_URL: 'http://localhost:9696',
        PROWLARR_API_KEY: 'k',
        TAUTULLI_URL: 'http://localhost:8181',
        TAUTULLI_API_KEY: 'k',
      }),
    ).toThrow(
      'Tautulli: TAUTULLI_URL is set, but Tautulli only feeds reports that also need ' +
        'RADARR_URL/RADARR_API_KEY or SONARR_URL/SONARR_API_KEY',
    );
  });

  it('loads Overseerr configuration', () => {
    const config = loadConfig({
      ...base,
      OVERSEERR_URL: 'http://localhost:5055',
      OVERSEERR_API_KEY: 'overseerr-key',
    });
    expect(config.overseerr).toEqual({
      baseUrl: 'http://localhost:5055',
      apiKey: 'overseerr-key',
    });
  });

  it('loads the Overseerr module from SEERR_URL/SEERR_API_KEY', () => {
    const config = loadConfig({
      SEERR_URL: 'http://localhost:5055/',
      SEERR_API_KEY: 'seerr-key',
    });
    expect(config.overseerr).toEqual({ baseUrl: 'http://localhost:5055', apiKey: 'seerr-key' });
  });

  it('prefers SEERR_* and accepts an identical OVERSEERR_* pair alongside it', () => {
    const config = loadConfig({
      SEERR_URL: 'http://localhost:5055',
      SEERR_API_KEY: 'same-key',
      OVERSEERR_URL: 'http://localhost:5055/',
      OVERSEERR_API_KEY: 'same-key',
    });
    expect(config.overseerr).toEqual({ baseUrl: 'http://localhost:5055', apiKey: 'same-key' });
  });

  it('rejects SEERR_* and OVERSEERR_* pairs that differ, without echoing either', () => {
    const load = () =>
      loadConfig({
        SEERR_URL: 'http://seerr:5055',
        SEERR_API_KEY: 'seerr-secret',
        OVERSEERR_URL: 'http://overseerr:5055',
        OVERSEERR_API_KEY: 'overseerr-secret',
      });
    expect(load).toThrow(ConfigError);
    expect(load).toThrow(/SEERR_URL\/SEERR_API_KEY and OVERSEERR_URL\/OVERSEERR_API_KEY/);
    try {
      load();
    } catch (error) {
      const message = (error as Error).message;
      for (const value of ['seerr-secret', 'overseerr-secret', 'http://seerr', 'http://overseerr'])
        expect(message).not.toContain(value);
    }
  });

  it('rejects differing keys under the same Seerr URL', () => {
    expect(() =>
      loadConfig({
        SEERR_URL: 'http://localhost:5055',
        SEERR_API_KEY: 'a',
        OVERSEERR_URL: 'http://localhost:5055',
        OVERSEERR_API_KEY: 'b',
      }),
    ).toThrow(ConfigError);
  });

  it('ignores empty SEERR_* values and uses the OVERSEERR_* pair', () => {
    const config = loadConfig({
      SEERR_URL: '  ',
      SEERR_API_KEY: '',
      OVERSEERR_URL: 'http://localhost:5055',
      OVERSEERR_API_KEY: 'k',
    });
    expect(config.overseerr).toEqual({ baseUrl: 'http://localhost:5055', apiKey: 'k' });
  });

  it('still validates a stale OVERSEERR_URL set alongside a valid SEERR_* pair', () => {
    expect(() =>
      loadConfig({
        SEERR_URL: 'http://localhost:5055',
        SEERR_API_KEY: 'k',
        OVERSEERR_URL: 'localhost:5055',
        OVERSEERR_API_KEY: 'k',
      }),
    ).toThrow('Overseerr: OVERSEERR_URL must start with http:// or https://');
  });

  it('validates SEERR_* with its own variable names', () => {
    expect(() => loadConfig({ SEERR_URL: 'http://localhost:5055' })).toThrow(
      'Overseerr: SEERR_URL is set but SEERR_API_KEY is not',
    );
    expect(() =>
      loadConfig({ SEERR_URL: 'http://localhost:5055', OVERSEERR_API_KEY: 'k' }),
    ).toThrow(ConfigError);
  });

  it('counts Overseerr toward "at least one product configured"', () => {
    const config = loadConfig({
      OVERSEERR_URL: 'http://localhost:5055',
      OVERSEERR_API_KEY: 'overseerr-key',
    });
    expect(config.overseerr).toBeDefined();
    expect(config.sonarr).toBeUndefined();
  });

  it('throws when the url is not parseable', () => {
    expect(() => loadConfig({ SONARR_URL: 'not a url', SONARR_API_KEY: 'k' })).toThrow(ConfigError);
  });

  it('rejects a url with credentials without echoing them', () => {
    const load = () => loadConfig({ SONARR_URL: 'http://u:p4ss@h:8989', SONARR_API_KEY: 'k' });
    expect(load).toThrow(ConfigError);
    expect(load).toThrow(/must not contain credentials/);
    expect(load).not.toThrow(/p4ss/);
    expect(load).not.toThrow(/u:/);
  });

  it('rejects a url with only a username', () => {
    expect(() => loadConfig({ SONARR_URL: 'http://admin@h:8989', SONARR_API_KEY: 'k' })).toThrow(
      /must not contain credentials/,
    );
  });

  it.each(['localhost:8989', 'http:8989', 'https:host:8989', 'ftp://h'])(
    'rejects a url without http:// or https://: %s',
    (url) => {
      const load = () => loadConfig({ SONARR_URL: url, SONARR_API_KEY: 'k' });
      expect(load).toThrow(ConfigError);
      expect(load).toThrow(/must start with http:\/\/ or https:\/\//);
    },
  );

  it('rejects a url that only mentions http:// after its start', () => {
    // `http:h/...` parses as http://h/..., so only the raw value's start tells it apart.
    const load = () => loadConfig({ SONARR_URL: 'http:h/http://x', SONARR_API_KEY: 'k' });
    expect(load).toThrow(/must start with http:\/\/ or https:\/\//);
  });

  it.each(['HTTPS://h:8989/sonarr', 'http://[::1]:8989'])('accepts %s', (url) => {
    expect(loadConfig({ SONARR_URL: url, SONARR_API_KEY: 'k' }).sonarr).toBeDefined();
  });

  it.each([
    'http://h/sonarr?x=1',
    'http://h/#a',
    'http://h/sonarr?',
    'http://h/#',
    'http://h:8989?x=1',
    'http://h:8989#a',
  ])('rejects a url with a query string or fragment: %s', (url) => {
    expect(() => loadConfig({ SONARR_URL: url, SONARR_API_KEY: 'k' })).toThrow(
      /must not contain a query string or fragment/,
    );
  });

  it('trims every trailing slash from the base url', () => {
    const config = loadConfig({ SONARR_URL: 'http://h:8989//', SONARR_API_KEY: 'k' });
    expect(config.sonarr?.baseUrl).toBe('http://h:8989');
  });

  it('accepts a url with a path and trims its trailing slash', () => {
    const config = loadConfig({ SONARR_URL: 'http://h:8989/sonarr/', SONARR_API_KEY: 'k' });
    expect(config.sonarr?.baseUrl).toBe('http://h:8989/sonarr');
  });

  it('does not echo an unparseable url', () => {
    const load = () => loadConfig({ SONARR_URL: 'http://u:p4ss@h:99999', SONARR_API_KEY: 'k' });
    expect(load).toThrow(/SONARR_URL is not a valid URL/);
    expect(load).not.toThrow(/p4ss/);
  });

  it('defaults to stdio transport on port 3000', () => {
    const config = loadConfig({ ...base });
    expect(config.transport).toBe('stdio');
    expect(config.port).toBe(3000);
  });

  it('rejects an unknown transport', () => {
    expect(() => loadConfig({ ...base, SERVARR_MCP_TRANSPORT: 'carrier-pigeon' })).toThrow(
      ConfigError,
    );
  });

  it('requires a token when the http transport is enabled', () => {
    expect(() => loadConfig({ ...base, SERVARR_MCP_TRANSPORT: 'http' })).toThrow(/token/i);
  });

  it('rejects the removed both transport, naming the allowed values', () => {
    expect(() =>
      loadConfig({ ...base, SERVARR_MCP_TRANSPORT: 'both', SERVARR_MCP_TOKEN: 'x'.repeat(32) }),
    ).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, SERVARR_MCP_TRANSPORT: 'both' })).toThrow(
      'SERVARR_MCP_TRANSPORT must be one of stdio, http (got: both)',
    );
  });

  it('lists only stdio and http for an unknown transport', () => {
    expect(() => loadConfig({ ...base, SERVARR_MCP_TRANSPORT: 'grpc' })).toThrow(
      'SERVARR_MCP_TRANSPORT must be one of stdio, http (got: grpc)',
    );
  });

  it('accepts the http transport when a token is set', () => {
    const config = loadConfig({
      ...base,
      SERVARR_MCP_TRANSPORT: 'http',
      SERVARR_MCP_TOKEN: 'secret',
      SERVARR_MCP_PORT: '8080',
    });
    expect(config.transport).toBe('http');
    expect(config.token).toBe('secret');
    expect(config.port).toBe(8080);
  });

  it('binds the http transport to loopback by default', () => {
    expect(loadConfig({ ...base }).host).toBe('127.0.0.1');
  });

  it('honours SERVARR_MCP_HOST', () => {
    expect(loadConfig({ ...base, SERVARR_MCP_HOST: ' 0.0.0.0 ' }).host).toBe('0.0.0.0');
    expect(loadConfig({ ...base, SERVARR_MCP_HOST: '*' }).host).toBe('*');
  });

  it('treats a blank SERVARR_MCP_HOST as unset, like the other variables', () => {
    expect(loadConfig({ ...base, SERVARR_MCP_HOST: ' ' }).host).toBe('127.0.0.1');
  });

  it('warns about a token shorter than the minimum without echoing it', () => {
    const short = 'x'.repeat(MIN_TOKEN_LENGTH - 1);
    const warning = weakTokenWarning(short);
    expect(warning).toMatch(/at least 32/);
    expect(warning).toContain('31 characters');
    expect(warning).not.toContain(short);
  });

  it('does not warn about a token of the minimum length or when there is none', () => {
    expect(weakTokenWarning('x'.repeat(MIN_TOKEN_LENGTH))).toBeUndefined();
    expect(weakTokenWarning(undefined)).toBeUndefined();
  });

  it('still loads a short token, so an existing deployment keeps starting', () => {
    const config = loadConfig({
      ...base,
      SERVARR_MCP_TRANSPORT: 'http',
      SERVARR_MCP_TOKEN: 'short',
    });
    expect(config.token).toBe('short');
  });

  it('rejects a non-numeric port', () => {
    expect(() => loadConfig({ ...base, SERVARR_MCP_PORT: 'eighty' })).toThrow(ConfigError);
  });

  it('loads all three products together', () => {
    const config = loadConfig({
      ...base,
      RADARR_URL: 'http://localhost:7878',
      RADARR_API_KEY: 'radarr-key',
      PROWLARR_URL: 'http://localhost:9696',
      PROWLARR_API_KEY: 'prowlarr-key',
    });
    expect(config.radarr?.apiKey).toBe('radarr-key');
    expect(config.prowlarr?.baseUrl).toBe('http://localhost:9696');
  });

  it.each(['0x50', '3000.0', '1e3', '80 0', '+80'])(
    'rejects a port that is not a plain integer: %s',
    (port) => {
      expect(() => loadConfig({ ...base, SERVARR_MCP_PORT: port })).toThrow(ConfigError);
    },
  );

  it('accepts a plain integer port', () => {
    expect(loadConfig({ ...base, SERVARR_MCP_PORT: '8080' }).port).toBe(8080);
  });

  it('trims the transport', () => {
    const config = loadConfig({
      ...base,
      SERVARR_MCP_TRANSPORT: ' http ',
      SERVARR_MCP_TOKEN: 'x'.repeat(32),
    });
    expect(config.transport).toBe('http');
  });

  it('trims the port', () => {
    expect(loadConfig({ ...base, SERVARR_MCP_PORT: ' 8080 ' }).port).toBe(8080);
  });

  it.each(['1', '65535'])('accepts the port at its bound: %s', (port) => {
    expect(loadConfig({ ...base, SERVARR_MCP_PORT: port }).port).toBe(Number(port));
  });

  it.each(['0', '65536'])('rejects the port just outside its bounds: %s', (port) => {
    expect(() => loadConfig({ ...base, SERVARR_MCP_PORT: port })).toThrow(
      `SERVARR_MCP_PORT must be an integer between 1 and 65535 (got: ${port})`,
    );
  });

  describe('Transmission', () => {
    it('is configured by its URL alone, with no key', () => {
      expect(
        loadConfig({ TRANSMISSION_URL: 'http://transmission:9091/' }).transmission,
      ).toStrictEqual({
        baseUrl: 'http://transmission:9091',
        apiKey: '',
      });
    });

    it('is enough on its own, without an arr', () => {
      expect(() => loadConfig({ TRANSMISSION_URL: 'http://transmission:9091' })).not.toThrow();
    });

    it('reads Basic credentials when both are set', () => {
      const config = loadConfig({
        TRANSMISSION_URL: 'http://transmission:9091',
        TRANSMISSION_USERNAME: 'u',
        TRANSMISSION_PASSWORD: 'p w',
      });
      expect(config.transmission).toMatchObject({ username: 'u', password: 'p w' });
    });

    it('rejects a username without a password, and the reverse, without echoing either', () => {
      for (const extra of [{ TRANSMISSION_USERNAME: 'u' }, { TRANSMISSION_PASSWORD: 'secret' }]) {
        const run = () => loadConfig({ TRANSMISSION_URL: 'http://transmission:9091', ...extra });
        expect(run).toThrow('set both TRANSMISSION_USERNAME and TRANSMISSION_PASSWORD, or neither');
        expect(run).not.toThrow(/secret/);
      }
    });

    it('rejects credentials without a URL', () => {
      expect(() =>
        loadConfig({ ...base, TRANSMISSION_USERNAME: 'u', TRANSMISSION_PASSWORD: 'p' }),
      ).toThrow(/TRANSMISSION_USERNAME\/TRANSMISSION_PASSWORD is set but TRANSMISSION_URL is not/);
    });

    it('rejects userinfo in the URL and points at the username and password variables', () => {
      expect(() => loadConfig({ TRANSMISSION_URL: 'http://u:secret@transmission:9091' })).toThrow(
        /use TRANSMISSION_USERNAME and TRANSMISSION_PASSWORD/,
      );
    });

    it('trims the password, and treats a blank one as unset', () => {
      const url = { TRANSMISSION_URL: 'http://transmission:9091', TRANSMISSION_USERNAME: 'u' };
      expect(loadConfig({ ...url, TRANSMISSION_PASSWORD: 'pw\n' }).transmission?.password).toBe(
        'pw',
      );
      expect(() => loadConfig({ ...url, TRANSMISSION_PASSWORD: '   ' })).toThrow(/set both/);
    });

    it('rejects a username with a colon', () => {
      expect(() =>
        loadConfig({
          TRANSMISSION_URL: 'http://transmission:9091',
          TRANSMISSION_USERNAME: 'a:b',
          TRANSMISSION_PASSWORD: 'p',
        }),
      ).toThrow(/must not contain a colon/);
    });

    it('only rejects /transmission or /transmission/rpc as the last path segments', () => {
      for (const path of ['/transmission-ui', '/transmission/rpc/extra', '/transmissions'])
        expect(loadConfig({ TRANSMISSION_URL: `http://t:9091${path}` }).transmission?.baseUrl).toBe(
          `http://t:9091${path}`,
        );
      expect(() =>
        loadConfig({ TRANSMISSION_URL: 'http://t:9091/proxy/transmission/rpc/' }),
      ).toThrow(/base URL/);
    });

    it('rejects a URL that already ends in /transmission/rpc, and keeps a reverse-proxy prefix', () => {
      for (const path of ['/transmission/rpc', '/transmission/', '/transmission'])
        expect(() => loadConfig({ TRANSMISSION_URL: `http://t:9091${path}` })).toThrow(/base URL/);
      expect(loadConfig({ TRANSMISSION_URL: 'http://t/proxy' }).transmission?.baseUrl).toBe(
        'http://t/proxy',
      );
    });
  });
});

describe('tool selection and the read-only token', () => {
  it('selects every tool when neither variable is set', () => {
    expect(loadConfig({ ...base }).toolSelection).toEqual({
      readOnly: false,
      groups: [{ product: '*', group: '*' }],
    });
  });

  it('reads SERVARR_MCP_READ_ONLY as true or false', () => {
    expect(loadConfig({ ...base, SERVARR_MCP_READ_ONLY: 'true' }).toolSelection.readOnly).toBe(
      true,
    );
    expect(loadConfig({ ...base, SERVARR_MCP_READ_ONLY: ' false ' }).toolSelection.readOnly).toBe(
      false,
    );
    expect(loadConfig({ ...base, SERVARR_MCP_READ_ONLY: ' ' }).toolSelection.readOnly).toBe(false);
  });

  it('rejects any other SERVARR_MCP_READ_ONLY value', () => {
    for (const value of ['yes', '1', 'TRUE']) {
      expect(() => loadConfig({ ...base, SERVARR_MCP_READ_ONLY: value }), value).toThrow(
        new ConfigError(`SERVARR_MCP_READ_ONLY must be true or false (got: ${value})`),
      );
    }
  });

  it('parses SERVARR_MCP_TOOL_GROUPS, servarr included', () => {
    const config = loadConfig({
      ...base,
      SERVARR_MCP_TOOL_GROUPS: 'sonarr:read,*:add,servarr:read,transmission:destroy',
    });
    expect(config.toolSelection.groups).toEqual([
      { product: 'sonarr', group: 'read' },
      { product: '*', group: 'add' },
      { product: 'servarr', group: 'read' },
      { product: 'transmission', group: 'destroy' },
    ]);
  });

  it('rejects an unknown group with a ConfigError naming it', () => {
    expect(() =>
      loadConfig({ ...base, SERVARR_MCP_TOOL_GROUPS: 'sonarr:read,sonarr:nuke' }),
    ).toThrow(
      new ConfigError(
        'SERVARR_MCP_TOOL_GROUPS: unknown group "nuke" in "sonarr:nuke" (one of read, add, manage, destroy, grab)',
      ),
    );
  });

  it('rejects an unknown product, including Tautulli, which has no tools of its own', () => {
    for (const entry of ['lidarr:read', 'tautulli:read']) {
      expect(() => loadConfig({ ...base, SERVARR_MCP_TOOL_GROUPS: entry }), entry).toThrow(
        /^SERVARR_MCP_TOOL_GROUPS: unknown product ".+" in ".+" \(one of sonarr, radarr, prowlarr, overseerr, transmission, servarr\)$/,
      );
    }
  });

  it('reads an optional SERVARR_MCP_TOKEN_READONLY', () => {
    const config = loadConfig({
      ...base,
      SERVARR_MCP_TRANSPORT: 'http',
      SERVARR_MCP_TOKEN: 'full-token',
      SERVARR_MCP_TOKEN_READONLY: ' read-token ',
    });
    expect(config.readonlyToken).toBe('read-token');
    expect(
      'readonlyToken' in
        loadConfig({ ...base, SERVARR_MCP_TRANSPORT: 'http', SERVARR_MCP_TOKEN: 'full-token' }),
    ).toBe(false);
    expect(
      'readonlyToken' in
        loadConfig({
          ...base,
          SERVARR_MCP_TRANSPORT: 'http',
          SERVARR_MCP_TOKEN: 'full-token',
          SERVARR_MCP_TOKEN_READONLY: ' ',
        }),
    ).toBe(false);
  });

  it('rejects a read-only token equal to the full one, without echoing either', () => {
    let message = '';
    try {
      loadConfig({
        ...base,
        SERVARR_MCP_TRANSPORT: 'http',
        SERVARR_MCP_TOKEN: 'same-token',
        SERVARR_MCP_TOKEN_READONLY: ' same-token ',
      });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      message = (error as Error).message;
    }
    expect(message).toBe('SERVARR_MCP_TOKEN_READONLY must differ from SERVARR_MCP_TOKEN');
  });

  it('still requires the full token over HTTP when only the read-only one is set', () => {
    expect(() =>
      loadConfig({ ...base, SERVARR_MCP_TRANSPORT: 'http', SERVARR_MCP_TOKEN_READONLY: 'r' }),
    ).toThrow(/SERVARR_MCP_TOKEN is required/);
  });

  it('names the read-only token in its weak-token warning', () => {
    expect(weakTokenWarning('short', 'SERVARR_MCP_TOKEN_READONLY')).toMatch(
      /^SERVARR_MCP_TOKEN_READONLY is 5 characters/,
    );
  });
});
