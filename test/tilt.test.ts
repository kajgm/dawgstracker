import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tilt, TILTED, type Timeline } from '../src/tilt.ts';

// A 30-minute game for participant 1. kills/deaths: minutes they happened; gold: gold earned in each minute.
const game = (kills: number[], deaths: number[], gold: (m: number) => number, mateDeaths: number[] = []): Timeline => {
  let total = 0;
  const frames = Array.from({ length: 31 }, (_, m) => {
    if (m) total += gold(m - 1);
    return { participantFrames: { 1: { totalGold: total } }, events: [] as Timeline['info']['frames'][number]['events'] };
  });
  const at = (m: number) => frames[m + 1].events; // a frame holds the minute before it
  for (const m of kills) at(m).push({ type: 'CHAMPION_KILL', timestamp: m * 60_000 + 1, killerId: 1, victimId: 7 });
  for (const m of deaths) at(m).push({ type: 'CHAMPION_KILL', timestamp: m * 60_000 + 1, killerId: 7, victimId: 1 });
  for (const m of mateDeaths) at(m).push({ type: 'CHAMPION_KILL', timestamp: m * 60_000 + 1, killerId: 7, victimId: 2, assistingParticipantIds: [8] });
  return { info: { participants: [{ participantId: 1, puuid: 'me' }, { participantId: 2, puuid: 'mate' }], frames } };
};

test('fine for 13 minutes, then dying alone with no kills or gold: tilted from there', () => {
  const t = tilt(game([2, 4, 6, 9, 11], [5, 14, 15, 16, 17, 18], (m) => (m < 13 ? 450 : 120), [5, 10]), 'me')!;
  assert.ok(t.score >= TILTED, `score ${t.score}`);
  assert.ok(t.from >= 12 && t.from <= 14, `from ${t.from}`);
  assert.deepEqual([t.kills, t.assists], [0, 0]);
  assert.ok(t.deaths >= 4);
  assert.ok(t.gpmAfter < t.gpmBefore);
});

test('a steady game, deaths shared with the team, is not tilted', () => {
  const t = tilt(game([3, 7, 11, 15, 19, 23, 27], [6, 14, 22, 28], () => 420, [4, 6, 12, 14, 20, 22, 26, 28]), 'me');
  assert.ok(!t || t.score < TILTED, `score ${t?.score}`);
});

test('starting gold is not counted as pace', () => {
  // A steady 400 gold a minute on top of 500 to start, three deaths from minute 10: gold a minute never drops.
  const tl = game([2, 4, 6], [10, 11, 12], () => 400);
  for (const f of tl.info.frames) f.participantFrames[1].totalGold += 500;
  const t = tilt(tl, 'me')!;
  assert.deepEqual([t.gpmBefore, t.gpmAfter], [400, 400]);
});

test('bad from the start is a bad game, not tilt', () => {
  assert.equal(tilt(game([], [2, 4, 6, 9, 12, 15, 18], () => 250), 'me'), null);
  assert.equal(tilt(game([2], [5], () => 400), 'nobody'), null);
});
