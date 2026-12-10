import { currentRequestSignal } from './cancellation.js';
import { ArrApiError, CANCELLED_DETAIL, hasUserinfo, timeoutDetail } from './errors.js';

export type QueryValue = string | number | boolean | undefined | null | Array<string | number>;
export type QueryParams = Record<string, QueryValue>;

/** How long a request may take, response body included, before it fails. */
export const DEFAULT_TIMEOUT_MS = 30_000;
/** Release and indexer searches fan out to every indexer, so they get longer. */
export const SEARCH_TIMEOUT_MS = 90_000;
/** Bulk editor PUTs answer with every edited record, which takes a while for a large batch. */
export const EDITOR_TIMEOUT_MS = 120_000;

export interface RequestOptions {
  /** Overrides the client's timeout for this call. */
  timeoutMs?: number;
}

export interface ArrHttpClient {
  get<T>(path: string, query?: QueryParams, options?: RequestOptions): Promise<T>;
  post<T>(path: string, body?: unknown, query?: QueryParams, options?: RequestOptions): Promise<T>;
  put<T>(path: string, body?: unknown, query?: QueryParams, options?: RequestOptions): Promise<T>;
  del<T>(path: string, query?: QueryParams, options?: RequestOptions): Promise<T>;
}

export interface ArrClientOptions {
  product: string;
  baseUrl: string;
  apiKey: string;
  apiBase: string;
  /** Default per-request timeout; DEFAULT_TIMEOUT_MS when omitted. */
  timeoutMs?: number;
}

const MAX_DETAIL = 200;

function truncate(text: string): string {
  const clean = text.trim();
  return clean.length > MAX_DETAIL ? `${clean.slice(0, MAX_DETAIL)}...` : clean;
}

function buildQuery(query: QueryParams | undefined): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, String(item));
    } else {
      params.append(key, String(value));
    }
  }
  const serialised = params.toString();
  return serialised ? `?${serialised}` : '';
}

interface ArrValidationFailure {
  propertyName?: string;
  errorMessage?: string;
}

function validationFailureDetail(parsed: unknown): string | undefined {
  if (!Array.isArray(parsed)) return undefined;
  const messages = (parsed as ArrValidationFailure[])
    .map((item) => [item.propertyName, item.errorMessage].filter(Boolean).join(' '))
    .filter((text) => text.length > 0);
  return messages.length > 0 ? truncate(messages.join('; ')) : undefined;
}

function objectMessageDetail(parsed: unknown): string | undefined {
  if (!parsed || typeof parsed !== 'object') return undefined;
  const record = parsed as Record<string, unknown>;
  const message = record.message ?? record.error ?? record.title;
  return typeof message === 'string' && message.length > 0 ? truncate(message) : undefined;
}

/**
 * The message in a JSON error body, or undefined. Anything that throws (not JSON, or an array
 * holding null) falls through to the raw body, as the whole read is one try.
 */
function jsonDetail(raw: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return validationFailureDetail(parsed) ?? objectMessageDetail(parsed);
  } catch {
    return undefined;
  }
}

function extractDetail(status: number, product: string, raw: string): string {
  if (status === 401 || status === 403) return `${product} rejected the API key`;
  if (!raw.trim()) return status >= 500 ? 'server error with no response body' : 'no response body';

  return jsonDetail(raw) ?? truncate(raw);
}

function isTimeout(error: unknown): boolean {
  const named = (value: unknown) => value instanceof Error && value.name === 'TimeoutError';
  return named(error) || (error instanceof Error && named(error.cause));
}

/** fetch wraps the OS-level error (ECONNREFUSED and the like) as the cause of a vaguer one. */
function causeDetail(cause: unknown): string {
  const inner = cause instanceof Error && cause.cause instanceof Error ? cause.cause : cause;
  return inner instanceof Error ? inner.message : String(inner);
}

interface RequestTarget {
  product: string;
  baseUrl: string;
  method: string;
  /** The API base plus the request path, without the query. */
  apiPath: string;
}

function targetError(target: RequestTarget, detail: string): ArrApiError {
  const { product, baseUrl, method, apiPath } = target;
  return new ArrApiError({ product, baseUrl, method, path: apiPath, detail });
}

/** The server answered, so these errors carry no base URL. */
function answeredError(
  { product, method, apiPath }: RequestTarget,
  detail: string,
  status?: number,
): ArrApiError {
  return new ArrApiError({ product, method, path: apiPath, status, detail });
}

