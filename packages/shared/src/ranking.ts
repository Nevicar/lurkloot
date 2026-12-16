import { evaluateCampaignFarming } from "./campaignFarming";
import { favouriteCategoryIndex } from "./categories";
import type { DropCampaign, DropReward, EngineSettings, RewardKind } from "./models";
import {
  campaignRewardFilter,
  normalizeRewardFilter,
  rewardKinds,
  rewardMatchesFilter,
} from "./rewardFilter";
import { isRewardAvailableToEarn, isRewardObtained, rewardFeasibility } from "./rewards";
import { isCampaignUnlinked } from "./unlinkedCampaigns";

// Which layer placed a campaign in the list. The popup labels its group
// dividers from this, so "why is this campaign here" has one answer shared by
// the engine and the UI.
export type CampaignRankTier = "pinned" | "favourite" | "strategy" | "unlinked";

const TIER_ORDER: Record<CampaignRankTier, number> = {
  pinned: 0,
  favourite: 1,
  strategy: 2,
  unlinked: 3,
};

export function campaignRankTier(
  campaign: DropCampaign,
  settings: EngineSettings,
): CampaignRankTier {
  if (pinIndex(campaign, settings) !== -1) return "pinned";
  if (favouriteIndex(campaign, settings) !== -1) return "favourite";
  // Checked after pins and favourites, so a campaign the user placed by hand
  // or whose game they starred keeps that rank even when it is unlinked.
  if (
    settings.platform[campaign.platform].unlinkedCampaigns === "last"
    && isCampaignUnlinked(campaign)
  )
    return "unlinked";
  return "strategy";
}

// Position among the pinned campaigns, or -1. Pins are sparse: a campaign the
// user never placed by hand is ranked by the tiers below, which is what lets a
// newly discovered campaign surface without a reordering of the whole list.
export function pinIndex(campaign: DropCampaign, settings: EngineSettings): number {
  return settings.platform[campaign.platform].campaignPins.indexOf(campaign.id);
}

function favouriteIndex(campaign: DropCampaign, settings: EngineSettings): number {
  return favouriteCategoryIndex(campaign, settings.platform[campaign.platform]);
}

function availabilityScore(campaign: DropCampaign): number {
  return campaign.allowedChannels?.length
    ? campaign.allowedChannels.length
    : Number.MAX_SAFE_INTEGER;
}

function endScore(campaign: DropCampaign): number {
  if (!campaign.endsAt) return Number.MAX_SAFE_INTEGER;
  const endsAt = Date.parse(campaign.endsAt);
  // NaN compares false against everything, which would silently drop the
  // name/id tie-breakers and leave the order up to the sort implementation.
  return Number.isFinite(endsAt) ? endsAt : Number.MAX_SAFE_INTEGER;
}

// Whether the engine would work toward this reward now: still to earn, in its
// window, and finishable before the deadline, as the scheduler's activeReward
// judges it. A reward waiting on another one of the campaign still counts when
// farming can unlock it: each unmet prerequisite is obtained, waiting to be
// claimed or itself earnable now. One behind a subscription reward, which watching never earns, does not.
function isRewardEarnableNow(
  campaign: DropCampaign,
  reward: DropCampaign["rewards"][number],
  settings: EngineSettings,
  now: number,
  visiting: Set<string> = new Set(),
): boolean {
  if (
    !isRewardAvailableToEarn(reward, now)
    || rewardFeasibility(
      campaign,
      reward,
      settings.skipUnfinishableRewards,
      settings.deadlineSafetyMarginMinutes,
      now,
    ).kind === "insufficient_time"
  )
    return false;
  if (reward.preconditionsMet !== false) return true;
  // A cycle in the prerequisites never unlocks. `visiting` holds only the
  // path being followed, so two rewards sharing a prerequisite is no cycle.
  if (visiting.has(reward.id)) return false;
  visiting.add(reward.id);
  const unlockable = (reward.preconditionRewardIds ?? []).every((id) => {
    const prerequisite = campaign.rewards.find((candidate) => candidate.id === id);
    if (!prerequisite) return false;
    return (
      isRewardObtained(prerequisite)
      || prerequisite.status === "claimable"
      || isRewardEarnableNow(campaign, prerequisite, settings, now, visiting)
    );
  });
  visiting.delete(reward.id);
  return unlockable;
}

