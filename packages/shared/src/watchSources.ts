import type { Platform, TwitchExtensionProviderId, WatchSourceId } from "./models";

// Twitch Extension providers whose extension Twitch no longer serves. Fortnite's
// extension and its backend were taken down (checked 2026-12-08: Twitch lists
// the extension as gone and its backend host no longer resolves). A retired
// provider keeps its code, settings, permissions and place in the watch order,
// so it comes back by deleting its entry here. Until then no host discovers,
// starts or shows it, and its saved "enabled" is left as the user set it.
export const RETIRED_TWITCH_EXTENSION_PROVIDERS: ReadonlySet<TwitchExtensionProviderId> = new Set([
  "fortnite",
]);

/** Whether a Twitch Extension provider, or the watch source of one, is retired. */
export function isTwitchExtensionProviderRetired(id: string): boolean {
  return RETIRED_TWITCH_EXTENSION_PROVIDERS.has(id as TwitchExtensionProviderId);
}

// This registry describes supported sources, independently of provider enablement,
// permissions or host capabilities. Missing sources append in this default order.
export const DEFAULT_WATCH_SOURCE_PRIORITY: Record<Platform, readonly WatchSourceId[]> = {
  twitch: ["drops", "nopixel", "fortnite", "alienware", "watchlist"],
  kick: ["drops", "watchlist"],
};

// The watchlist source's id before schema 10. Migration rewrites stored orders;
// reading it here too keeps an unmigrated order's place for the watchlist.
const LEGACY_WATCHLIST_SOURCE_ID = "idle_watchlist";

export function normalizeWatchSourcePriority(platform: Platform, value: unknown): WatchSourceId[] {
  const supported = DEFAULT_WATCH_SOURCE_PRIORITY[platform];
  const result: WatchSourceId[] = [];
  if (Array.isArray(value)) {
    for (const entry of value) {
      const source = entry === LEGACY_WATCHLIST_SOURCE_ID ? "watchlist" : entry;
      if (supported.includes(source) && !result.includes(source)) result.push(source);
    }
  }
  for (const source of supported) {
    if (!result.includes(source)) result.push(source);
  }
  return result;
}

// A present priority wins even when malformed: it normalizes to the defaults,
// rather than reviving an obsolete preference the user already replaced.
export function normalizePlatformWatchSourcePriority(
  platform: Platform,
  settings: unknown,
  legacyFallbackOnly: unknown,
): WatchSourceId[] {
  const block =
    settings !== null && typeof settings === "object"
      ? (settings as Record<string, unknown>)
      : undefined;
  const priority =
    block && Object.hasOwn(block, "watchSourcePriority")
      ? block.watchSourcePriority
      : legacyFallbackOnly === false
        ? ["watchlist"]
        : undefined;
  return normalizeWatchSourcePriority(platform, priority);
}

// The watch order after the sources a list shows were put in `next`, such as
// the sidebar's after a drag. Each source it does not show, such as an
// extension that is switched off or retired, keeps its slot, so reordering
// what the user can see never moves what they cannot. `next` fills the shown
// slots in order. A source in it that is not shown, or not in the order, is
// ignored, and a shown one it leaves out follows in its old order, so the
// result always holds each source once.
export function reorderShownWatchSources(
  order: readonly WatchSourceId[],
  shown: ReadonlySet<WatchSourceId>,
  next: readonly WatchSourceId[],
): WatchSourceId[] {
  const placed = [...new Set(next)].filter((source) => shown.has(source) && order.includes(source));
  const fill = [
    ...placed,
    ...order.filter((source) => shown.has(source) && !placed.includes(source)),
  ];
  // `fill` holds each shown source of `order` once, so it has one source for
  // each shown slot and the fallback is never used.
  let slot = 0;
  return order.map((source) => (shown.has(source) ? (fill[slot++] ?? source) : source));
}
