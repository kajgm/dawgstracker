// Pure: how much each jungler was around each lane in laning phase, from Riot's match timeline (Summoner's Rift).
import type { Timeline } from './tilt.ts';

/**
 * Laners: minutes sampled (out of base), minutes each jungler was near, laning-phase deaths the enemy jungler was in on,
 * and kills both they and our jungler were in on. Junglers: minutes spent by each lane, and the kills they were in on.
 */
export interface Jungle {
  samples: number;
  allyNear: number | null; // null: we had no jungler
  enemyNear: number | null;
  ganked: number | null;
  gankKills: number;
  top: number | null; // jungler rows only
  mid: number | null;
  bot: number | null;
}

const NEAR = 2000; // map units, about a screen; the map is ~14,800 across
const FROM = 2; // laning phase in minutes; a frame is a minute
const TO = 14;
const BASE = 3000; // this close to its fountain, a champion is in base
const FOUNTAIN = { blue: { x: 400, y: 400 }, red: { x: 14400, y: 14400 } };
const LANE: Record<string, 'top' | 'mid' | 'bot'> = { TOP: 'top', MIDDLE: 'mid', BOTTOM: 'bot', UTILITY: 'bot' };

type Pos = { x: number; y: number } | undefined;
const dist = (a: Pos, b: Pos) => (a && b ? Math.hypot(a.x - b.x, a.y - b.y) : Infinity);

/** One entry per player of ours found in the timeline. Participants 1-5 are blue, 6-10 red. */
export function jungle(tl: Timeline, ours: { player: string; role: string | null; puuid: string }[]): Map<string, Jungle> {
  const out = new Map<string, Jungle>();
  const idOf = new Map(tl.info.participants.map((p) => [p.puuid, p.participantId]));
  const me = ours.flatMap((o) => (idOf.has(o.puuid) ? [{ ...o, id: idOf.get(o.puuid)! }] : []));
  const frames = tl.info.frames;
  const last = Math.min(TO, frames.length - 1);
  if (!me.length || last < FROM) return out;
  const blue = me[0].id <= 5;
  const ourSide = (id: number) => id <= 5 === blue;
  const at = (m: number, id: number) => frames[m].participantFrames[id]?.position;
  const inBase = (m: number, id: number) => dist(at(m, id), id <= 5 ? FOUNTAIN.blue : FOUNTAIN.red) < BASE;

  // The timeline has no roles: their jungler is whoever took the most jungle camps by minute 10.
  const camps = frames[Math.min(10, frames.length - 1)].participantFrames;
  const theirs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter((id) => !ourSide(id));
  const enemyJg = theirs.reduce((a, b) => ((camps[b]?.jungleMinionsKilled ?? 0) > (camps[a]?.jungleMinionsKilled ?? 0) ? b : a));
  const allyJg = me.find((o) => o.role === 'JUNGLE')?.id ?? null;

  const kills = frames.flatMap((f) => f.events)
    .filter((e) => e.type === 'CHAMPION_KILL' && e.timestamp >= FROM * 60_000 && e.timestamp < TO * 60_000);
  const inOn = (e: (typeof kills)[number], id: number | null) => id != null && (e.killerId === id || !!e.assistingParticipantIds?.includes(id));

  for (const o of me) {
    let samples = 0;
    if (o.id === allyJg) {
      const lanes = { top: 0, mid: 0, bot: 0 };
      for (let m = FROM; m <= last; m++) {
        if (inBase(m, o.id)) continue;
        samples++;
        // The nearest laner of ours within reach, if any.
        let best: { d: number; lane: 'top' | 'mid' | 'bot' } | null = null;
        for (const l of me) {
          const lane = l.role ? LANE[l.role] : undefined;
          const d = dist(at(m, o.id), at(m, l.id));
          if (lane && l.id !== o.id && d <= NEAR && (!best || d < best.d)) best = { d, lane };
        }
        if (best) lanes[best.lane]++;
      }
      const gankKills = kills.filter((e) => inOn(e, o.id) && e.victimId != null && !ourSide(e.victimId)).length;
      out.set(o.player, { samples, allyNear: null, enemyNear: null, ganked: null, gankKills, ...lanes });
    } else {
      let allyNear = 0, enemyNear = 0;
      for (let m = FROM; m <= last; m++) {
        if (inBase(m, o.id)) continue;
        samples++;
        if (allyJg != null && dist(at(m, o.id), at(m, allyJg)) <= NEAR) allyNear++;
        if (dist(at(m, o.id), at(m, enemyJg)) <= NEAR) enemyNear++;
      }
      out.set(o.player, {
        samples, allyNear: allyJg == null ? null : allyNear, enemyNear,
        ganked: kills.filter((e) => e.victimId === o.id && inOn(e, enemyJg)).length,
        gankKills: kills.filter((e) => inOn(e, o.id) && inOn(e, allyJg)).length,
        top: null, mid: null, bot: null,
      });
    }
  }
  return out;
}
