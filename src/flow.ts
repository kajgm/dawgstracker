// Pure: how a Summoner's Rift game went, from Riot's match timeline: our gold lead each minute, who took each first
// objective, and where our players died. And the summary the Gold & objectives tab shows.
import type { Timeline } from './tilt.ts';

/** Summoner's Rift is about this many map units across, both ways. */
export const MAP = 14870;
export const FIRSTS = ['blood', 'tower', 'dragon', 'grubs', 'herald', 'baron'] as const;
export type First = (typeof FIRSTS)[number];
const MONSTERS: Record<string, First> = { DRAGON: 'dragon', HORDE: 'grubs', RIFTHERALD: 'herald', BARON_NASHOR: 'baron' };

export interface Flow {
  /** Our team's total gold minus theirs at each frame: one a minute from 0:00, the last at the end of the game. */
  gold: number[];
  /** 1: we took it first, 0: they did, null: nobody did. */
  firsts: Record<First, 0 | 1 | null>;
  /** Our players' deaths, at seconds in; x, y turned so our base is bottom left whichever side we were on. */
  deaths: { player: string; at: number; x: number; y: number }[];
}

/** ours: puuid -> player. Null when none of ours is in the timeline. Participants 1-5 are blue, 6-10 red. */
export function flowOf(tl: Timeline, ours: Map<string, string>): Flow | null {
  const playerOf = new Map(tl.info.participants.flatMap((p) => (ours.has(p.puuid) ? [[p.participantId, ours.get(p.puuid)!]] : [])));
  if (!playerOf.size) return null;
  const blue = [...playerOf.keys()][0] <= 5;
  const usTeam = blue ? 100 : 200;
  const isOurs = (id: number) => id <= 5 === blue;
  const gold = tl.info.frames.map((f) =>
    Object.entries(f.participantFrames).reduce((n, [id, p]) => n + (isOurs(Number(id)) ? p.totalGold : -p.totalGold), 0));
  const firsts: Flow['firsts'] = { blood: null, tower: null, dragon: null, grubs: null, herald: null, baron: null };
  const take = (k: First, us: boolean) => { if (firsts[k] == null) firsts[k] = us ? 1 : 0; };
  const deaths: Flow['deaths'] = [];
  // Frames are a minute apart and their events in time order, so the first event of a kind is the first in the game.
  for (const e of tl.info.frames.flatMap((f) => f.events)) {
    if (e.type === 'CHAMPION_KILL' && e.victimId) {
      take('blood', !isOurs(e.victimId)); // the side that didn't lose the champion got first blood
      const player = playerOf.get(e.victimId);
      if (player && e.position) {
        // Red side is mirrored across the river, which puts their base bottom left and keeps top lane top and Baron at Baron
        // (turning the map instead would swap top lane with bot lane and Baron with Dragon).
        const { x, y } = blue ? e.position : { x: MAP - e.position.y, y: MAP - e.position.x };
        deaths.push({ player, at: Math.round(e.timestamp / 1000), x: Math.round(x), y: Math.round(y) });
      }
    } else if (e.type === 'BUILDING_KILL' && e.buildingType === 'TOWER_BUILDING' && e.teamId) {
      take('tower', e.teamId !== usTeam); // teamId is the side that lost the tower
    } else if (e.type === 'ELITE_MONSTER_KILL' && e.monsterType && MONSTERS[e.monsterType]) {
      const team = e.killerTeamId ?? (e.killerId ? (e.killerId <= 5 ? 100 : 200) : null);
      if (team) take(MONSTERS[e.monsterType], team === usTeam);
    }
  }
  return { gold, firsts, deaths };
}

/** Gold lead at 15:00 that counts as a comeback when won from behind, or a throw when lost from ahead. */
export const SWING = 3000;
const AT = 15;
// Win rate by gold lead at 15:00, from far behind to far ahead.
const BUCKETS: [string, (d: number) => boolean][] = [
  ['Behind 3K or more', (d) => d <= -3000], ['Behind 1–3K', (d) => d > -3000 && d <= -1000], ['Within 1K', (d) => Math.abs(d) < 1000],
  ['Ahead 1–3K', (d) => d >= 1000 && d < 3000], ['Ahead 3K or more', (d) => d >= 3000],
];
/** The minute-by-minute lines stop where fewer games than this were still going. */
const MIN_CURVE_GAMES = 5;

/** The Gold & objectives tab, from each game's flow and result. */
export function summarize(games: { gold: number[]; win: number; firsts: Flow['firsts'] }[]) {
  // A game's last frame is its end, so a minute counts only when a later frame exists.
  const reached = (g: { gold: number[] }, m: number) => g.gold.length > m + 1;
  const at15 = games.filter((g) => reached(g, AT)).map((g) => ({ d: g.gold[AT], win: g.win }));
  const curve = (win: number) => {
    const out: (number | null)[] = [];
    for (let m = 0; m <= 30; m++) {
      const gs = games.filter((g) => g.win === win && reached(g, m));
      out.push(gs.length >= MIN_CURVE_GAMES ? Math.round(gs.reduce((n, g) => n + g.gold[m], 0) / gs.length) : null);
    }
    return out;
  };
  const behind = at15.filter((g) => g.d <= -SWING), ahead = at15.filter((g) => g.d >= SWING);
  const wins = (gs: { win: number }[]) => gs.reduce((n, g) => n + g.win, 0);
  return {
    games: games.length,
    at15: { n: at15.length, avg: at15.length ? Math.round(at15.reduce((n, g) => n + g.d, 0) / at15.length) : null },
    comeback: { n: behind.length, wins: wins(behind) },
    throw: { n: ahead.length, wins: wins(ahead) },
    buckets: BUCKETS.map(([label, test]) => { const gs = at15.filter((g) => test(g.d)); return { label, n: gs.length, wins: wins(gs) }; }),
    curve: { win: curve(1), loss: curve(0) },
    firsts: FIRSTS.map((key) => {
      const gs = games.filter((g) => g.firsts[key] != null);
      const took = gs.filter((g) => g.firsts[key] === 1);
      return { key, n: gs.length, took: took.length, tookWins: wins(took), otherWins: wins(gs) - wins(took) };
    }),
  };
}
