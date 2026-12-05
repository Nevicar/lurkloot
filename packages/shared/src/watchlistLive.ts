import type { Platform, SchedulerState, WatchlistLiveRow } from "./models";

// A Watchlist row's status counts while the refresh that observed it is at most
// two ticks old, plus slack for a slow refresh. Older than that, the platform
// has stopped refreshing (disabled, paused, signed out) and the row is unknown.
const WATCHLIST_LIVE_SLACK_MS = 2 * 60_000;
const WATCHLIST_LIVE_MIN_AGE_MS = 5 * 60_000;

export function watchlistLiveMaxAgeMs(pollIntervalMinutes: number): number {
  return Math.max(
    WATCHLIST_LIVE_MIN_AGE_MS,
    2 * pollIntervalMinutes * 60_000 + WATCHLIST_LIVE_SLACK_MS,
  );
}

// The last observed status of one Watchlist row, or undefined while it is
// unknown: never observed, or observed too long ago to trust.
export function freshWatchlistLiveRow(
  state: Pick<SchedulerState, "watchlistLive">,
  platform: Platform,
  username: string,
  pollIntervalMinutes: number,
  now = Date.now(),
): WatchlistLiveRow | undefined {
  const entry = state.watchlistLive?.[platform];
  if (!entry || typeof entry.observedAt !== "string" || !entry.rows) return undefined;
  const observedAt = Date.parse(entry.observedAt);
  if (!Number.isFinite(observedAt)) return undefined;
  const age = now - observedAt;
  if (age < 0 || age > watchlistLiveMaxAgeMs(pollIntervalMinutes)) return undefined;
  const row = entry.rows[username.trim().toLowerCase()];
  return row && typeof row.live === "boolean" ? row : undefined;
}
