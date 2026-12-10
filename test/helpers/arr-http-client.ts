import { createArrClient } from '../../src/http/client.js';

/** A generic arr HTTP client posing as Sonarr, aimed at `baseUrl` (the msw host by default). */
export function sonarrHttpClient(baseUrl = 'http://sonarr.test:8989') {
  return createArrClient({ product: 'Sonarr', baseUrl, apiKey: 'test-key', apiBase: '/api/v3' });
}
