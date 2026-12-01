import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gameEmbeds } from '../src/discord.ts';
import type { Extracted, StatRow } from '../src/extract.ts';

const row = (player: string, champion: string, kills: number, deaths: number, assists: number) =>
  ({ player, team: '100', champion, role: null, kills, deaths, assists }) as StatRow;

test('a game embed names the result, mode, MVP and most deaths', () => {
  const ex = {
    queueId: 440, mapId: 11, start: 1_800_000_000_000, duration: 1925, foes: [],
    teams: [{ team: '100', win: 1, placement: null, kills: 20, deaths: 12, assists: 30, damage: 0, gold: 0, towers: 9, dragons: 3, barons: 1 }],
    rows: [row('Kaj#NA1', 'Ahri', 8, 1, 6), row('Mr_Feeder#NA1', 'Yasuo', 2, 9, 1), row('Rex#NA1', 'Thresh', 0, 2, 20)],
  } as Extracted;
  const [e] = gameEmbeds(ex);
  assert.equal(e.title, 'Victory · Ranked Flex');
  assert.equal(e.color, 0x3ba55d);
  assert.match(e.description, /\*\*Kaj\*\* Ahri 8\/1\/6/);
  assert.match(e.description, /Mr\\_Feeder/); // markdown escaped
  assert.deepEqual(e.fields.map((f) => f.value), ['Kaj, 14.0 KDA', 'Mr\\_Feeder, 9']);
  assert.equal(e.footer.text, '32:05 · team 20/12/30');
  assert.equal(e.timestamp, new Date(1_800_000_000_000 + 1925_000).toISOString());
});

test('arena shows the placement', () => {
  const ex = {
    queueId: 1700, mapId: 30, start: 0, duration: 900, foes: [], rows: [{ ...row('A#NA1', 'Ahri', 0, 0, 0), team: 's1' }],
    teams: [{ team: 's1', win: 0, placement: 5, kills: 0, deaths: 0, assists: 0, damage: 0, gold: 0, towers: null, dragons: null, barons: null }],
  } as Extracted;
  const [e] = gameEmbeds(ex);
  assert.equal(e.title, '#5 place · Arena');
  assert.equal(e.fields.length, 1); // nobody died: no "most deaths"
});
