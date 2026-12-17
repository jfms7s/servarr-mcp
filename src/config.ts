import { parseToolGroups, type ToolSelection } from './mcp/groups.js';

export interface InstanceConfig {
  baseUrl: string;
  /** Empty for a product with no API key (see ProductSettings.auth). */
  apiKey: string;
  /** HTTP Basic credentials of a product with `auth: 'basic'`; both or neither. */
  username?: string;
  password?: string;
}

type TransportMode = 'stdio' | 'http';

/**
 * The products this server knows, in registration order (which is also tool order in
 * tools/list). Adding a product is one entry here plus its factory in src/products.ts.
 * Kept free of product imports: the product modules import InstanceConfig from here.
 */
interface ProductSettings {
  readonly id: string;
  readonly label: string;
  /** Read first: `<envPrefix>_URL` / `<envPrefix>_API_KEY`. */
  readonly envPrefix: string;
  /** An older prefix still accepted when envPrefix is unset; both set and different is an error. */
  readonly legacyEnvPrefix?: string;
  /**
   * Set for a product with no tools of its own: it only feeds cross-product tools, so it needs
   * one of these products configured too, and on its own it does not count as configured.
   */
  readonly companionOf?: readonly string[];
  /**
   * Set for a product that has no API key: `<envPrefix>_URL` alone configures it, and
   * `<envPrefix>_USERNAME` / `<envPrefix>_PASSWORD` add HTTP Basic auth when it has any.
   */
  readonly auth?: 'basic';
}

export const PRODUCT_SETTINGS = [
  { id: 'sonarr', label: 'Sonarr', envPrefix: 'SONARR' },
  { id: 'radarr', label: 'Radarr', envPrefix: 'RADARR' },
  { id: 'prowlarr', label: 'Prowlarr', envPrefix: 'PROWLARR' },
  { id: 'overseerr', label: 'Overseerr', envPrefix: 'SEERR', legacyEnvPrefix: 'OVERSEERR' },
  // Plays from Tautulli feed servarr_media_cleanup_report only; there are no tautulli_* tools.
  { id: 'tautulli', label: 'Tautulli', envPrefix: 'TAUTULLI', companionOf: ['radarr', 'sonarr'] },
  // Transmission's RPC has no API key; in a cluster it is usually open, otherwise Basic auth.
  { id: 'transmission', label: 'Transmission', envPrefix: 'TRANSMISSION', auth: 'basic' },
] as const satisfies readonly ProductSettings[];

export type ProductId = (typeof PRODUCT_SETTINGS)[number]['id'];

/** The product name of the cross-product tools (`servarr_*`) in SERVARR_MCP_TOOL_GROUPS. */
export const CROSS_PRODUCT = 'servarr';

/** One optional instance per product, e.g. config.sonarr. */
type ProductInstances = { [Id in ProductId]?: InstanceConfig };

interface BaseConfig extends ProductInstances {
  port: number;
  host: string;
  /** Which of the configured products' tools are registered (SERVARR_MCP_TOOL_GROUPS, _READ_ONLY). */
  toolSelection: ToolSelection;
  /** A second bearer token that sees only read tools (HTTP only; never equal to token). */
  readonlyToken?: string;
}

/** The HTTP transport cannot be configured without its bearer token. */
export type ServarrConfig =
  | (BaseConfig & { transport: 'stdio'; token?: string })
  | (BaseConfig & { transport: 'http'; token: string });

/** Shorter bearer tokens are allowed, with a startup warning (see weakTokenWarning). */
export const MIN_TOKEN_LENGTH = 32;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const TRANSPORTS: readonly TransportMode[] = ['stdio', 'http'];

/** Names an instance's error messages: `<product>: <prefix>_URL ...`. */
interface InstanceContext {
  product: string;
  prefix: string;
  auth?: 'basic';
}

interface RawInstanceEnv {
  rawUrl?: string;
  apiKey?: string;
  username?: string;
  password?: string;
}

