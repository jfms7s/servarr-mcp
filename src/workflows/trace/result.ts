import type {
  ArrRecord,
  TraceCandidate,
  TraceInput,
  TraceMediaType,
  TraceResult,
  TraceStage,
} from './types.js';
import { MAX_CANDIDATES } from './input.js';

export function result(
  input: TraceInput,
  mediaType: TraceMediaType | null,
  title: string | undefined,
  stages: TraceStage[],
  candidates?: TraceCandidate[],
): TraceResult {
  return {
    input,
    mediaType,
    ...(title !== undefined && { title }),
    stages,
    firstBrokenLink: stages.find((s) => s.ok === false)?.stage ?? null,
    ...(candidates && { candidates }),
  };
}

/** The result for an input that matched nothing, or several titles. */
export function unresolvedResult(
  input: TraceInput,
  resolved: { fail: string } | { candidates: TraceCandidate[]; total: number },
): TraceResult {
  if ('fail' in resolved)
    return result(input, input.mediaType ?? null, undefined, [
      { stage: 'input', ok: false, detail: resolved.fail },
    ]);
  const listed = resolved.total > MAX_CANDIDATES ? ` (first ${MAX_CANDIDATES} listed)` : '';
  return result(
    input,
    input.mediaType ?? null,
    undefined,
    [
      {
        stage: 'input',
        ok: null,
        detail:
          `"${input.title}" matched ${resolved.total} titles${listed}` +
          ': call again with the tmdbId or tvdbId of one candidate',
      },
    ],
    resolved.candidates,
  );
}

/** The record stage when the arr has no record, or the target cannot be looked up. */
export function missingRecordStage(
  missing: undefined | string,
  arrLabel: string,
  requestStatus: number | undefined,
): TraceStage {
  const approvedNote = requestStatus === 2 ? ': the request was approved but never sent' : '';
  return {
    stage: 'record',
    ok: false,
    detail: missing ?? `not in ${arrLabel}${approvedNote}`,
  };
}

export function recordStage(record: ArrRecord): TraceStage {
  return {
    stage: 'record',
    ok: record.monitored,
    detail: record.monitored ? record.detail : `unmonitored: ${record.detail}`,
  };
}
