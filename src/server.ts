import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createApp } from './app.ts';
import { getPlayers, openDb } from './db.ts';
import { startSync, status } from './sync.ts';

const port = Number(process.env.PORT ?? 3000);
const dataDir = resolve(process.env.DATA_DIR ?? './data');
const version = process.env.APP_VERSION ?? 'dev';
const key = process.env.RIOT_API_KEY ?? '';
// Seeds the list until the admin page saves one.
const seedPlayers = (process.env.PLAYERS ?? '').split(',').map((p) => p.trim()).filter(Boolean);

mkdirSync(dataDir, { recursive: true });
const db = openDb(join(dataDir, 'dawgs.db'));

let sync: ReturnType<typeof startSync> | undefined;
if (!key) {
  status.lastError = 'Not syncing: set RIOT_API_KEY.';
  console.warn(status.lastError);
} else {
  const cfg = { key, route: process.env.RIOT_ROUTE ?? 'americas', players: () => getPlayers(db, seedPlayers), webhook: process.env.DISCORD_WEBHOOK || undefined };
  sync = startSync(db, cfg, Math.max(1, Number(process.env.SYNC_MINUTES) || 15));
}

const server = createApp({
  db,
  publicDir: resolve(import.meta.dirname, '../public'),
  version,
  adminToken: process.env.ADMIN_TOKEN || undefined,
  seedPlayers,
  syncNow: sync?.syncNow,
});

server.listen(port, () => console.log(`dawgstracker ${version} on :${port}, ${getPlayers(db, seedPlayers).length} players`));

const stop = () => {
  clearInterval(sync?.timer);
  server.close(() => {
    db.close();
    process.exit(0);
  });
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