// The best kind, in its platform's reward type order (#1189), among the
// rewards the user farms from the campaign and can earn now: a badge that needs
// a subscription, has not opened or cannot be finished does not lift a
// campaign that would only farm its items. Undefined when the platform has no
// order, or the campaign has nothing to earn now.
export function rewardOrderKind(
  campaign: DropCampaign,
  settings: EngineSettings,
  now = Date.now(),
): RewardKind | undefined {
  const order = normalizeRewardFilter(
    settings.platform[campaign.platform].rewardFilter,
    campaign.platform,
  ).kindOrder;
  if (!order) return undefined;
  const filter = campaignRewardFilter(campaign, settings);
  let best: number | undefined;
  for (const reward of campaign.rewards) {
    if (
      !rewardMatchesFilter(reward, filter)
      || !isRewardEarnableNow(campaign, reward, settings, now)
    )
      continue;
    for (const kind of rewardKinds(reward)) {
      const index = order.indexOf(kind);
      if (index !== -1 && filter.kinds.includes(kind) && (best === undefined || index < best))
        best = index;
    }
  }
  return best === undefined ? undefined : order[best];
}

// The campaign's place in its platform's reward type order: the position of
// rewardOrderKind, after every kind when it has none, and 0 for every campaign
// of a platform without an order.
function rewardKindRank(campaign: DropCampaign, settings: EngineSettings, now: number): number {
  const order = normalizeRewardFilter(
    settings.platform[campaign.platform].rewardFilter,
    campaign.platform,
  ).kindOrder;
  if (!order) return 0;
  const kind = rewardOrderKind(campaign, settings, now);
  return kind === undefined ? order.length : order.indexOf(kind);
}

// The rewards earned once per window (a Twitch reward campaign group earned on
// six days, #1118) whose current window is open now, among the rewards the user
// farms for this campaign. Once the window's grant is in, the platform reports
// when the next one opens (availableFrom), and the reward stops counting until
// then.
function openRepeatRewards(
  campaign: DropCampaign,
  settings: EngineSettings,
  now: number,
): DropReward[] {
  const repeating = campaign.rewards.filter(
    (reward) =>
      reward.repeat !== undefined
      && reward.repeat.times > 1
      && reward.repeat.grantCount < reward.repeat.times
      && reward.preconditionsMet !== false
      && isRewardAvailableToEarn(reward, now)
      // As the scheduler's activeReward judges it, so the popup never ranks
      // first a window the engine would skip as unfinishable.
      && rewardFeasibility(
        campaign,
        reward,
        settings.skipUnfinishableRewards,
        settings.deadlineSafetyMarginMinutes,
        now,
      ).kind !== "insufficient_time",
  );
  if (repeating.length === 0) return repeating;
  const filter = campaignRewardFilter(campaign, settings);
  return repeating.filter((reward) => rewardMatchesFilter(reward, filter));
}

// Whether the campaign has an open once-per-window reward (openRepeatRewards).
// A missed window cannot be made up, so the campaign's end date says nothing
// about how urgent it is.
export function hasOpenRepeatWindow(
  campaign: DropCampaign,
  settings: EngineSettings,
  now = Date.now(),
): boolean {
  return openRepeatRewards(campaign, settings, now).length > 0;
}

// Whether the user asked for a campaign about to end to go ahead of open
// once-a-day windows when it cannot wait for them. Only Twitch has these
// windows, so only Twitch has the setting.
function endingBeforeDailyRewards(campaign: DropCampaign, settings: EngineSettings): boolean {
  return campaign.platform === "twitch" && settings.platform.twitch.endingBeforeDailyRewards;
}

