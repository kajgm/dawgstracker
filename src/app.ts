import { createServer, type IncomingMessage, type Server } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { deathMap, getPlayers, setPlayers, stats, type Db } from './db.ts';
import { status } from './sync.ts';

export interface AppOptions {
  db: Db;
  publicDir: string;
  version: string;
  /** `Authorization: Bearer <token>` may change the player list and start a sync. Unset: nobody can. */
  adminToken?: string;
  /** PLAYERS from the environment, used until the admin page saves a list. */
  seedPlayers: string[];
  /** Starts a sync pass now; absent when there is no Riot API key. */
  syncNow?: () => void;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

// Riot IDs: a game name of 3 to 16 characters, '#', a 3 to 5 character tag.
const RIOT_ID = /^[^#\p{C}]{3,16}#[\p{L}\p{N}]{3,5}$/u;
const MAX_PLAYERS = 20;

export function bearerMatches(header: string | undefined, token: string | undefined): boolean {
  if (!token || !header?.startsWith('Bearer ')) return false;
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Checks and tidies a submitted list; returns the list or the reason it was refused. */
export function parsePlayers(input: unknown): string[] | string {
  if (!Array.isArray(input) || input.some((p) => typeof p !== 'string')) return 'players must be a list of Riot IDs';
  const list = input.map((p: string) => p.trim()).filter(Boolean);
  const bad = list.filter((p) => !RIOT_ID.test(p));
  if (bad.length) return `Not a Riot ID (Name#TAG): ${bad.join(', ')}`;
  const seen = new Set<string>();
  const dupes = list.filter((p) => seen.has(p.toLowerCase()) || !seen.add(p.toLowerCase()));
  if (dupes.length) return `Listed twice: ${dupes.join(', ')}`;
  if (list.length < 2) return 'A team needs at least two players';
  if (list.length > MAX_PLAYERS) return `At most ${MAX_PLAYERS} players`;
  return list;
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16_384) throw Object.assign(new Error('Body too large'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Body must be JSON'), { status: 400 });
  }
}

export function createApp(opts: AppOptions): Server {
  const { db, publicDir } = opts;
  const players = () => getPlayers(db, opts.seedPlayers);

  return createServer(async (req, res) => {
    const send = (code: number, type: string, body: string | Buffer) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
      res.end(body);
    };
    const json = (body: unknown, code = 200) => send(code, 'application/json', JSON.stringify(body));
    const error = (code: number, message: string) => json({ error: message }, code);
    // A target like //x:y/ doesn't parse; thrown here it would reject the listener and end the process.
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      return send(400, 'text/plain', 'Bad request');
    }
    const route = `${req.method} ${url.pathname}`;
    try {
      if (url.pathname.startsWith('/api/admin/')) {
        if (!opts.adminToken) return error(403, 'The admin page is off: set ADMIN_TOKEN on the server.');
        if (!bearerMatches(req.headers.authorization, opts.adminToken)) return error(401, 'Wrong admin key.');
        if (route === 'GET /api/admin/players') return json({ players: players(), sync: status, canSync: !!opts.syncNow });
        if (route === 'PUT /api/admin/players') {
          const list = parsePlayers(((await readJson(req)) as { players?: unknown })?.players);
          if (typeof list === 'string') return error(400, list);
          setPlayers(db, list);
          opts.syncNow?.(); // the new list resets the data and backfills
          return json({ players: list, sync: status, canSync: !!opts.syncNow });
        }
        if (route === 'POST /api/admin/sync') {
          if (!opts.syncNow) return error(409, 'Syncing is off: set RIOT_API_KEY on the server.');
          opts.syncNow();
          return json({ sync: status, canSync: true }, 202);
        }
        return error(404, 'Not found');
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain', 'Method not allowed');
      if (url.pathname === '/healthz') {
        db.prepare('SELECT 1').get();
        return send(200, 'text/plain', 'ok');
      }
      if (url.pathname === '/version.json') return json({ version: opts.version });
      if (url.pathname === '/api/stats') {
        const q = url.searchParams.get('queue');
        if (q && !/^\d+$/.test(q)) return send(400, 'text/plain', 'queue must be a number');
        return json({ ...stats(db, q ? Number(q) : null), sync: status });
      }
      // The death map is only fetched when its tab opens, so the minute refresh doesn't carry it.
      if (url.pathname === '/api/deaths') {
        const q = url.searchParams.get('queue');
        if (q && !/^\d+$/.test(q)) return send(400, 'text/plain', 'queue must be a number');
        return json(deathMap(db, q ? Number(q) : null));
      }
      const page = url.pathname === '/' ? '/index.html' : url.pathname === '/admin' ? '/admin.html' : url.pathname;
      const file = resolve(publicDir, '.' + page);
      if (!file.startsWith(publicDir + sep) || !TYPES[extname(file)]) return send(404, 'text/plain', 'Not found');
      return send(200, TYPES[extname(file)], readFileSync(file));
    } catch (err) {
      const e = err as NodeJS.ErrnoException & { status?: number };
      if (e.code === 'ENOENT') return send(404, 'text/plain', 'Not found');
      if (e.status) return error(e.status, e.message);
      console.error(err);
      return send(500, 'text/plain', 'Server error');
    }
  });
}
