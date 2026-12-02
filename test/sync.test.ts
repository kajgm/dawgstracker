import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getState, isSeen, openDb, stats, timelineTodo } from '../src/db.ts';
import { syncOnce, status } from '../src/sync.ts';
import type { Participant } from '../src/extract.ts';

const p = (puuid: string, teamId: number): Participant => ({
  puuid, teamId, win: teamId === 100, championName: 'Ahri', profileIcon: 29, kills: 1, deaths: 1, assists: 1,
  totalDamageDealtToChampions: 1, goldEarned: 1, totalMinionsKilled: 1, neutralMinionsKilled: 0, visionScore: 1,
  totalDamageTaken: 1, damageDealtToObjectives: 1, damageDealtToTurrets: 1, wardsPlaced: 1, wardsKilled: 1, visionWardsBoughtInGame: 1,
});
const duo = {
  metadata: { matchId: 'NA1_1' },
  info: { queueId: 450, mapId: 12, gameStartTimestamp: 1_800_000_000_000 - 3_600_000, gameDuration: 1200, participants: [p('a', 100), p('b', 100), p('x', 200), p('y', 200)], teams: [] },
};

test('a pass fetches only shared matches once, records 404s, and moves the cursor', async (t) => {
  // Riot calls are paced 1.25 s apart; fake the clock so the test doesn't wait.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
  const urls: string[] = [];
  const posts: { embeds: { title: string }[] }[] = [];
  let second = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url === 'https://discord.test/hook') {
      posts.push(JSON.parse(String(init!.body)));
      return new Response(null, { status: 204 });
    }
    urls.push(url);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const acc = url.match(/by-riot-id\/(\w)/);
    if (acc) return json({ puuid: acc[1].toLowerCase() });
    // NA1_2: only A played it. NA1_4: a new game by the second pass.
    const more = second ? ['NA1_4'] : [];
    if (url.includes('/by-puuid/a/ids')) return json(['NA1_1', 'NA1_2', 'NA1_3', ...more]);
    if (url.includes('/by-puuid/b/ids')) return json(['NA1_1', 'NA1_3', ...more]);
    // NA1_4 is on Summoner's Rift, so its timeline is read too; Riot has none here.
    if (url.endsWith('/matches/NA1_4')) return json({ ...duo, info: { ...duo.info, queueId: 440, mapId: 11 } });
    if (url.endsWith('/matches/NA1_4/timeline')) return json({}, 404);
    if (url.endsWith('/matches/NA1_1')) return json(duo);
    if (url.endsWith('/matches/NA1_3')) return json({}, 404);
    if (url.includes('/league/v4/')) return json([]);
    throw new Error(`unexpected ${url}`);
  });
  const run = async (pass: Promise<void>) => {
    let done = false;
    pass.then(() => (done = true));
    while (!done) {
      await new Promise((r) => setImmediate(r));
      t.mock.timers.tick(1250);
    }
  };

  const db = openDb(':memory:');
  const cfg = { key: 'k', route: 'americas', players: () => ['A#NA1', 'B#NA1'], webhook: 'https://discord.test/hook' };
  await run(syncOnce(db, cfg));
  assert.equal(status.lastError, undefined);
  assert.deepEqual(urls.filter((u) => /matches\/NA1_\d$/.test(u)).map((u) => u.slice(-5)), ['NA1_1', 'NA1_3']);
  assert.equal(isSeen(db, 'NA1_3'), true); // a 404 is never asked for again
  assert.equal(isSeen(db, 'NA1_2'), false);
  assert.equal(stats(db, null).team.games, 1);
  assert.equal(getState(db, 'cursor'), String(1_800_000_000 - 86_400)); // a day of overlap
  assert.equal(getState(db, 'platform'), 'na1');
  assert.equal(posts.length, 0); // the backfill posts nothing, however recent

  urls.length = 0;
  second = true;
  await run(syncOnce(db, cfg));
  assert.deepEqual(urls.filter((u) => /matches\/NA1_\d$/.test(u)).map((u) => u.slice(-5)), ['NA1_4']);
  assert.ok(urls.filter((u) => u.includes('/ids?')).every((u) => u.includes(`startTime=${1_800_000_000 - 86_400}`)));
  assert.equal(stats(db, null).team.games, 2);
  assert.deepEqual(posts.map((p) => p.embeds[0].title), ['Victory · Ranked Flex']);
  assert.ok(urls.some((u) => u.endsWith('/matches/NA1_4/timeline')));
  assert.deepEqual(timelineTodo(db, 10), []); // no timeline is recorded, so it isn't asked for again
});
