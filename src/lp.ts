// Pure: Riot keeps no LP history, so LP is read every sync and each change is
// credited to the 5-stack games played since the last reading.

export interface LeagueEntry {
  queueType: string;
  tier: string;
  rank: string;
  leaguePoints: number;
  wins: number;
  losses: number;
}

/** One reading of a player's rank in one ranked queue. */
export interface Reading {
  at: number; // epoch ms
  ladder: number; // LP counted from Iron IV 0 LP, so promotions and demotions subtract cleanly
  games: number; // wins + losses in that queue this season
}

const TIERS = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
const DIVISIONS = ['IV', 'III', 'II', 'I'];
const APEX = TIERS.indexOf('MASTER');

/** Master, Grandmaster and Challenger share one LP scale that starts where Diamond I ends. */
export function ladder(e: Pick<LeagueEntry, 'tier' | 'rank' | 'leaguePoints'>): number | null {
  const t = TIERS.indexOf(e.tier);
  if (t === -1) return null;
  if (t >= APEX) return APEX * 400 + e.leaguePoints;
  const d = DIVISIONS.indexOf(e.rank);
  return d === -1 ? null : t * 400 + d * 100 + e.leaguePoints;
}

/** The ladders a 5-stack earns LP on, and the match queue that feeds each. Any other ladder is ignored. */
// RANKED_PREMADE_5x5 is Ranked 5s' name per community reports; if Riot names it otherwise, that ladder is just skipped.
export const LADDER_QUEUE: Record<string, number> = { RANKED_FLEX_SR: 440, RANKED_PREMADE_5x5: 710 };

// A game can reach the match API a few minutes after its LP changes; hold the old reading this long before giving up.
const SETTLE_MS = 2 * 3600_000;

/**
 * Compares a new reading with the last kept one. `stacked` is how many of our 5-stack ranked games
 * the player finished between the two. The change counts only when every game in between was one of those.
 * Returns the LP to credit (or null), and whether the new reading replaces the old one.
 */
export function credit(prev: Reading | undefined, cur: Reading, stacked: number): { gain: number | null; keep: boolean } {
  if (!prev || cur.games < prev.games) return { gain: null, keep: true }; // first reading, or a new season
  const played = cur.games - prev.games;
  if (played === 0) return { gain: null, keep: true };
  if (played === stacked) return { gain: cur.ladder - prev.ladder, keep: true };
  // Games we haven't fetched yet, or games without the full stack: wait, then drop the gap.
  return { gain: null, keep: cur.at - prev.at >= SETTLE_MS };
}