function readRawInstanceEnv(
  env: NodeJS.ProcessEnv,
  prefix: string,
  auth?: 'basic',
): RawInstanceEnv {
  return {
    rawUrl: env[`${prefix}_URL`]?.trim(),
    apiKey: auth ? '' : env[`${prefix}_API_KEY`]?.trim(),
    username: auth ? env[`${prefix}_USERNAME`]?.trim() : undefined,
    password: auth ? env[`${prefix}_PASSWORD`]?.trim() || undefined : undefined,
  };
}

/** The URL of a Basic-auth product, once its URL and username/password settings are consistent. */
function requireBasicUrl(raw: RawInstanceEnv, { product, prefix }: InstanceContext): string {
  const { rawUrl, username, password } = raw;
  if (!rawUrl)
    throw new ConfigError(
      `${product}: ${prefix}_USERNAME/${prefix}_PASSWORD is set but ${prefix}_URL is not`,
    );
  if (!username !== !password)
    throw new ConfigError(
      `${product}: set both ${prefix}_USERNAME and ${prefix}_PASSWORD, or neither`,
    );
  // RFC 7617 splits Basic credentials at the first colon.
  if (username?.includes(':'))
    throw new ConfigError(`${product}: ${prefix}_USERNAME must not contain a colon`);
  return rawUrl;
}

/** The URL of an API-key product, once its URL and key are both set. */
function requireKeyedUrl(raw: RawInstanceEnv, { product, prefix }: InstanceContext): string {
  if (!raw.rawUrl)
    throw new ConfigError(`${product}: ${prefix}_API_KEY is set but ${prefix}_URL is not`);
  if (!raw.apiKey)
    throw new ConfigError(`${product}: ${prefix}_URL is set but ${prefix}_API_KEY is not`);
  return raw.rawUrl;
}

function parseUrl(rawUrl: string, { product, prefix }: InstanceContext): URL {
  // Neither message echoes the value: it may carry credentials.
  try {
    return new URL(rawUrl);
  } catch {
    throw new ConfigError(`${product}: ${prefix}_URL is not a valid URL`);
  }
}

function assertNoUrlCredentials(url: URL, { product, prefix, auth }: InstanceContext): void {
  // fetch refuses a URL with userinfo on every request, so such a URL can never work.
  if (!url.username && !url.password) return;
  throw new ConfigError(
    `${product}: ${prefix}_URL must not contain credentials (user:password@); use ` +
      (auth ? `${prefix}_USERNAME and ${prefix}_PASSWORD` : 'the API key only'),
  );
}

