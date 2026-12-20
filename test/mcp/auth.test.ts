import { describe, expect, it, vi } from 'vitest';
import { authorize, bearerAuth, tokenScopeOf } from '../../src/mcp/auth.js';

const only = (full: string) => ({ full });
const isAuthorized = (header: string | undefined, full: string) =>
  authorize(header, only(full)) === 'full';

describe('authorize with one token', () => {
  it('accepts the exact bearer token', () => {
    expect(isAuthorized('Bearer s3cret', 's3cret')).toBe(true);
  });

  it('rejects a wrong token of the same length', () => {
    expect(isAuthorized('Bearer s3cres', 's3cret')).toBe(false);
  });

  it('rejects a token of a different length without throwing', () => {
    expect(isAuthorized('Bearer short', 'a-much-longer-secret')).toBe(false);
  });

  it('rejects a longer token that starts with the right one', () => {
    expect(isAuthorized('Bearer s3cret-and-more', 's3cret')).toBe(false);
  });

  it('rejects a missing header', () => {
    expect(isAuthorized(undefined, 's3cret')).toBe(false);
  });

  it('rejects a header without the Bearer scheme', () => {
    expect(isAuthorized('s3cret', 's3cret')).toBe(false);
    expect(isAuthorized('Basic s3cret', 's3cret')).toBe(false);
  });

  it('accepts a case-insensitive scheme', () => {
    expect(isAuthorized('bearer s3cret', 's3cret')).toBe(true);
  });

  it('trims the header and accepts any run of whitespace after the scheme', () => {
    expect(isAuthorized('  Bearer s3cret  ', 's3cret')).toBe(true);
    expect(isAuthorized('Bearer   s3cret', 's3cret')).toBe(true);
    expect(isAuthorized('Bearer\ts3cret', 's3cret')).toBe(true);
  });

  it('only reads the scheme at the start of the header', () => {
    expect(isAuthorized('Basic Bearer s3cret', 's3cret')).toBe(false);
    expect(isAuthorized('xBearer s3cret', 's3cret')).toBe(false);
  });

  it('rejects a header whose token continues onto a second line', () => {
    expect(isAuthorized('Bearer s3cret\nextra', 's3cret')).toBe(false);
    expect(isAuthorized('Bearer s3cret\nextra', 's3cret\nextra')).toBe(false);
  });
});

describe('bearerAuth', () => {
  function invoke(header: string | undefined) {
    const middleware = bearerAuth({ full: 's3cret', readonly: 'r3ad' });
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({ json });
    const next = vi.fn();
    const locals: Record<string, unknown> = {};
    middleware({ headers: { authorization: header } } as never, { status, locals } as never, next);
    return { status, json, next, locals };
  }

  it('calls next for a valid token', () => {
    const { next, status } = invoke('Bearer s3cret');
    expect(next).toHaveBeenCalledOnce();
    expect(status).not.toHaveBeenCalled();
  });

  it('responds 401 for an invalid token and does not call next', () => {
    const { next, status, json } = invoke('Bearer wrong');
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
    expect(json).toHaveBeenCalled();
  });

  it('never includes the expected token in the response body', () => {
    const { json } = invoke(undefined);
    expect(JSON.stringify(json.mock.calls)).not.toContain('s3cret');
  });
});

describe('authorize with a read-only token', () => {
  const tokens = { full: 'full-token', readonly: 'read-token' };

  it('gives the full token the full scope', () => {
    expect(authorize('Bearer full-token', tokens)).toBe('full');
  });

  it('gives the read-only token the readonly scope', () => {
    expect(authorize('Bearer read-token', tokens)).toBe('readonly');
  });

  it('rejects a token matching neither', () => {
    expect(authorize('Bearer other-token', tokens)).toBeUndefined();
    expect(authorize('Bearer read-token-and-more', tokens)).toBeUndefined();
    expect(authorize('Bearer ', tokens)).toBeUndefined();
    expect(authorize(undefined, tokens)).toBeUndefined();
  });

  it('never accepts the read-only token when none is configured', () => {
    expect(authorize('Bearer read-token', { full: 'full-token' })).toBeUndefined();
  });
});

describe('bearerAuth scopes', () => {
  function invoke(header: string) {
    const locals: Record<string, unknown> = {};
    const next = vi.fn();
    const status = vi.fn().mockReturnValue({ json: vi.fn() });
    bearerAuth({ full: 'full-token', readonly: 'read-token' })(
      { headers: { authorization: header } } as never,
      { status, locals } as never,
      next,
    );
    return { locals, next, status };
  }

  it('records the full scope for the full token', () => {
    const { locals, next } = invoke('Bearer full-token');
    expect(next).toHaveBeenCalledOnce();
    expect(locals.tokenScope).toBe('full');
  });

  it('records the readonly scope for the read-only token', () => {
    const { locals, next } = invoke('Bearer read-token');
    expect(next).toHaveBeenCalledOnce();
    expect(locals.tokenScope).toBe('readonly');
  });

  it('records nothing for a refused token', () => {
    const { locals, status } = invoke('Bearer nope');
    expect(status).toHaveBeenCalledWith(401);
    expect(locals.tokenScope).toBeUndefined();
  });
});

describe('tokenScopeOf', () => {
  it('reads an explicit full scope', () => {
    expect(tokenScopeOf({ locals: { tokenScope: 'full' } } as never)).toBe('full');
  });

  it('fails closed to readonly for a missing or unexpected scope', () => {
    expect(tokenScopeOf({ locals: {} } as never)).toBe('readonly');
    expect(tokenScopeOf({ locals: { tokenScope: 'admin' } } as never)).toBe('readonly');
    expect(tokenScopeOf({ locals: { tokenScope: 'readonly' } } as never)).toBe('readonly');
  });
});
