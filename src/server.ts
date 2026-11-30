import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { openDb, stats } from './db.ts';
import { startSync, status } from './sync.ts';

const port = Number(process.env.PORT ?? 3000);
const dataDir = resolve(process.env.DATA_DIR ?? './data');
const publicDir = resolve(import.meta.dirname, '../public');
const version = process.env.APP_VERSION ?? 'dev';
const players = (process.env.PLAYERS ?? '').split(',').map((p) => p.trim()).filter(Boolean);
const key = process.env.RIOT_API_KEY ?? '';

const bad = players.filter((p) => !/^[^#]+#[^#]+$/.test(p));
if (bad.length) throw new Error(`PLAYERS entries must look like Name#TAG: ${bad.join(', ')}`);

mkdirSync(dataDir, { recursive: true });
const db = openDb(join(dataDir, 'dawgs.db'));

let timer: NodeJS.Timeout | undefined;
if (!key || players.length < 2) {
  status.lastError = 'Not syncing: set RIOT_API_KEY and at least two PLAYERS.';
  console.warn(status.lastError);
} else {
  timer = startSync(db, { key, route: process.env.RIOT_ROUTE ?? 'americas', players }, Number(process.env.SYNC_MINUTES ?? 15));
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const send = (code: number, type: string, body: string | Buffer) => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  };
  const json = (body: unknown) => send(200, 'application/json', JSON.stringify(body));
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain', 'Method not allowed');
    if (url.pathname === '/healthz') {
      db.prepare('SELECT 1').get();
      return send(200, 'text/plain', 'ok');
    }
    if (url.pathname === '/version.json') return json({ version });
    if (url.pathname === '/api/stats') {
      const q = url.searchParams.get('queue');
      if (q && !/^\d+$/.test(q)) return send(400, 'text/plain', 'queue must be a number');
      return json({ ...stats(db, q ? Number(q) : null), sync: status });
    }
    const file = resolve(publicDir, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(publicDir + sep) || !TYPES[extname(file)]) return send(404, 'text/plain', 'Not found');
    return send(200, TYPES[extname(file)], readFileSync(file));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return send(404, 'text/plain', 'Not found');
    console.error(err);
    return send(500, 'text/plain', 'Server error');
  }
});

server.listen(port, () => console.log(`dawgstracker ${version} on :${port}, ${players.length} players`));

const stop = () => {
  clearInterval(timer);
  server.close(() => {
    db.close();
    process.exit(0);
  });
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
