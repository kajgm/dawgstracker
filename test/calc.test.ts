import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error: plain JS module shared with the page
import { rank, rolling, sessions, sessionStats, zone, SESSION_GAP } from '../public/calc.js';

const MIN = 60_000;
// [start, duration s, win]: two games 10 min apart, then one after a long break, then three back to back.
const at = (m: number, win: number) => [m * MIN, 30 * 60, win];
const games = [at(0, 0), at(40, 0), at(40 + 30 + 61, 1), at(300, 1), at(340, 1), at(380, 0)];

test('sessions split where a game starts over an hour after the last ended', () => {
  assert.deepEqual(sessions(games).map((s: unknown[]) => s.length), [2, 1, 3]);
  assert.equal(sessions([at(0, 1), [30 * MIN + SESSION_GAP, 1800, 1]]).length, 1); // exactly an hour: same session
});

test('session tallies: game of the session, after a win or loss, and session length', () => {
  const s = sessionStats(games);
  assert.deepEqual([s.sessions, s.winning, s.losing, s.even], [3, 2, 1, 0]);
  assert.deepEqual(s.byIndex.slice(0, 3), [{ n: 3, w: 2 }, { n: 2, w: 1 }, { n: 1, w: 0 }]);
  assert.deepEqual(s.after, { win: { n: 2, w: 1 }, loss: { n: 1, w: 0 }, wins2: { n: 1, w: 0 }, losses2: { n: 0, w: 0 } });
  assert.deepEqual(s.byLength.map((b: { n: number }) => b.n), [1, 5, 0, 0]); // games in sessions of 1, 2-3, 4-5, 6+
});

test('two of our teams in one Arena lobby are one game of the session, not two in a row', () => {
  // A lobby where one team won and one lost, then a win, then a lobby both teams lost, then a game.
  const s = sessionStats([at(0, 1), at(0, 0), at(20, 1), at(40, 0), at(40, 0), at(60, 1)]);
  assert.deepEqual(s.byIndex.slice(0, 4), [{ n: 2, w: 1 }, { n: 1, w: 1 }, { n: 2, w: 0 }, { n: 1, w: 1 }]);
  // The split lobby has no result to follow; the win and the lost lobby do.
  assert.deepEqual(s.after, { win: { n: 2, w: 0 }, loss: { n: 1, w: 1 }, wins2: { n: 0, w: 0 }, losses2: { n: 0, w: 0 } });
  assert.deepEqual(s.byLength.map((b: { n: number }) => b.n), [0, 0, 6, 0]); // 4 games, not 6
});

test('ranking weighs games played', () => {
  assert.ok(rank({ wins: 15, games: 20 }) > rank({ wins: 3, games: 3 }));
  assert.ok(rank({ wins: 2, games: 10 }) < rank({ wins: 0, games: 3 }));
});

test('rolling win rate and KDA', () => {
  const r = rolling([[1, 2, 1, 2], [0, 0, 3, 1], [1, 5, 0, 5]], 2);
  assert.deepEqual(r.winRate, [0.5, 0.5]);
  assert.deepEqual(r.kda, [5 / 4, 11 / 3]);
  assert.deepEqual(rolling([[1, 0, 0, 0]], 2).winRate, []);
});

test('map areas', () => {
  assert.equal(zone(0.05, 0.05), 'Our base');
  assert.equal(zone(0.95, 0.95), 'Their base');
  assert.equal(zone(0.05, 0.6), 'Top lane');
  assert.equal(zone(0.6, 0.05), 'Bot lane');
  assert.equal(zone(0.5, 0.52), 'Mid lane');
  assert.equal(zone(0.3, 0.7), 'River');
  assert.equal(zone(0.3, 0.45), 'Our jungle');
  assert.equal(zone(0.75, 0.55), 'Their jungle');
});
