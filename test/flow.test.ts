import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flowOf, MAP, summarize, type Flow } from '../src/flow.ts';
import type { Timeline } from '../src/tilt.ts';

type Ev = Timeline['info']['frames'][number]['events'][number];
// 20 frames. Each blue player earns 400 a minute, each red one `redRate`; events sit in the frame they belong to.
const game = (redRate: number, events: Ev[]): Timeline => ({
  info: {
    participants: Array.from({ length: 10 }, (_, i) => ({ participantId: i + 1, puuid: `p${i + 1}` })),
    frames: Array.from({ length: 20 }, (_, m) => ({
      participantFrames: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i + 1), { totalGold: 500 + m * (i < 5 ? 400 : redRate) }])),
      events: events.filter((e) => Math.floor(e.timestamp / 60_000) + 1 === m),
    })),
  },
});
// We are red: participants 6-10.
const red = new Map(['p6', 'p7', 'p8', 'p9', 'p10'].map((p, i) => [p, `R${i}#NA1`]));

test('gold lead, first objectives and deaths, from our side (red here)', () => {
  const f = flowOf(game(500, [
    { type: 'CHAMPION_KILL', timestamp: 3 * 60_000, killerId: 2, victimId: 7, position: { x: 1000, y: 2000 } }, // we die first: their first blood
    { type: 'BUILDING_KILL', timestamp: 9 * 60_000, buildingType: 'TOWER_BUILDING', teamId: 100, killerId: 8 }, // blue loses a tower: ours
    { type: 'BUILDING_KILL', timestamp: 10 * 60_000, buildingType: 'TOWER_BUILDING', teamId: 200, killerId: 3 }, // not the first
    { type: 'ELITE_MONSTER_KILL', timestamp: 6 * 60_000, monsterType: 'DRAGON', killerTeamId: 100, killerId: 2 },
    { type: 'ELITE_MONSTER_KILL', timestamp: 7 * 60_000, monsterType: 'HORDE', killerTeamId: 200, killerId: 7 },
    { type: 'CHAMPION_KILL', timestamp: 12 * 60_000, killerId: 7, victimId: 1, position: { x: 5000, y: 5000 } }, // their death: not on our map
  ]), red)!;
  assert.equal(f.gold[0], 0);
  assert.equal(f.gold[10], 5 * 10 * (500 - 400)); // red earns 100 a minute more per player
  assert.deepEqual(f.firsts, { blood: 0, tower: 1, dragon: 0, grubs: 1, herald: null, baron: null });
  // Red side is mirrored across the river: our base bottom left, top lane still top lane.
  assert.deepEqual(f.deaths, [{ player: 'R1#NA1', at: 180, x: MAP - 2000, y: MAP - 1000 }]);
  // A death in red's top-lane corner stays in the top-lane corner, not bot lane.
  const top = flowOf(game(500, [{ type: 'CHAMPION_KILL', timestamp: 60_000, killerId: 2, victimId: 7, position: { x: 1000, y: 13000 } }]), red)!;
  assert.deepEqual([top.deaths[0].x < MAP / 2, top.deaths[0].y > MAP / 2], [true, true]);
  assert.equal(flowOf(game(400, []), new Map([['nobody', 'X#NA1']])), null);
});

test('summary: comebacks, throws, buckets at 15:00 and the minute lines', () => {
  const g = (lead15: number, win: number, firsts: Partial<Flow['firsts']> = {}) => ({
    gold: Array.from({ length: 25 }, (_, m) => Math.round((lead15 * m) / 15)), win,
    firsts: { blood: null, tower: null, dragon: null, grubs: null, herald: null, baron: null, ...firsts },
  });
  const short = { ...g(0, 1), gold: [0, 10, 20] }; // ended before 15:00: no lead at 15
  const games = [g(-4000, 1, { blood: 1 }), g(-3000, 0, { blood: 0 }), g(-1500, 0), g(500, 1, { blood: 1 }), g(2000, 1), g(3500, 0), g(5000, 1), short];
  const s = summarize(games);
  assert.equal(s.games, 8);
  assert.deepEqual(s.at15, { n: 7, avg: Math.round((-4000 - 3000 - 1500 + 500 + 2000 + 3500 + 5000) / 7) });
  assert.deepEqual(s.comeback, { n: 2, wins: 1 }); // -4000 won, -3000 lost
  assert.deepEqual(s.throw, { n: 2, wins: 1 }); // 3500 lost, 5000 won
  assert.deepEqual(s.buckets.map((b) => [b.n, b.wins]), [[2, 1], [1, 0], [1, 1], [1, 1], [2, 1]]);
  assert.deepEqual(s.firsts.find((x) => x.key === 'blood'), { key: 'blood', n: 3, took: 2, tookWins: 2, otherWins: 0 });
  // Wins: 4 games reach 23:00 (the short one stops at 1:00); 5 are needed for a point, so the win line is empty there.
  assert.equal(s.curve.win[20], null);
  assert.equal(s.curve.win[0], 0); // 5 wins at 0:00 (the short one too)
  assert.equal(s.curve.loss[5], null); // only 3 losses
});
