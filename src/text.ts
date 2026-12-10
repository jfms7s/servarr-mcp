const MAX_OVERVIEW = 300;

/** A plot summary or biography cut to MAX_OVERVIEW characters, with "..." marking the cut. */
export function truncateOverview(overview: string | undefined): string | undefined {
  if (!overview) return undefined;
  return overview.length > MAX_OVERVIEW ? `${overview.slice(0, MAX_OVERVIEW)}...` : overview;
}
