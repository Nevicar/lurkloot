import type { WatchlistLiveRow, WatchlistLiveState } from "@lurkloot/shared/models";
import type { DiscoverySnapshot } from "./discoverySnapshot";

// The Watchlist rows' live status, as the discovery refresh observed them. The
// refresh already checks every row (its idle candidates), so publishing the
// result costs no request. A row the refresh did not observe is left out: its
// status is unknown, which the popup must not show as offline.
export function watchlistLiveFromSnapshot(
  snapshot: Pick<DiscoverySnapshot, "observedAt" | "idleCandidates"> | undefined,
): WatchlistLiveState | undefined {
  if (!snapshot) return undefined;
  const rows: Record<string, WatchlistLiveRow> = {};
  for (const { candidate, live } of snapshot.idleCandidates) {
    const login = candidate.username.trim().toLowerCase();
    if (!login) continue;
    if (!live) {
      rows[login] = { live: false };
      continue;
    }
    const displayName = candidate.displayName?.trim();
    rows[login] = {
      live: true,
      ...(candidate.viewerCount != null ? { viewerCount: candidate.viewerCount } : {}),
      ...(candidate.categoryName ? { categoryName: candidate.categoryName } : {}),
      // A display name that differs only in capitalization still reads better.
      ...(displayName && displayName !== login ? { displayName } : {}),
    };
  }
  return { observedAt: new Date(snapshot.observedAt).toISOString(), rows };
}
