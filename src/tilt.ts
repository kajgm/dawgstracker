// Pure: finds the stretch where a player who had been doing fine fell apart, from Riot's match timeline.

/** The parts of /lol/match/v5/matches/{id}/timeline we read. One frame a minute; the last is the end of the game. */
export interface Timeline {
  info: {
    participants: { participantId: number; puuid: string }[];
    frames: {
      participantFrames: Record<string, { totalGold: number; jungleMinionsKilled?: number; position?: { x: number; y: number } }>;
      events: {
        type: string; timestamp: number; killerId?: number; victimId?: number; assistingParticipantIds?: number[]; position?: { x: number; y: number };
        buildingType?: string; teamId?: number; monsterType?: string; killerTeamId?: number;
      }[];
    }[];
  };
}

/** A player's worst stretch: minutes [from, to) and how they did in it, against their gold a minute before it. */
export interface Tilt {
  score: number;
  from: number;
  to: number;
  kills: number;
  deaths: number;
  assists: number;
  gpmBefore: number;
  gpmAfter: number;
}

/** A score from here up counts as tilted: about 1 game in 6 has a tilted player (picked on 450 real games, Dec 2026). */
export const TILTED = 0.55;
const FIRST = 8; // the earliest minute a stretch can start, so "doing fine" has something to stand on
const SPAN = 6; // the shortest stretch, in minutes
const FINE_KDA = 1.5; // (kills + assists) / deaths before the stretch
const MIN_DEATHS = 3; // in the stretch
const clamp = (x: number) => Math.min(1, Math.max(0, x));

/**
 * Scores every stretch of SPAN minutes or more after a fine start (KDA FINE_KDA+), and returns the worst, or null.
 * Three drops against the player's own start, 0 to 1 each:
 * - deaths (40%): their share of the team's deaths, up from at least a fair fifth; a team wiped together isn't one player tilting.
 * - quiet (30%): kills + assists a minute, down.
 * - broke (30%): gold a minute, down; gold, not CS, so supports count too.
 * Summoner's Rift only: participants 1-5 are one side, 6-10 the other.
 */
export function tilt(tl: Timeline, puuid: string): Tilt | null {
  const me = tl.info.participants.find((p) => p.puuid === puuid)?.participantId;
  if (me == null) return null;
  const frames = tl.info.frames;
  const end = frames.length - 1;
  const ours = (id: number) => id <= 5 === me <= 5;
  // Running totals: at[m] counts everything before minute m.
  const k = Array(end + 1).fill(0), d = [...k], a = [...k], td = [...k];
  for (const f of frames) {
    for (const e of f.events) {
      if (e.type !== 'CHAMPION_KILL') continue;
      const m = Math.min(end - 1, Math.floor(e.timestamp / 60_000)) + 1;
      if (e.killerId === me) k[m]++;
      if (e.victimId === me) d[m]++;
      if (e.assistingParticipantIds?.includes(me)) a[m]++;
      if (e.victimId != null && ours(e.victimId)) td[m]++;
    }
  }
  for (let m = 1; m <= end; m++) { k[m] += k[m - 1]; d[m] += d[m - 1]; a[m] += a[m - 1]; td[m] += td[m - 1]; }
  const gold = frames.map((f) => f.participantFrames[me]?.totalGold ?? 0);

  let worst: Tilt | null = null;
  for (let from = FIRST; from + SPAN <= end; from++) {
    const [k0, d0, a0] = [k[from], d[from], a[from]];
    if ((k0 + a0) / Math.max(d0, 1) < FINE_KDA) continue;
    const share0 = Math.max(d0 / Math.max(td[from], 1), 0.2);
    const gpm0 = (gold[from] - gold[1]) / (from - 1); // from minute 1, so the starting gold is not counted as pace
    for (let to = from + SPAN; to <= end; to++) {
      const [k1, d1, a1] = [k[to] - k0, d[to] - d0, a[to] - a0];
      if (d1 < MIN_DEATHS) continue;
      const len = to - from;
      const gpm1 = (gold[to] - gold[from]) / len;
      const deaths = clamp((d1 / (td[to] - td[from]) - share0) / 0.4);
      const quiet = clamp(1 - (k1 + a1) / len / ((k0 + a0) / from));
      const broke = clamp(1 - gpm1 / gpm0);
      const score = 0.4 * deaths + 0.3 * quiet + 0.3 * broke;
      if (!worst || score > worst.score) {
        worst = { score, from, to, kills: k1, deaths: d1, assists: a1, gpmBefore: Math.round(gpm0), gpmAfter: Math.round(gpm1) };
      }
    }
  }
  return worst;
}