// Whether a reward the user farms from the campaign can be finished if farming
// starts now, but no longer once `delayMinutes` of other watching come first.
// It uses the deadline safety margin, as Skip rewards that cannot be completed
// does, so it agrees with what the engine thinks it can finish.
function missesRewardAfter(
  campaign: DropCampaign,
  settings: EngineSettings,
  delayMinutes: number,
  now: number,
): boolean {
  if (delayMinutes <= 0) return false;
  const filter = campaignRewardFilter(campaign, settings);
  const later = now + delayMinutes * 60_000;
  const margin = settings.deadlineSafetyMarginMinutes;
  return campaign.rewards.some(
    (reward) =>
      reward.preconditionsMet !== false
      && isRewardAvailableToEarn(reward, now)
      && rewardMatchesFilter(reward, filter)
      && rewardFeasibility(campaign, reward, true, margin, now).kind === "feasible"
      && rewardFeasibility(campaign, reward, true, margin, later).kind === "insufficient_time",
  );
}

// How far each campaign is lifted above the rest of its group before the
// reward type order and the strategy: 1 for an open once-per-window reward
// (hasOpenRepeatWindow); 2, with endingBeforeDailyRewards on, for a campaign
// that would miss a reward it can still finish if it waited out the open
// windows of its group today; 0 otherwise.
//
// A group is the set of campaigns the windows can actually pass: a tier, or in
// tier 2 one favourite game. The wait is the watch time each other campaign of
// the group still needs for its open window today (the longest of its open
// rewards, which are watched at the same time). Only campaigns the engine would
// farm count, and only they are lifted: the popup ranks Skipped campaigns too,
// and its order must stay the scheduler's. It is a check per campaign, not
// a schedule: two campaigns lifted together still rank between themselves by
// the reward type order and the strategy.
function rankPromotions(
  campaigns: DropCampaign[],
  settings: EngineSettings,
  now: number,
): Map<string, number> {
  const promotions = new Map<string, number>();
  const windowMinutes = new Map<string, number>();
  const groupMinutes = new Map<string, number>();
  const groupOf = (campaign: DropCampaign): string | undefined => {
    const tier = campaignRankTier(campaign, settings);
    if (tier === "pinned") return undefined;
    return tier === "favourite" ? `favourite:${favouriteIndex(campaign, settings)}` : tier;
  };
  const anyOn = campaigns.some((campaign) => endingBeforeDailyRewards(campaign, settings));
  const farmable = new Set<string>();
  for (const campaign of campaigns) {
    const open = openRepeatRewards(campaign, settings, now);
    promotions.set(campaign.id, open.length > 0 ? 1 : 0);
    if (!anyOn || !evaluateCampaignFarming(campaign, settings, { now }).farmable) continue;
    farmable.add(campaign.id);
    if (open.length === 0) continue;
    const minutes = Math.max(
      ...open.map((reward) => Math.max(0, reward.requiredMinutes - reward.watchedMinutes)),
    );
    windowMinutes.set(campaign.id, minutes);
    const group = groupOf(campaign);
    if (group !== undefined) groupMinutes.set(group, (groupMinutes.get(group) ?? 0) + minutes);
  }
  if (!anyOn) return promotions;
  for (const campaign of campaigns) {
    if (!farmable.has(campaign.id) || !endingBeforeDailyRewards(campaign, settings)) continue;
    const group = groupOf(campaign);
    if (group === undefined) continue;
    const wait = (groupMinutes.get(group) ?? 0) - (windowMinutes.get(campaign.id) ?? 0);
    if (missesRewardAfter(campaign, settings, wait, now)) promotions.set(campaign.id, 2);
  }
  return promotions;
}

