import { describe, expect, it, vi } from "vitest";
import type {
  ChannelCandidate,
  DropCampaign,
  SchedulerState,
  WatchSession,
} from "@lurkloot/shared/models";
import { DEFAULT_SETTINGS } from "@lurkloot/shared/settings";
import { freshWatchlistLiveRow, watchlistLiveMaxAgeMs } from "@lurkloot/shared/watchlistLive";
import { DEFAULT_STATE, mergeSchedulerState } from "@lurkloot/core/defaults";
import { mergePlatformState } from "@lurkloot/core/background/platformState";
import { watchlistLiveFromSnapshot } from "@lurkloot/core/watchlistLive";
import { streamerItemFromFallback } from "../../popup-ui/src/viewModels";
import { farming, harness } from "./helpers/backgroundController";
import { runSchedulerTick, type SchedulerTestAdapter } from "./helpers/schedulerTick";

const kickChannel = (
  username: string,
  patch: Partial<ChannelCandidate> = {},
): ChannelCandidate => ({
  platform: "kick",
  username,
  url: `https://kick.com/${username}`,
  ...patch,
});

const observation = (candidate: ChannelCandidate, live: boolean) => ({
  candidate,
  live,
  categoryMatches: true,
  eligible: "unknown" as const,
  observedAt: 0,
});

const t = (key: string) => (key === "watchlistChannel" ? "Offline" : key);

const idleSession = (): WatchSession => ({ platform: "kick", status: "idle", offlineChecks: 0 });

describe("watchlistLiveFromSnapshot", () => {
  it("publishes every observed Watchlist row, live or offline", () => {
    const observedAt = Date.parse("2026-12-05T16:00:00.000Z");
    const live = watchlistLiveFromSnapshot({
      observedAt,
      idleCandidates: [
        observation(
          kickChannel("DropHouse", {
            displayName: "DropHouse",
            viewerCount: 2466,
            categoryName: "Grand Theft Auto VI",
          }),
          true,
        ),
        observation(kickChannel("sleepy", { viewerCount: 12 }), false),
      ],
    });
    expect(live).toEqual({
      observedAt: "2026-12-05T16:00:00.000Z",
      rows: {
        drophouse: {
          live: true,
          viewerCount: 2466,
          categoryName: "Grand Theft Auto VI",
          displayName: "DropHouse",
        },
        sleepy: { live: false },
      },
    });
  });

  it("drops a display name that only repeats the login", () => {
    const live = watchlistLiveFromSnapshot({
      observedAt: 0,
      idleCandidates: [observation(kickChannel("drophouse", { displayName: "drophouse" }), true)],
    });
    expect(live?.rows.drophouse).toEqual({ live: true });
  });

  it("publishes nothing without a snapshot", () => {
    expect(watchlistLiveFromSnapshot(undefined)).toBeUndefined();
  });
});

describe("freshWatchlistLiveRow", () => {
  const now = Date.parse("2026-12-05T16:00:00.000Z");
  const stateAt = (ageMs: number): Pick<SchedulerState, "watchlistLive"> => ({
    watchlistLive: {
      kick: {
        observedAt: new Date(now - ageMs).toISOString(),
        rows: { drophouse: { live: true }, sleepy: { live: false } },
      },
    },
  });

  it("returns the observed row while the refresh is recent", () => {
    expect(freshWatchlistLiveRow(stateAt(60_000), "kick", "DropHouse", 1, now)).toEqual({
      live: true,
    });
    expect(freshWatchlistLiveRow(stateAt(60_000), "kick", "sleepy", 1, now)).toEqual({
      live: false,
    });
  });

  it("treats a row the refresh did not observe as unknown", () => {
    expect(freshWatchlistLiveRow(stateAt(60_000), "kick", "newcomer", 1, now)).toBeUndefined();
    expect(freshWatchlistLiveRow(stateAt(60_000), "twitch", "drophouse", 1, now)).toBeUndefined();
  });

  it("ages a status out once the platform stops refreshing", () => {
    expect(watchlistLiveMaxAgeMs(1)).toBe(5 * 60_000);
    expect(
      freshWatchlistLiveRow(stateAt(5 * 60_000 + 1), "kick", "sleepy", 1, now),
    ).toBeUndefined();
  });

  it("scales the allowed age with a longer check interval", () => {
    // Two 15-minute ticks plus slack.
    expect(watchlistLiveMaxAgeMs(15)).toBe(32 * 60_000);
    expect(freshWatchlistLiveRow(stateAt(20 * 60_000), "kick", "sleepy", 15, now)).toEqual({
      live: false,
    });
  });

  it("ignores malformed or future stored status", () => {
    expect(freshWatchlistLiveRow(stateAt(-60_000), "kick", "sleepy", 1, now)).toBeUndefined();
    const malformed = {
      watchlistLive: { kick: { observedAt: "never", rows: { sleepy: { live: false } } } },
    } as Pick<SchedulerState, "watchlistLive">;
    expect(freshWatchlistLiveRow(malformed, "kick", "sleepy", 1, now)).toBeUndefined();
  });
});

