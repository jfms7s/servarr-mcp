import { ArrApiError, isCancelled, isTimedOut } from '../../http/errors.js';
import type { TvDetails } from '../../overseerr/types.js';
import type { Read } from './types.js';

export const day = (iso: string | undefined) => (iso ? iso.slice(0, 10) : 'unknown date');
export const yearOf = (date: string | undefined) => {
  const year = Number(date?.slice(0, 4));
  return Number.isFinite(year) && year > 0 ? year : undefined;
};
export const isNotFound = (error: unknown) => error instanceof ArrApiError && error.status === 404;
export const withYear = (title: string, year: number | undefined) =>
  year ? `${title} (${year})` : title;
export const tvdbIdOf = (tv: TvDetails) =>
  tv.mediaInfo?.tvdbId ?? tv.externalIds?.tvdbId ?? undefined;

/**
 * Returns an error a stage can report as its product not answering. Anything else is
 * rethrown: an error that is not an ArrApiError is a bug, and a cancelled call must stop the
 * trace rather than carry on issuing requests.
 */
function reportable(error: unknown): ArrApiError {
  if (error instanceof ArrApiError && !isCancelled(error)) return error;
  throw error;
}

/**
 * A stage detail for a product call that failed. Names the status or the failure kind only:
 * the error message can carry a path or base URL, which the trace does not repeat.
 */
function unreachable(product: string, error: ArrApiError): string {
  return `${product} unreachable: ${failureKind(error)}`;
}

function failureKind(error: ArrApiError): string {
  if (error.status !== undefined) return `HTTP ${error.status}`;
  return isTimedOut(error) ? 'timeout' : 'connection failed';
}

/**
 * Runs one stage's read; a product that did not answer becomes an error string for an
 * `ok: null` stage instead of failing the trace. Keep pure code out of `read`.
 */
export async function attempt<T>(
  product: string,
  read: () => Promise<T>,
  notFound?: string,
): Promise<Read<T>> {
  try {
    return { value: await read() };
  } catch (error) {
    const failure = reportable(error);
    return {
      error:
        notFound !== undefined && failure.status === 404 ? notFound : unreachable(product, failure),
    };
  }
}
