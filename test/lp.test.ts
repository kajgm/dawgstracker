import { test } from 'node:test';
import assert from 'node:assert/strict';
import { credit, isTeamLadder, ladder } from '../src/lp.ts';

test('ladder counts LP across divisions and tiers', () => {
  assert.equal(ladder({ tier: 'IRON', rank: 'IV', leaguePoints: 0 }), 0);
  assert.equal(ladder({ tier: 'GOLD', rank: 'II', leaguePoints: 40 }), 3 * 400 + 200 + 40);
  // Promoting from Diamond I 99 LP to Master 0 LP is one step up.
  assert.equal(ladder({ tier: 'MASTER', rank: 'I', leaguePoints: 0 })! - ladder({ tier: 'DIAMOND', rank: 'I', leaguePoints: 99 })!, 1);
  assert.equal(ladder({ tier: 'CHALLENGER', rank: 'I', leaguePoints: 900 }), 7 * 400 + 900);
  assert.equal(ladder({ tier: 'UNKNOWN', rank: 'I', leaguePoints: 0 }), null);
});

test('only team ladders count', () => {
  assert.equal(isTeamLadder('RANKED_FLEX_SR'), true);
  assert.equal(isTeamLadder('RANKED_SOLO_5x5'), false);
  assert.equal(isTeamLadder('RANKED_TFT_DOUBLE_UP'), false);
});

test('LP is credited only when every game in between was a 5-stack game', () => {
  const prev = { at: 0, ladder: 1000, games: 10 };
  const at = (min: number, ladder: number, games: number) => ({ at: min * 60_000, ladder, games });
  assert.deepEqual(credit(undefined, prev, 0), { gain: null, keep: true }); // first reading
  assert.deepEqual(credit(prev, at(15, 1000, 10), 0), { gain: null, keep: true }); // no games
  assert.deepEqual(credit(prev, at(15, 1022, 11), 1), { gain: 22, keep: true });
  assert.deepEqual(credit(prev, at(15, 990, 12), 2), { gain: -10, keep: true }); // promotions and losses net out
  // A game we haven't fetched yet: hold the old reading and try again next pass.
  assert.deepEqual(credit(prev, at(15, 1022, 11), 0), { gain: null, keep: false });
  // Still unmatched two hours on (a game without the full stack): drop the gap.
  assert.deepEqual(credit(prev, at(120, 1022, 11), 0), { gain: null, keep: true });
  assert.deepEqual(credit(prev, at(15, 0, 0), 0), { gain: null, keep: true }); // new season
});