describe("streamerItemFromFallback", () => {
  it("shows the watched channel from the session", () => {
    const session: WatchSession = {
      ...idleSession(),
      status: "watching",
      channel: kickChannel("drophouse", {
        displayName: "DropHouse",
        categoryName: "GTA VI",
        viewerCount: 2000,
      }),
    };
    expect(streamerItemFromFallback("drophouse", session, t, { live: false })).toEqual({
      id: "drophouse",
      name: "DropHouse",
      live: true,
      subtitle: "GTA VI",
      viewers: 2000,
    });
  });

  // A live row that is not the one being watched used to read "Offline",
  // because only the watched channel could ever show as live.
  it("shows a live row that is not being watched as live", () => {
    expect(
      streamerItemFromFallback("drophouse", idleSession(), t, {
        live: true,
        viewerCount: 2466,
        categoryName: "Grand Theft Auto VI",
        displayName: "DropHouse",
      }),
    ).toEqual({
      id: "drophouse",
      name: "DropHouse",
      live: true,
      subtitle: "Grand Theft Auto VI",
      viewers: 2466,
    });
  });

  it("says Offline only for a row observed offline", () => {
    expect(streamerItemFromFallback("sleepy", idleSession(), t, { live: false })).toEqual({
      id: "sleepy",
      name: "sleepy",
      live: false,
      subtitle: "Offline",
    });
  });

  it("shows no status for a row that was never observed", () => {
    expect(streamerItemFromFallback("newcomer", idleSession(), t)).toEqual({
      id: "newcomer",
      name: "newcomer",
      live: false,
    });
  });
});

describe("watchlist live state", () => {
  it("merges per platform, keeping the other platform's rows", () => {
    const stored = mergeSchedulerState({
      ...structuredClone(DEFAULT_STATE),
      watchlistLive: {
        twitch: { observedAt: "2026-12-05T15:59:00.000Z", rows: { streamer: { live: true } } },
      },
    });
    const committed: SchedulerState = {
      ...structuredClone(DEFAULT_STATE),
      watchlistLive: {
        kick: { observedAt: "2026-12-05T16:00:00.000Z", rows: { drophouse: { live: true } } },
      },
    };
    expect(mergePlatformState(stored, committed, "kick").watchlistLive).toEqual({
      twitch: { observedAt: "2026-12-05T15:59:00.000Z", rows: { streamer: { live: true } } },
      kick: { observedAt: "2026-12-05T16:00:00.000Z", rows: { drophouse: { live: true } } },
    });
  });

  it("is written by the tick from its input, whatever the tick decides", async () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.platform.kick.enabled = true;
    settings.platform.twitch.enabled = false;
    settings.platform.kick.watchlistChannels = ["drophouse"];
    const state = structuredClone(DEFAULT_STATE);
    state.authHealth.kick = { status: "healthy" };
    const adapter = (platform: "twitch" | "kick"): SchedulerTestAdapter => ({
      platform,
      supportsTabless: true,
      checkAuthHealth: async () => ({ status: "healthy" }),
      refreshCampaigns: async () => [],
      listCandidateChannels: async () => [],
      checkChannel: async (candidate) => ({ live: false, categoryMatches: true, candidate }),
      claimReward: async () => true,
    });
    const watchlistLive = {
      kick: { observedAt: new Date().toISOString(), rows: { drophouse: { live: true } } },
    };
    const result = await runSchedulerTick(
      state,
      settings,
      { twitch: adapter("twitch"), kick: adapter("kick") },
      { platforms: ["kick"], watchlistLive },
    );
    expect(result.state.watchlistLive).toEqual(watchlistLive);
  });

  // The reported case: Kick farms a drop on one channel while a Watchlist
  // channel is live on another. Drops come first, so the Watchlist row is never
  // watched, yet its status must still come through as live.
  it("publishes a live Watchlist row while a drop is being farmed elsewhere", async () => {
    const env = harness(
      farming({
        ...DEFAULT_SETTINGS,
        tablessMode: false,
        platform: {
          ...DEFAULT_SETTINGS.platform,
          twitch: { ...DEFAULT_SETTINGS.platform.twitch, enabled: false },
          kick: {
            ...DEFAULT_SETTINGS.platform.kick,
            enabled: true,
            watchlistChannels: ["DropHouse", "sleepy"],
          },
        },
      }),
    );
    const drop: DropCampaign = {
      id: "kick-campaign",
      platform: "kick",
      name: "Kick campaign",
      status: "active",
      rewards: [
        {
          id: "reward",
          name: "Reward",
          requiredMinutes: 60,
          watchedMinutes: 10,
          status: "in_progress",
        },
      ],
    };
    env.kick.refreshCampaigns = vi.fn(async () => [drop]);
    env.kick.listCandidateChannels = vi.fn(async () => [kickChannel("dropper")]);
    env.kick.checkChannel = vi.fn(async (candidate: ChannelCandidate) => ({
      live: candidate.username !== "sleepy",
      categoryMatches: true,
      candidate:
        candidate.username === "drophouse"
          ? { ...candidate, viewerCount: 2466, categoryName: "Grand Theft Auto VI" }
          : candidate,
    }));

    await env.controller.tick(["kick"]);

    expect(env.state.sessions.kick).toMatchObject({
      status: "watching",
      campaignId: "kick-campaign",
      channel: { username: "dropper" },
    });
    expect(env.state.watchlistLive?.kick?.rows).toEqual({
      drophouse: { live: true, viewerCount: 2466, categoryName: "Grand Theft Auto VI" },
      sleepy: { live: false },
    });
    const rows = env.settings.platform.kick.watchlistChannels.map((username) =>
      streamerItemFromFallback(
        username,
        env.state.sessions.kick,
        t,
        freshWatchlistLiveRow(env.state, "kick", username, env.settings.pollIntervalMinutes),
      ),
    );
    expect(rows).toEqual([
      {
        id: "DropHouse",
        name: "DropHouse",
        live: true,
        subtitle: "Grand Theft Auto VI",
        viewers: 2466,
      },
      { id: "sleepy", name: "sleepy", live: false, subtitle: "Offline" },
    ]);
  });
});
