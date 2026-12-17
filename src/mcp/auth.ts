import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** What a request's bearer token may see: every registered tool, or only the read tools. */
export type TokenScope = 'full' | 'readonly';

interface BearerTokens {
  /** SERVARR_MCP_TOKEN. */
  full: string;
  /** SERVARR_MCP_TOKEN_READONLY, when set. */
  readonly?: string;
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function bearerToken(authHeader: string | undefined): string | undefined {
  if (!authHeader) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match?.[1] || undefined;
}

/** The scope of the request's bearer token, or undefined when it matches neither token. */
export function authorize(
  authHeader: string | undefined,
  tokens: BearerTokens,
): TokenScope | undefined {
  const provided = bearerToken(authHeader);
  if (provided === undefined) return undefined;

  // Compare fixed-length digests so the comparison takes the same time whatever the
  // provided token's length: a length check first would tell an attacker the real length.
  // Both comparisons always run, so the time doesn't say which token was tried either.
  const providedDigest = digest(provided);
  const full = timingSafeEqual(providedDigest, digest(tokens.full));
  const readonly =
    tokens.readonly !== undefined && timingSafeEqual(providedDigest, digest(tokens.readonly));
  if (full) return 'full';
  return readonly ? 'readonly' : undefined;
}

/** Answers 401 to a request with neither token; otherwise records the scope in `response.locals.tokenScope`. */
export function bearerAuth(tokens: BearerTokens): RequestHandler {
  return (request: Request, response: Response, next: NextFunction): void => {
    const scope = authorize(request.headers.authorization, tokens);
    if (scope) {
      response.locals.tokenScope = scope;
      next();
      return;
    }
    response.status(401).json({ error: 'unauthorized' });
  };
}

/** The scope bearerAuth recorded; anything but an explicit `full` is read-only, so a gap fails closed. */
export function tokenScopeOf(response: Response): TokenScope {
  return response.locals.tokenScope === 'full' ? 'full' : 'readonly';
}