function assertHttpScheme(url: URL, rawUrl: string, { product, prefix }: InstanceContext): void {
  // `localhost:8989` parses with the scheme "localhost:" and only fails on the first call.
  // `http:8989` parses too (as http://8989/), so the raw value must spell out the slashes.
  const httpProtocol = url.protocol === 'http:' || url.protocol === 'https:';
  if (httpProtocol && /^https?:\/\//i.test(rawUrl)) return;
  throw new ConfigError(`${product}: ${prefix}_URL must start with http:// or https://`);
}

function assertNoQueryOrFragment(
  url: URL,
  rawUrl: string,
  { product, prefix }: InstanceContext,
): void {
  // The client appends /api/... to the base URL, which a query or fragment would swallow.
  // The raw value is checked too: a bare trailing ? or # parses to an empty search or hash.
  if (!url.search && !url.hash && !/[?#]/.test(rawUrl)) return;
  throw new ConfigError(`${product}: ${prefix}_URL must not contain a query string or fragment`);
}

function assertNotTransmissionRpcPath(url: URL, { product, prefix }: InstanceContext): void {
  // The Transmission client appends /transmission/rpc itself.
  if (!/\/transmission(\/rpc)?\/?$/i.test(url.pathname)) return;
  throw new ConfigError(
    `${product}: ${prefix}_URL is the daemon's base URL (for example http://host:9091); the server adds /transmission/rpc`,
  );
}

/** Validates the URL in the order credentials, scheme, query/fragment, Transmission path. */
function assertUsableUrl(rawUrl: string, context: InstanceContext): void {
  const url = parseUrl(rawUrl, context);
  assertNoUrlCredentials(url, context);
  assertHttpScheme(url, rawUrl, context);
  assertNoQueryOrFragment(url, rawUrl, context);
  if (context.auth) assertNotTransmissionRpcPath(url, context);
}

function readInstance(
  env: NodeJS.ProcessEnv,
  product: string,
  prefix: string,
  auth?: 'basic',
): InstanceConfig | undefined {
  const raw = readRawInstanceEnv(env, prefix, auth);
  if (!raw.rawUrl && !raw.apiKey && !raw.username && !raw.password) return undefined;

  const context: InstanceContext = { product, prefix, auth };
  const rawUrl = auth ? requireBasicUrl(raw, context) : requireKeyedUrl(raw, context);
  assertUsableUrl(rawUrl, context);

  const baseUrl = rawUrl.replace(/\/+$/, '');
  const { apiKey = '', username, password } = raw;
  return username && password ? { baseUrl, apiKey, username, password } : { baseUrl, apiKey };
}

/** The product's instance from envPrefix, else legacyEnvPrefix; both set must agree. */
function readProductInstance(
  env: NodeJS.ProcessEnv,
  { label, envPrefix, legacyEnvPrefix, auth }: ProductSettings,
): InstanceConfig | undefined {
  const current = readInstance(env, label, envPrefix, auth);
  if (!legacyEnvPrefix) return current;
  const legacy = readInstance(env, label, legacyEnvPrefix);
  if (
    current &&
    legacy &&
    (current.baseUrl !== legacy.baseUrl || current.apiKey !== legacy.apiKey)
  ) {
    // Neither value is echoed: the URL may carry a hostname worth keeping out of logs, the key is secret.
    throw new ConfigError(
      `${label}: ${envPrefix}_URL/${envPrefix}_API_KEY and ` +
        `${legacyEnvPrefix}_URL/${legacyEnvPrefix}_API_KEY are both set and differ; ` +
        `keep one pair (${envPrefix}_* is preferred)`,
    );
  }
  return current ?? legacy;
}

function readTransport(env: NodeJS.ProcessEnv): TransportMode {
  const raw = env.SERVARR_MCP_TRANSPORT?.trim();
  if (!raw) return 'stdio';
  if (!TRANSPORTS.includes(raw as TransportMode)) {
    throw new ConfigError(
      `SERVARR_MCP_TRANSPORT must be one of ${TRANSPORTS.join(', ')} (got: ${raw})`,
    );
  }
  return raw as TransportMode;
}

function readPort(env: NodeJS.ProcessEnv): number {
  const raw = env.SERVARR_MCP_PORT?.trim();
  if (!raw) return 3000;
  // Digits only: Number() would also accept 0x50, 3000.0 and 1e3.
  const port = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(`SERVARR_MCP_PORT must be an integer between 1 and 65535 (got: ${raw})`);
  }
  return port;
}

function readHost(env: NodeJS.ProcessEnv): string {
  // `*` means every interface, IPv4 and IPv6 (see startHttp).
  return env.SERVARR_MCP_HOST?.trim() || '127.0.0.1';
}

/**
 * A warning for a bearer token shorter than MIN_TOKEN_LENGTH, or undefined.
 * The message never echoes the token.
 */
export function weakTokenWarning(
  token: string | undefined,
  variable = 'SERVARR_MCP_TOKEN',
): string | undefined {
  if (token === undefined || token.length >= MIN_TOKEN_LENGTH) return undefined;
  return (
    `${variable} is ${token.length} characters; use at least ${MIN_TOKEN_LENGTH} ` +
    '(for example `openssl rand -hex 32`)'
  );
}

const SETTINGS: readonly ProductSettings[] = PRODUCT_SETTINGS;

/** The products SERVARR_MCP_TOOL_GROUPS can name: those with tools of their own, and servarr. */
const TOOL_GROUP_PRODUCTS: readonly string[] = [
  ...SETTINGS.filter((product) => !product.companionOf).map((product) => product.id),
  CROSS_PRODUCT,
];

function readReadOnly(env: NodeJS.ProcessEnv): boolean {
  const raw = env.SERVARR_MCP_READ_ONLY?.trim();
  if (!raw || raw === 'false') return false;
  if (raw === 'true') return true;
  throw new ConfigError(`SERVARR_MCP_READ_ONLY must be true or false (got: ${raw})`);
}

function readToolGroups(env: NodeJS.ProcessEnv): ToolSelection['groups'] {
  try {
    return parseToolGroups(env.SERVARR_MCP_TOOL_GROUPS, TOOL_GROUP_PRODUCTS);
  } catch (error) {
    throw new ConfigError(`SERVARR_MCP_TOOL_GROUPS: ${(error as Error).message}`);
  }
}

function readReadonlyToken(env: NodeJS.ProcessEnv, token: string | undefined): string | undefined {
  const readonlyToken = env.SERVARR_MCP_TOKEN_READONLY?.trim() || undefined;
  // Neither token is echoed.
  if (readonlyToken !== undefined && readonlyToken === token)
    throw new ConfigError('SERVARR_MCP_TOKEN_READONLY must differ from SERVARR_MCP_TOKEN');
  return readonlyToken;
}

function readInstances(env: NodeJS.ProcessEnv): ProductInstances {
  const instances: ProductInstances = {};
  for (const product of PRODUCT_SETTINGS) {
    const instance = readProductInstance(env, product);
    if (instance) instances[product.id] = instance;
  }
  return instances;
}

function isConfigured(instances: ProductInstances, id: string): boolean {
  return Boolean(instances[id as ProductId]);
}

/** A companion product (Tautulli) needs one of the products it feeds configured too. */
function assertCompanionsHavePartner(instances: ProductInstances): void {
  for (const product of SETTINGS) {
    const needs = product.companionOf;
    if (!needs || !isConfigured(instances, product.id)) continue;
    if (needs.some((id) => isConfigured(instances, id))) continue;
    const pairs = SETTINGS.filter((other) => needs.includes(other.id))
      .sort((a, b) => needs.indexOf(a.id) - needs.indexOf(b.id))
      .map((other) => `${other.envPrefix}_URL/${other.envPrefix}_API_KEY`);
    throw new ConfigError(
      `${product.label}: ${product.envPrefix}_URL is set, but ${product.label} only feeds ` +
        `reports that also need ${pairs.join(' or ')}`,
    );
  }
}

function envPair(product: ProductSettings): string {
  const pair = product.auth
    ? `${product.envPrefix}_URL`
    : `${product.envPrefix}_URL/${product.envPrefix}_API_KEY`;
  const legacy = product.legacyEnvPrefix;
  return legacy ? `${pair} (or ${legacy}_URL/${legacy}_API_KEY)` : pair;
}

function assertStandaloneProductConfigured(instances: ProductInstances): void {
  const standalone = SETTINGS.filter((product) => !product.companionOf);
  if (standalone.some((product) => isConfigured(instances, product.id))) return;
  throw new ConfigError(
    `No products configured. Set at least one of ${standalone.map(envPair).join(', ')}.`,
  );
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServarrConfig {
  const instances = readInstances(env);
  assertCompanionsHavePartner(instances);
  assertStandaloneProductConfigured(instances);

  const transport = readTransport(env);
  const token = env.SERVARR_MCP_TOKEN?.trim() || undefined;
  const readonlyToken = readReadonlyToken(env, token);

  const base: BaseConfig = {
    ...instances,
    port: readPort(env),
    host: readHost(env),
    toolSelection: { readOnly: readReadOnly(env), groups: readToolGroups(env) },
    ...(readonlyToken !== undefined && { readonlyToken }),
  };

  if (transport === 'stdio') return { ...base, transport, token };
  if (!token) {
    throw new ConfigError(
      `SERVARR_MCP_TOKEN is required when SERVARR_MCP_TRANSPORT is "${transport}"`,
    );
  }
  return { ...base, transport, token };
}