/**
 * One signal bounds the whole exchange: the request and the body reads. It also fires when the
 * MCP client cancels the tool call that made the request.
 */
interface ExchangeAbort {
  signal: AbortSignal;
  /** The error for a timeout or a client cancellation behind `cause`, else undefined. */
  abortError(cause: unknown): ArrApiError | undefined;
}

function startExchangeAbort(timeoutMs: number, target: RequestTarget): ExchangeAbort {
  const timeout = AbortSignal.timeout(timeoutMs);
  const cancelled = currentRequestSignal();
  const signal = cancelled ? AbortSignal.any([timeout, cancelled]) : timeout;
  const abortDetail = (cause: unknown): string | undefined => {
    if (cancelled?.aborted === true && !timeout.aborted) return CANCELLED_DETAIL;
    return isTimeout(cause) ? timeoutDetail(timeoutMs) : undefined;
  };
  return {
    signal,
    abortError(cause) {
      const detail = abortDetail(cause);
      return detail === undefined ? undefined : targetError(target, detail);
    },
  };
}

async function sendRequest(
  url: string,
  init: RequestInit,
  abort: ExchangeAbort,
  target: RequestTarget,
): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (cause) {
    throw abort.abortError(cause) ?? targetError(target, causeDetail(cause));
  }
}

async function readBodyText(
  response: Response,
  abort: ExchangeAbort,
  target: RequestTarget,
): Promise<string> {
  try {
    return await response.text();
  } catch (cause) {
    // The connection dropped mid-body. No status, so callers read it as a failed connection;
    // no base URL either, as the server did answer.
    throw (
      abort.abortError(cause) ??
      answeredError(target, `response body could not be read: ${causeDetail(cause)}`)
    );
  }
}

function parseResponseJson<T>(text: string, status: number, target: RequestTarget): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw answeredError(target, `response was not valid JSON: ${truncate(text)}`, status);
  }
}

async function readResponse<T>(
  response: Response,
  abort: ExchangeAbort,
  target: RequestTarget,
): Promise<T> {
  if (!response.ok) {
    const raw = await response.text().catch(() => '');
    throw answeredError(
      target,
      extractDetail(response.status, target.product, raw),
      response.status,
    );
  }
  if (response.status === 204) return undefined as T;

  const text = await readBodyText(response, abort, target);
  if (!text.trim()) return undefined as T;
  return parseResponseJson<T>(text, response.status, target);
}

/**
 * An HTTP client for a Servarr-style API. It assumes `X-Api-Key` header auth and Servarr-style
 * error bodies (a validation-failure array, or an object with message/error/title). Overseerr
 * fits both by coincidence. A product with other auth or error shapes should make auth and
 * error extraction options here (and rename this to a neutral name), not be special-cased.
 */
export function createArrClient(options: ArrClientOptions): ArrHttpClient {
  const { product, baseUrl, apiKey, apiBase } = options;
  const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // fetch refuses such a URL and quotes it whole in its error, and no pattern over
  // that text can be trusted with every password. loadConfig rejects it already;
  // this keeps a client built any other way from ever handing it to fetch.
  const credentialedBaseUrl = hasUserinfo(baseUrl);

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    query?: QueryParams,
    requestOptions?: RequestOptions,
  ): Promise<T> {
    const apiPath = `${apiBase}${path}`;
    const url = `${baseUrl}${apiPath}${buildQuery(query)}`;
    const target: RequestTarget = { product, baseUrl, method, apiPath };
    const abort = startExchangeAbort(requestOptions?.timeoutMs ?? defaultTimeoutMs, target);

    // Servarr-style auth; see the note on createArrClient before adding a product that differs.
    const headers: Record<string, string> = { 'X-Api-Key': apiKey, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    if (credentialedBaseUrl) {
      throw targetError(
        target,
        'the base URL contains credentials (user:password@); use the API key only',
      );
    }

    const init = {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: abort.signal,
    };
    const response = await sendRequest(url, init, abort, target);
    return readResponse<T>(response, abort, target);
  }

  return {
    get: (path, query, opts) => request('GET', path, undefined, query, opts),
    post: (path, body, query, opts) => request('POST', path, body, query, opts),
    put: (path, body, query, opts) => request('PUT', path, body, query, opts),
    del: (path, query, opts) => request('DELETE', path, undefined, query, opts),
  };
}
