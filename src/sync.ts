import { getState, isSeen, resetIfPlayersChanged, saveMatch, setState, type Db } from './db.ts';
import { extract, type Match } from './extract.ts';
import { riot, RiotError } from './riot.ts';

export interface SyncConfig {
  key: string;
  /** Match-v5 routing value for the players' server: americas, europe, asia or sea. */
  route: string;
  /** Riot IDs, e.g. "Name#NA1"; read every pass, since the admin page can change them. */
  players: () => string[];
}

export const status = {
  running: false,
  done: 0,
  total: 0,
  lastSync: undefined as string | undefined,
  lastError: undefined as string | undefined,
};

const DAY_S = 86_400;

/**
 * One pass: list every player's match IDs since the last pass, fetch the ones
 * at least two listed players share, and keep the all-listed teams.
 */
export async function syncOnce(db: Db, cfg: SyncConfig) {
  status.running = true;
  status.done = status.total = 0;
  const players = cfg.players();
  try {
    if (players.length < 2) throw new Error('Not syncing: add at least two players.');
    if (resetIfPlayersChanged(db, players)) console.log('player list changed: starting a full backfill');
    const passStart = Math.floor(Date.now() / 1000);
    const since = Number(getState(db, 'cursor') ?? 0);

    // PUUIDs differ per API key, so they are looked up every pass and never stored.
    const names = new Map<string, string>();
    for (const id of players) {
      const [game, tag] = id.split('#');
      const acc = await riot<{ puuid: string }>(
        cfg.route,
        `/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(game)}/${encodeURIComponent(tag)}`,
        cfg.key,
      ).catch((err) => {
        throw err instanceof RiotError && err.status === 404 ? new Error(`Riot ID not found: ${id}`) : err;
      });
      names.set(acc.puuid, id);
    }

    const counts = new Map<string, number>();
    for (const puuid of names.keys()) {
      for (let start = 0; ; start += 100) {
        const q = new URLSearchParams({ start: String(start), count: '100' });
        if (since) q.set('startTime', String(since));
        const ids = await riot<string[]>(cfg.route, `/lol/match/v5/matches/by-puuid/${puuid}/ids?${q}`, cfg.key);
        for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
        if (ids.length < 100) break;
      }
    }

    // A team needs at least two listed players, so a match only one of us played can't count.
    const todo = [...counts].filter(([id, n]) => n >= 2 && !isSeen(db, id)).map(([id]) => id);
    status.total = todo.length;
    for (const id of todo) {
      try {
        const match = await riot<Match>(cfg.route, `/lol/match/v5/matches/${id}`, cfg.key);
        saveMatch(db, id, extract(match, names));
      } catch (err) {
        if (!(err instanceof RiotError && err.status === 404)) throw err;
        saveMatch(db, id, null);
      }
      status.done++;
    }

    // A day of overlap catches games that were still in progress; seen IDs cost nothing.
    setState(db, 'cursor', String(passStart - DAY_S));
    status.lastSync = new Date().toISOString();
    status.lastError = undefined;
    if (todo.length) console.log(`sync: checked ${todo.length} shared matches`);
  } catch (err) {
    status.lastError = err instanceof Error ? err.message : String(err);
    console.error('sync failed:', status.lastError);
  } finally {
    status.running = false;
  }
}

/** Runs a pass now and every `minutes`; a request during a pass runs one more after it. */
export function startSync(db: Db, cfg: SyncConfig, minutes: number) {
  status.lastSync = getState(db, 'lastSync');
  let again = false;
  const run = async () => {
    if (status.running) return void (again = true);
    do {
      again = false;
      await syncOnce(db, cfg);
      if (status.lastSync) setState(db, 'lastSync', status.lastSync);
    } while (again);
  };
  run();
  const timer = setInterval(() => !status.running && run(), minutes * 60_000);
  return { timer, syncNow: run };
}
