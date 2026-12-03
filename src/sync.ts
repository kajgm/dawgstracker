import { getState, isSeen, mvpNorms, resetIfPlayersChanged, saveGain, saveMatch, rolesIn, saveTimeline, setState, stackedRanked, tiltedIn, timelineTodo, type Db } from './db.ts';
import { credit, LADDER_QUEUE, ladder, type LeagueEntry, type Reading } from './lp.ts';
import { extract, type Extracted, type Match } from './extract.ts';
import { riot, RiotError } from './riot.ts';
import { postGames } from './discord.ts';
import { tilt, type Timeline } from './tilt.ts';
import { jungle } from './jungle.ts';
import { flowOf } from './flow.ts';

export interface SyncConfig {
  key: string;
  /** Match-v5 routing value for the players' server: americas, europe, asia or sea. */
  route: string;
  /** Riot IDs, e.g. "Name#NA1"; read every pass, since the admin page can change them. */
  players: () => string[];
  /** Discord webhook URL; each new team game is posted there. */
  webhook?: string;
}

export const status = {
  running: false,
  done: 0,
  total: 0,
  lastSync: undefined as string | undefined,
  lastError: undefined as string | undefined,
  /** SYNC_MINUTES, for the page's tooltip; unset when not syncing. */
  minutes: undefined as number | undefined,
};

const DAY_S = 86_400;
// About 4 minutes of Riot calls; a backfill of every game's timeline takes a few passes, newest first.
const TIMELINES_PER_PASS = 200;

/**
 * One pass: list every player's match IDs since the last pass, fetch the ones
 * at least two listed players share, and keep the all-listed teams.
 */
export async function syncOnce(db: Db, cfg: SyncConfig) {
  status.running = true;
  status.done = status.total = 0;
  const players = cfg.players();
  const fresh: { id: string; ex: Extracted }[] = [];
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
        const ex = extract(match, names);
        saveMatch(db, id, ex);
        // Only games that ended in the last day, and none on a backfill (first pass or a new player list).
        if (ex && since && ex.start + ex.duration * 1000 > Date.now() - DAY_S * 1000) fresh.push({ id, ex });
      } catch (err) {
        if (!(err instanceof RiotError && err.status === 404)) throw err;
        saveMatch(db, id, null);
      }
      status.done++;
    }

    // Tilt is a bonus like LP: a failed read is logged, and the next pass carries on from where this one stopped.
    await readTimelines(db, cfg, names).catch((err) => console.error('timeline read failed:', err instanceof Error ? err.message : err));

    // Rank lookups go to the players' platform (na1, euw1...), which every match ID starts with.
    const anyId = counts.keys().next().value;
    if (anyId) setState(db, 'platform', anyId.split('_')[0].toLowerCase());
    const platform = getState(db, 'platform');
    if (platform) {
      // LP is a bonus: a failed lookup is logged and the pass still counts.
      await readLadders(db, cfg, platform, names).catch((err) => console.error('rank lookup failed:', err instanceof Error ? err.message : err));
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
    // Also after a failed pass: the games it saved are seen now and won't come round again.
    if (cfg.webhook && fresh.length) await postGames(cfg.webhook, fresh.map(({ id, ex }) => ({ ex, tilted: tiltedIn(db, id) })), mvpNorms(db));
    status.running = false;
  }
}

/** Scores tilt, jungle presence and the game's flow for Summoner's Rift games not read yet, from their timelines. */
async function readTimelines(db: Db, cfg: SyncConfig, names: Map<string, string>) {
  const puuidOf = new Map([...names].map(([puuid, player]) => [player, puuid]));
  const ids = timelineTodo(db, TIMELINES_PER_PASS);
  status.total += ids.length;
  for (const id of ids) {
    let tl: Timeline | null = null;
    try {
      tl = await riot<Timeline>(cfg.route, `/lol/match/v5/matches/${id}/timeline`, cfg.key);
    } catch (err) {
      if (!(err instanceof RiotError && err.status === 404)) throw err;
    }
    if (!tl) {
      saveTimeline(db, id, null);
    } else {
      const ours = rolesIn(db, id).flatMap((r) => (puuidOf.has(r.player) ? [{ ...r, puuid: puuidOf.get(r.player)! }] : []));
      const jg = jungle(tl, ours);
      saveTimeline(db, id, (player) => ({
        tilt: puuidOf.has(player) ? tilt(tl!, puuidOf.get(player)!) : null,
        jungle: jg.get(player) ?? null,
      }), flowOf(tl, new Map(ours.map((o) => [o.puuid, o.player]))));
    }
    status.done++;
  }
}

/** Reads every player's team-queue ranks and credits LP changes that came only from our 5-stack games. */
async function readLadders(db: Db, cfg: SyncConfig, platform: string, names: Map<string, string>) {
  const at = Date.now(); // one time for the whole pass, so the chart gets one point per pass
  for (const [puuid, player] of names) {
    const entries = await riot<LeagueEntry[]>(platform, `/lol/league/v4/entries/by-puuid/${puuid}`, cfg.key);
    for (const e of entries) {
      const queue = LADDER_QUEUE[e.queueType];
      const lad = ladder(e);
      if (queue == null || lad == null) continue;
      const key = `rank:${player}|${e.queueType}`;
      const prevRaw = getState(db, key);
      const prev = prevRaw ? (JSON.parse(prevRaw) as Reading) : undefined;
      const cur: Reading = { at, ladder: lad, games: e.wins + e.losses };
      const { gain, keep } = credit(prev, cur, prev ? stackedRanked(db, player, queue, prev.at, at) : 0);
      if (gain != null) saveGain(db, player, e.queueType, at, gain);
      if (keep) setState(db, key, JSON.stringify(cur));
    }
  }
}

/** Runs a pass now and every `minutes`; a request during a pass runs one more after it. */
export function startSync(db: Db, cfg: SyncConfig, minutes: number) {
  status.lastSync = getState(db, 'lastSync');
  status.minutes = minutes;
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
