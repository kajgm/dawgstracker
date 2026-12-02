import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jungle } from '../src/jungle.ts';
import type { Timeline } from '../src/tilt.ts';

// Blue (1-5) is ours: 1 top, 2 jungle, 3 mid, 4 bot, 5 support. Red 7 is their jungler (most camps).
const TOP = { x: 1500, y: 11000 }, MID = { x: 7400, y: 7400 }, BOT = { x: 11000, y: 1500 }, JG_HOME = { x: 4000, y: 7000 };
type Ev = Timeline['info']['frames'][number]['events'][number];
function game(ourJg: (m: number) => { x: number; y: number }, theirJg: (m: number) => { x: number; y: number }, events: Ev[] = []): Timeline {
  const frames = Array.from({ length: 21 }, (_, m) => {
    const pos: Record<number, { x: number; y: number }> = { 1: TOP, 2: ourJg(m), 3: MID, 4: BOT, 5: BOT, 6: TOP, 7: theirJg(m), 8: MID, 9: BOT, 10: BOT };
    const participantFrames = Object.fromEntries(Object.entries(pos).map(([id, position]) => [id, { totalGold: 0, position, jungleMinionsKilled: id === '7' || id === '2' ? 40 : 0 }]));
    return { participantFrames, events: events.filter((e) => Math.floor(e.timestamp / 60_000) + 1 === m) };
  });
  return { info: { participants: Array.from({ length: 10 }, (_, i) => ({ participantId: i + 1, puuid: `p${i + 1}` })), frames } };
}
const ours = [['Top#1', 'TOP'], ['Jg#1', 'JUNGLE'], ['Mid#1', 'MIDDLE'], ['Bot#1', 'BOTTOM'], ['Sup#1', 'UTILITY']]
  .map(([player, role], i) => ({ player, role, puuid: `p${i + 1}` }));

test('jungle presence and ganks per lane, and where our jungler spent laning phase', () => {
  // Ours visits top at 3-5 and bot at 9-10; theirs camps top at 6-8 and kills our top laner at 7:30; ours helps bot kill at 9:30.
  const ourJg = (m: number) => (m >= 3 && m <= 5 ? TOP : m >= 9 && m <= 10 ? BOT : JG_HOME);
  const theirJg = (m: number) => (m >= 6 && m <= 8 ? TOP : { x: 10000, y: 8000 });
  const j = jungle(game(ourJg, theirJg, [
    { type: 'CHAMPION_KILL', timestamp: 7.5 * 60_000, killerId: 7, victimId: 1, assistingParticipantIds: [6] },
    { type: 'CHAMPION_KILL', timestamp: 9.5 * 60_000, killerId: 4, victimId: 9, assistingParticipantIds: [2, 5] },
    { type: 'CHAMPION_KILL', timestamp: 16 * 60_000, killerId: 7, victimId: 3 }, // after laning phase: not counted
  ]), ours);
  const top = j.get('Top#1')!;
  assert.equal(top.samples, 13); // minutes 2 to 14
  assert.deepEqual([top.allyNear, top.enemyNear, top.ganked, top.gankKills], [3, 3, 1, 0]);
  assert.deepEqual([j.get('Bot#1')!.gankKills, j.get('Sup#1')!.gankKills, j.get('Mid#1')!.ganked], [1, 1, 0]);
  const jg = j.get('Jg#1')!;
  assert.deepEqual([jg.top, jg.mid, jg.bot, jg.gankKills, jg.allyNear], [3, 0, 2, 1, null]);
});

test('no jungler of ours: ally presence is unknown, not zero', () => {
  const j = jungle(game(() => JG_HOME, () => JG_HOME), ours.map((o) => (o.role === 'JUNGLE' ? { ...o, role: 'MIDDLE' } : o)));
  assert.equal(j.get('Top#1')!.allyNear, null);
  assert.equal(j.get('Top#1')!.enemyNear, 0);
});
