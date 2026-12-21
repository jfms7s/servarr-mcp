import type { ServarrConfig } from '../../src/config.js';
import { ALL_TOOLS } from '../../src/mcp/groups.js';

/** Dummy instance settings: never a real host. */
export const instance = { baseUrl: 'http://localhost', apiKey: 'k' };

/** No product configured, every tool group on. */
export const baseConfig: ServarrConfig = {
  transport: 'stdio',
  port: 3000,
  host: '127.0.0.1',
  toolSelection: ALL_TOOLS,
};

/** Every product configured, every tool group on. */
export const everythingConfig: ServarrConfig = {
  ...baseConfig,
  sonarr: instance,
  radarr: instance,
  prowlarr: instance,
  overseerr: instance,
  tautulli: instance,
  transmission: { baseUrl: 'http://localhost', apiKey: '' },
};

/** A concrete tool name in prose (a glob such as `overseerr_*` does not match). */
export const TOOL_NAME =
  /\b(?:sonarr|radarr|prowlarr|overseerr|tautulli|transmission|servarr)_[a-z_]+/g;
