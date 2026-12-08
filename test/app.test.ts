import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { createApp, parsePlayers, type AppOptions } from '../src/app.ts';
import { getPlayers, openDb } from '../src/db.ts';

async function serve(opts: Partial<AppOptions>) {
  const db = openDb(':memory:');
  const app = createApp({ db, publicDir: resolve(import.meta.dirname, '../public'), version: 'test', seedPlayers: ['A One#NA1', 'B Two#NA1'], ...opts });
  await new Promise<void>((r) => app.listen(0, r));
  const { port } = app.address() as { port: number };
  const call = (method: string, path: string, body?: unknown, token = 'secret-token') =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  // fetch keeps connections alive; drop them so close() returns.
  return { db, port, call, close: () => new Promise((r) => { app.close(r); app.closeAllConnections(); }) };
}

test('parsePlayers accepts Riot IDs and refuses the rest', () => {
  assert.deepEqual(parsePlayers([' Kaj#NA1 ', 'Rex Dog#1234', '']), ['Kaj#NA1', 'Rex Dog#1234']);
  assert.match(parsePlayers(['Kaj#NA1', 'nohash']) as string, /Not a Riot ID.*nohash/);
  assert.match(parsePlayers(['Kaj#NA1', 'kaj#na1']) as string, /Listed twice/);
  assert.match(parsePlayers(['Kaj#NA1']) as string, /at least two/);
  assert.match(parsePlayers('Kaj#NA1') as string, /list/);
});

test('admin API is off without ADMIN_TOKEN', async () => {
  const s = await serve({});
  assert.equal((await s.call('GET', '/api/admin/players')).status, 403);
  await s.close();
});

test('admin API needs the right key, then edits the list and starts a sync', async () => {
  let syncs = 0;
  const s = await serve({ adminToken: 'secret-token', syncNow: () => void syncs++ });
  assert.equal((await s.call('GET', '/api/admin/players', undefined, 'wrong')).status, 401);
  assert.equal((await s.call('GET', '/api/admin/players', undefined, '')).status, 401);

  const got = await (await s.call('GET', '/api/admin/players')).json();
  assert.deepEqual(got.players, ['A One#NA1', 'B Two#NA1']); // the PLAYERS seed

  const bad = await s.call('PUT', '/api/admin/players', { players: ['Kaj#NA1'] });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /at least two/);
  assert.equal(syncs, 0);

  const ok = await s.call('PUT', '/api/admin/players', { players: ['Kaj#NA1', 'Rex#NA1', 'Bob#EUW'] });
  assert.equal(ok.status, 200);
  assert.deepEqual(getPlayers(s.db, []), ['Kaj#NA1', 'Rex#NA1', 'Bob#EUW']);
  assert.equal(syncs, 1);

  assert.equal((await s.call('POST', '/api/admin/sync')).status, 202);
  assert.equal(syncs, 2);
  assert.equal((await s.call('PUT', '/api/admin/players', 'not json{')).status, 400);
  await s.close();
});

test('refresh says why when there is no Riot key', async () => {
  const s = await serve({ adminToken: 'secret-token' });
  const r = await s.call('POST', '/api/admin/sync');
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /RIOT_API_KEY/);
  await s.close();
});

test('public pages and stats still serve, writes outside admin are refused', async () => {
  const s = await serve({});
  assert.equal((await s.call('GET', '/api/stats')).status, 200);
  assert.equal((await s.call('GET', '/admin')).status, 200);
  assert.equal((await s.call('GET', '/api/deaths?queue=440')).status, 200);
  assert.equal((await s.call('GET', '/api/deaths?queue=x')).status, 400);
  assert.equal((await s.call('POST', '/api/stats')).status, 405);
  assert.equal((await s.call('GET', '/..%2fsrc%2fapp.ts')).status, 404);
  await s.close();
});

test('a malformed request target gets 400 and the server stays up', async () => {
  const s = await serve({});
  const { connect } = await import('node:net');
  for (const target of ['//x:y/', '//']) {
    const reply = await new Promise<string>((done) => {
      let out = '';
      const sock = connect(s.port, '127.0.0.1', () => sock.end(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`));
      sock.on('data', (d) => (out += d)).on('close', () => done(out));
    });
    assert.match(reply, /^HTTP\/1\.1 400/);
  }
  assert.equal((await s.call('GET', '/healthz')).status, 200);
  await s.close();
});