// The single ranking every surface uses: the scheduler picks what to farm from
// it, the popup renders it, and the keep-watching comparison reads it, so the
// number on a card is the position the engine actually acts on.
//
// Four tiers, in order:
//  1. pinned campaigns, in pin order — an explicit placement by the user;
//  2. campaigns of favourite categories, in the order the user set for them;
//  3. everything else, by the one live strategy;
//  4. with unlinked campaigns set to "last", the unlinked ones left over,
//     by the same strategy, so they are farmed only once no linked campaign
//     above them can be.
//
// Inside tiers 2–4, a campaign whose once-per-window reward has its window
// open (hasOpenRepeatWindow) goes ahead of the strategy: it needs little time
// each window, and a window it misses is lost for good. With Twitch's
// endingBeforeDailyRewards on, a campaign that would miss a reward by waiting
// out those windows goes ahead of them (rankPromotions). Then, when the
// platform has a reward type order (rewardKindRank), the campaign with the
// better kind goes first (#1189), in a list of one platform. In tier 2 both only break ties within one
// favourite game. Pin order is never changed.
//
// Ranking never decides whether a campaign may be farmed. Eligibility runs
// first (see isEligible/evaluateCampaignFarming), so a pin can never rescue a
// campaign an exclusion, a block or a class filter already refused.
export function rankCampaigns(
  campaigns: DropCampaign[],
  settings: EngineSettings,
  now = Date.now(),
): DropCampaign[] {
  const promotions = rankPromotions(campaigns, settings, now);
  const promotion = (campaign: DropCampaign): number => promotions.get(campaign.id) ?? 0;
  // Each platform has its own reward type order, so it applies only to a list
  // of one platform, as every caller passes. Comparing by it only between
  // campaigns of the same platform in a mixed list would not be a consistent
  // order: the end date would still decide between platforms, and the two could
  // disagree in a cycle.
  const onePlatform = campaigns.every((campaign) => campaign.platform === campaigns[0]?.platform);
  const kindRanks = new Map<string, number>();
  const kindRank = (campaign: DropCampaign): number => {
    let rank = kindRanks.get(campaign.id);
    if (rank === undefined) {
      rank = rewardKindRank(campaign, settings, now);
      kindRanks.set(campaign.id, rank);
    }
    return rank;
  };
  return [...campaigns].sort((left, right) => {
    const leftTier = campaignRankTier(left, settings);
    const rightTier = campaignRankTier(right, settings);
    if (leftTier !== rightTier) return TIER_ORDER[leftTier] - TIER_ORDER[rightTier];

    if (leftTier === "pinned") return pinIndex(left, settings) - pinIndex(right, settings);
    if (leftTier === "favourite") {
      const favourites = favouriteIndex(left, settings) - favouriteIndex(right, settings);
      if (favourites !== 0) return favourites;
    }

    const promoted = promotion(right) - promotion(left);
    if (promoted !== 0) return promoted;

    if (onePlatform) {
      const kinds = kindRank(left) - kindRank(right);
      if (kinds !== 0) return kinds;
    }

    if (settings.priorityMode === "lowest_availability") {
      const availability = availabilityScore(left) - availabilityScore(right);
      if (availability !== 0) return availability;
    }
    const ends = endScore(left) - endScore(right);
    if (ends !== 0) return ends;
    const name = left.name.localeCompare(right.name);
    return name !== 0 ? name : left.id.localeCompare(right.id);
  });
}

// The pin list after dragging `campaignId` to `position` among the pins. Only
// the dragged campaign moves: every other campaign keeps whatever tier it had,
// which is what stops one drag from freezing the entire list.
export function pinCampaignAt(pins: string[], campaignId: string, position: number): string[] {
  const without = pins.filter((id) => id !== campaignId);
  const index = Math.max(0, Math.min(position, without.length));
  return [...without.slice(0, index), campaignId, ...without.slice(index)];
}

export function unpinCampaign(pins: string[], campaignId: string): string[] {
  return pins.filter((id) => id !== campaignId);
}

// Every pin control acts on the Queue's live campaigns: its positions, its
// count, its "Unpin all". A control reads the pins of the campaigns it can act
// on and writes back only those, so it never drops or reorders any other id in
// the platform's list: a finished campaign's, one discovery skipped this time,
// or one migration 11 copied in from the old shared list that belongs to the
// other platform. Those keep their slots, so a campaign that comes back still
// ranks where it did.
export function platformPins(pins: string[], campaignIds: ReadonlySet<string>): string[] {
  return pins.filter((id) => campaignIds.has(id));
}

// `next` fills the scoped slots in order; extra ids go last, and slots left
// over when `next` is shorter are dropped.
export function replacePlatformPins(
  pins: string[],
  campaignIds: ReadonlySet<string>,
  next: string[],
): string[] {
  const queue = [...next];
  const result: string[] = [];
  for (const id of pins) {
    if (!campaignIds.has(id)) result.push(id);
    else if (queue.length > 0) result.push(queue.shift()!);
  }
  return [...result, ...queue];
}
