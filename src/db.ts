import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ARENA_MAP, mvpOf, roleNorms, type Extracted, type StatRow } from './extract.ts';
import { TILTED, type Tilt } from './tilt.ts';
import type { Jungle } from './jungle.ts';
import { MAP, summarize, type Flow } from './flow.ts';

const SCHEMA = `
  -- Owner settings (the player list); never dropped with the synced data.
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  -- Every match looked at, so it is never fetched twice. qualifies = 0: no all-listed team.
  CREATE TABLE IF NOT EXISTS seen (match_id TEXT PRIMARY KEY, qualifies INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS matches (
    id       TEXT PRIMARY KEY,
    queue_id INTEGER NOT NULL,
    map_id   INTEGER NOT NULL,
    start    INTEGER NOT NULL,   -- epoch ms
    duration INTEGER NOT NULL    -- seconds
  );
  -- One row per all-listed team in a match (Arena can have several teams of ours).
  CREATE TABLE IF NOT EXISTS teams (
    match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    team     TEXT NOT NULL,
    win      INTEGER NOT NULL,
    placement INTEGER,
    kills INTEGER, deaths INTEGER, assists INTEGER, damage INTEGER, gold INTEGER,
    towers INTEGER, dragons INTEGER, barons INTEGER,
    PRIMARY KEY (match_id, team)
  );
  CREATE TABLE IF NOT EXISTS stats (
    match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    player   TEXT NOT NULL,      -- Riot ID as listed in PLAYERS
    team     TEXT NOT NULL,
    champion TEXT NOT NULL,
    role     TEXT,               -- TOP, JUNGLE, MIDDLE, BOTTOM, UTILITY; null outside Summoner's Rift
    icon     INTEGER,            -- summoner icon at the time of the game
    kills INTEGER, deaths INTEGER, assists INTEGER, damage INTEGER, gold INTEGER, cs INTEGER, vision INTEGER,
    taken INTEGER, obj_damage INTEGER, tower_damage INTEGER,
    wards_placed INTEGER, wards_killed INTEGER, control_wards INTEGER,
    PRIMARY KEY (match_id, player)
  );
  -- The champions each of our teams played against.
  CREATE TABLE IF NOT EXISTS foes (
    match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    team     TEXT NOT NULL,      -- our team they faced
    champion TEXT NOT NULL,
    role     TEXT
  );
  CREATE INDEX IF NOT EXISTS foes_match ON foes(match_id, team);
  CREATE INDEX IF NOT EXISTS matches_start ON matches(start);
  -- LP a player gained or lost over 5-stack ranked games, credited at the sync pass that saw it.
  CREATE TABLE IF NOT EXISTS lp (player TEXT NOT NULL, queue_type TEXT NOT NULL, at INTEGER NOT NULL, gain INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS lp_at ON lp(at);
  -- Tilt from each Summoner's Rift game's timeline (see tilt.ts): a row per player of ours once it's read.
  -- score 0: no stretch qualified; null: Riot had no timeline. The rest describe the worst stretch.
  CREATE TABLE IF NOT EXISTS tilt (
    match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    player   TEXT NOT NULL,
    score REAL, from_min INTEGER, to_min INTEGER, kills INTEGER, deaths INTEGER, assists INTEGER, gpm_before INTEGER, gpm_after INTEGER,
    PRIMARY KEY (match_id, player)
  );
  -- Jungle presence in laning phase, from the same timelines (see jungle.ts). Written with the tilt rows.
  -- Laners: minutes sampled, minutes each jungler was near, ganks. Our jungler: minutes by each lane, kills it was in on.
  CREATE TABLE IF NOT EXISTS jungle (
    match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    player   TEXT NOT NULL,
    samples INTEGER, ally_near INTEGER, enemy_near INTEGER, ganked INTEGER, gank_kills INTEGER, top INTEGER, mid INTEGER, bot INTEGER,
    PRIMARY KEY (match_id, player)
  );
  -- How the game went, from the same timelines (see flow.ts): our gold lead each minute (a JSON array) and who took each
  -- first objective (1 us, 0 them, null nobody). Its row marks a game's timeline as read; gold is null when Riot had none.
  CREATE TABLE IF NOT EXISTS flow (
    match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    team     TEXT NOT NULL,
    gold TEXT, first_blood INTEGER, first_tower INTEGER, first_dragon INTEGER, first_grubs INTEGER, first_herald INTEGER, first_baron INTEGER,
    PRIMARY KEY (match_id, team)
  );
  -- Where our players died, seconds in, turned so our base is bottom left.
  CREATE TABLE IF NOT EXISTS deaths (
    match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    player TEXT NOT NULL, at INTEGER NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS deaths_match ON deaths(match_id);
`;

// Bump when SCHEMA changes. The match data is only a copy of Riot's, so an
// old one is dropped and re-synced instead of migrated.
const SCHEMA_VERSION = 4;
// From this version on, lp and state keep their shape, so a bump keeps the LP history Riot can't give back.
const LP_KEPT_FROM = 3;

/** Columns each player has a share of their team's total in. */
const SHARES = ['kills', 'damage', 'taken', 'gold', 'cs', 'obj_damage', 'tower_damage', 'wards_placed', 'wards_killed', 'control_wards', 'vision'];
/** Best-first order for win rates: 5 wins and 5 losses added, so 3-0 doesn't outrank 15-5 (same rule as rank() in public/calc.js). */
const rank = (wins = 'wins', games = 'games') => `(${wins} + 5.0) / (${games} + 10)`;

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  const { user_version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (user_version !== SCHEMA_VERSION) {
    db.exec('DROP TABLE IF EXISTS deaths; DROP TABLE IF EXISTS flow; DROP TABLE IF EXISTS jungle; DROP TABLE IF EXISTS tilt; DROP TABLE IF EXISTS foes; DROP TABLE IF EXISTS stats; DROP TABLE IF EXISTS teams; DROP TABLE IF EXISTS matches; DROP TABLE IF EXISTS seen;');
    // Clearing the cursor makes the next pass backfill every match again.
    if (user_version >= LP_KEPT_FROM) db.exec("DELETE FROM state WHERE key = 'cursor'");
    else db.exec('DROP TABLE IF EXISTS lp; DROP TABLE IF EXISTS state;');
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }
  db.exec(SCHEMA);
  // Once: red-side deaths stored before this fix were turned 180° (MAP - x, MAP - y), which swaps top lane with bot lane; the
  // mirror they should have had is (MAP - y, MAP - x), which is the stored x and y swapped. The flag is in settings, which
  // nothing wipes, so deaths read after the fix are never swapped back.
  if (!db.prepare("SELECT 1 FROM settings WHERE key = 'deaths_mirrored'").get()) {
    db.exec(`BEGIN IMMEDIATE;
      UPDATE deaths SET x = y, y = x WHERE match_id IN (SELECT match_id FROM teams WHERE team = '200');
      INSERT INTO settings (key, value) VALUES ('deaths_mirrored', '1');
      COMMIT;`);
  }
  return db;
}

/**
 * Writes today's consistent copy to <dir>/dawgs-YYYY-MM-DD.db if it is missing
 * and keeps the newest `keep`. VACUUM INTO is safe while the sync is writing.
 */
export function backup(db: Db, dir: string, keep = 14, today = new Date()): string | undefined {
  mkdirSync(dir, { recursive: true });
  const name = `dawgs-${today.toISOString().slice(0, 10)}.db`;
  const files = readdirSync(dir).filter((f) => /^dawgs-\d{4}-\d{2}-\d{2}\.db$/.test(f));
  let made: string | undefined;
  if (!files.includes(name)) {
    const target = join(dir, name);
    db.prepare('VACUUM INTO ?').run(target);
    files.push(name);
    made = target;
  }
  files.sort().slice(0, Math.max(0, files.length - keep)).forEach((f) => rmSync(join(dir, f)));
  return made;
}

export function getState(db: Db, key: string): string | undefined {
  return (db.prepare('SELECT value FROM state WHERE key = ?').get(key) as { value: string } | undefined)?.value;
}

export function setState(db: Db, key: string, value: string) {
  db.prepare('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

/** The admin page's list, or the PLAYERS seed until it has saved one. */
export function getPlayers(db: Db, seed: string[]): string[] {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'players'").get() as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as string[]) : seed;
}

export function setPlayers(db: Db, players: string[]) {
  db.prepare("INSERT INTO settings (key, value) VALUES ('players', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify(players));
}

export function isSeen(db: Db, matchId: string): boolean {
  return !!db.prepare('SELECT 1 FROM seen WHERE match_id = ?').get(matchId);
}

/** The player list decides what qualifies, so a new list starts from scratch. */
export function resetIfPlayersChanged(db: Db, players: string[]): boolean {
  // Case counts: stats are stored under the ID as written, so a case-only edit must re-sync too.
  const key = [...players].sort().join(',');
  if (getState(db, 'players') === key) return false;
  db.exec('DELETE FROM lp; DELETE FROM stats; DELETE FROM teams; DELETE FROM matches; DELETE FROM seen; DELETE FROM state;');
  setState(db, 'players', key);
  return true;
}

/** Our 5-stack games in one ranked queue a player finished in (from, to]. */
export function stackedRanked(db: Db, player: string, queue: number, from: number, to: number): number {
  return (db.prepare(`SELECT COUNT(*) n FROM stats s JOIN matches m ON m.id = s.match_id
    WHERE s.player = ? AND m.queue_id = ? AND m.start + m.duration * 1000 > ? AND m.start + m.duration * 1000 <= ?`)
    .get(player, queue, from, to) as { n: number }).n;
}

export function saveGain(db: Db, player: string, queueType: string, at: number, gain: number) {
  db.prepare('INSERT INTO lp (player, queue_type, at, gain) VALUES (?, ?, ?, ?)').run(player, queueType, at, gain);
}

export function saveMatch(db: Db, matchId: string, ex: Extracted | null) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('INSERT OR REPLACE INTO seen (match_id, qualifies) VALUES (?, ?)').run(matchId, ex ? 1 : 0);
    if (ex) {
      db.prepare('INSERT OR REPLACE INTO matches (id, queue_id, map_id, start, duration) VALUES (?, ?, ?, ?, ?)')
        .run(matchId, ex.queueId, ex.mapId, ex.start, ex.duration);
      const team = db.prepare(`INSERT INTO teams (match_id, team, win, placement, kills, deaths, assists, damage, gold, towers, dragons, barons)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const t of ex.teams) {
        team.run(matchId, t.team, t.win, t.placement, t.kills, t.deaths, t.assists, t.damage, t.gold, t.towers, t.dragons, t.barons);
      }
      const stat = db.prepare(`INSERT INTO stats (match_id, player, team, champion, role, icon, kills, deaths, assists, damage, gold, cs, vision,
          taken, obj_damage, tower_damage, wards_placed, wards_killed, control_wards)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      const foe = db.prepare('INSERT INTO foes (match_id, team, champion, role) VALUES (?, ?, ?, ?)');
      for (const f of ex.foes) foe.run(matchId, f.team, f.champion, f.role);
      for (const r of ex.rows) {
        stat.run(matchId, r.player, r.team, r.champion, r.role, r.icon, r.kills, r.deaths, r.assists, r.damage, r.gold, r.cs, r.vision,
          r.taken, r.objDamage, r.towerDamage, r.wardsPlaced, r.wardsKilled, r.controlWards);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Summoner's Rift games whose timeline hasn't been read yet, newest first. A flow row marks one read, so games read
 * before flow existed are read once more. */
export function timelineTodo(db: Db, limit: number): string[] {
  return (db.prepare(`SELECT id FROM matches m WHERE map_id = 11 AND NOT EXISTS (SELECT 1 FROM flow f WHERE f.match_id = m.id)
    ORDER BY start DESC LIMIT ?`).all(limit) as { id: string }[]).map((r) => r.id);
}

/** Our players in a game and their roles. */
export function rolesIn(db: Db, matchId: string) {
  return db.prepare('SELECT player, role FROM stats WHERE match_id = ?').all(matchId) as { player: string; role: string | null }[];
}

/** What a timeline gave: a row for each player of ours, the game's flow and our deaths. read is null when Riot had no
 * timeline (tilt score and gold left null). */
export function saveTimeline(db: Db, matchId: string, read: ((player: string) => { tilt: Tilt | null; jungle: Jungle | null }) | null,
  flow: Flow | null = null) {
  const ins = db.prepare(`INSERT OR REPLACE INTO tilt (match_id, player, score, from_min, to_min, kills, deaths, assists, gpm_before, gpm_after)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const jg = db.prepare(`INSERT OR REPLACE INTO jungle (match_id, player, samples, ally_near, enemy_near, ganked, gank_kills, top, mid, bot)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const { player } of rolesIn(db, matchId)) {
      const r = read?.(player);
      const j = r?.jungle;
      if (j) jg.run(matchId, player, j.samples, j.allyNear, j.enemyNear, j.ganked, j.gankKills, j.top, j.mid, j.bot);
      const t = r?.tilt ?? null;
      ins.run(matchId, player, read ? (t?.score ?? 0) : null, t?.from ?? null, t?.to ?? null, t?.kills ?? null, t?.deaths ?? null,
        t?.assists ?? null, t?.gpmBefore ?? null, t?.gpmAfter ?? null);
    }
    // Summoner's Rift has one team of ours a game.
    const { team } = db.prepare('SELECT team FROM teams WHERE match_id = ?').get(matchId) as { team: string };
    const f = flow?.firsts;
    db.prepare(`INSERT OR REPLACE INTO flow (match_id, team, gold, first_blood, first_tower, first_dragon, first_grubs, first_herald, first_baron)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(matchId, team, flow ? JSON.stringify(flow.gold) : null,
      f?.blood ?? null, f?.tower ?? null, f?.dragon ?? null, f?.grubs ?? null, f?.herald ?? null, f?.baron ?? null);
    db.prepare('DELETE FROM deaths WHERE match_id = ?').run(matchId);
    const death = db.prepare('INSERT INTO deaths (match_id, player, at, x, y) VALUES (?, ?, ?, ?, ?)');
    for (const d of flow?.deaths ?? []) death.run(matchId, d.player, d.at, d.x, d.y);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Who tilted in a game, worst first, for the Discord post. */
export function tiltedIn(db: Db, matchId: string) {
  return db.prepare(`SELECT player, from_min, to_min, kills, deaths, assists FROM tilt WHERE match_id = ? AND score >= ? ORDER BY score DESC`)
    .all(matchId, TILTED) as { player: string; from_min: number; to_min: number; kills: number; deaths: number; assists: number }[];
}

// The death map: deaths binned on a GRID x GRID map, by game phase (0 to 14:00, 1 to 25:00, 2 after).
const GRID = 40;
/** Our players' deaths for the Deaths tab, as [player, i, j, phase, count]; i runs left to right and j bottom to top. */
export function deathMap(db: Db, queue: number | null) {
  const cell = (c: string) => `MIN(${GRID - 1}, MAX(0, d.${c} * ${GRID} / ${MAP}))`;
  const bins = db.prepare(`
    SELECT d.player, ${cell('x')} i, ${cell('y')} j, CASE WHEN d.at < 840 THEN 0 WHEN d.at < 1500 THEN 1 ELSE 2 END phase, COUNT(*) n
    FROM deaths d JOIN matches m ON m.id = d.match_id WHERE (? IS NULL OR m.queue_id = ?)
    GROUP BY d.player, i, j, phase`).all(queue, queue) as { player: string; i: number; j: number; phase: number; n: number }[];
  return { grid: GRID, bins: bins.map((b) => [b.player, b.i, b.j, b.phase, b.n]) };
}

// What mvpOf reads, from stats s.
const MVP_COLS = 's.player, s.champion, s.role, s.kills, s.deaths, s.assists, s.damage, s.vision, s.taken, s.obj_damage objDamage, s.tower_damage towerDamage, s.cs';

/** Each role's average MVP score over every stored game, so the MVP is the player furthest above their role's usual. */
export function mvpNorms(db: Db) {
  const rows = db.prepare(`SELECT s.match_id || '|' || s.team k, ${MVP_COLS} FROM stats s WHERE s.role IS NOT NULL`).all() as unknown as (StatRow & { k: string })[];
  return roleNorms([...Map.groupBy(rows, (r) => r.k).values()]);
}

/** Everything the page shows, for one queue or all of them (queue = null). */
export function stats(db: Db, queue: number | null) {
  const where = 'WHERE (? IS NULL OR m.queue_id = ?)';
  const q = [queue, queue];
  const team = db.prepare(`
    SELECT COUNT(*) games, COALESCE(SUM(t.win), 0) wins, AVG(m.duration) duration, AVG(t.placement) placement,
      AVG(t.kills) kills, AVG(t.deaths) deaths, AVG(t.assists) assists, AVG(t.damage) damage, AVG(t.gold) gold,
      AVG(t.towers) towers, AVG(t.dragons) dragons, AVG(t.barons) barons
    FROM teams t JOIN matches m ON m.id = t.match_id ${where}`).get(...q);
  // Summoner's Rift and ARAM sides: teamId 100 is blue, 200 red. Arena teams are subteams, so they have none.
  const sides = db.prepare(`SELECT t.team side, COUNT(*) games, SUM(t.win) wins FROM teams t JOIN matches m ON m.id = t.match_id
    ${where} AND t.team IN ('100', '200') GROUP BY t.team ORDER BY t.team`).all(...q);
  Object.assign(team!, { sides }); // with the team's other figures
  const players = db.prepare(`
    SELECT s.player, COUNT(*) games, SUM(t.win) wins, AVG(t.placement) placement,
      AVG(s.kills) kills, AVG(s.deaths) deaths, AVG(s.assists) assists,
      SUM(s.damage) * 60.0 / SUM(m.duration) dpm, SUM(s.gold) * 60.0 / SUM(m.duration) gpm,
      SUM(s.cs) * 60.0 / SUM(m.duration) cspm, AVG(s.vision) vision,
      SUM(s.kills + s.assists) * 1.0 / NULLIF(SUM(t.kills), 0) kp,
      -- Games tilted, out of the games with a timeline read.
      COALESCE(SUM(tl.score >= ${TILTED}), 0) tilts, COUNT(tl.score) tilt_games,
      -- The icon from their newest game in any mode.
      (SELECT i.icon FROM stats i JOIN matches im ON im.id = i.match_id WHERE i.player = s.player ORDER BY im.start DESC LIMIT 1) icon,
      ${SHARES.map((c) => `SUM(s.${c}) * 1.0 / NULLIF(SUM(tt.${c}), 0) ${c}_share, AVG(s.${c}) ${c}_avg`).join(', ')}
    FROM stats s JOIN matches m ON m.id = s.match_id JOIN teams t ON t.match_id = s.match_id AND t.team = s.team
    LEFT JOIN tilt tl ON tl.match_id = s.match_id AND tl.player = s.player
    -- Every teammate is listed, so the team's totals are the sum of its stats rows.
    JOIN (SELECT match_id, team, ${SHARES.map((c) => `SUM(${c}) ${c}`).join(', ')} FROM stats GROUP BY match_id, team) tt
      ON tt.match_id = s.match_id AND tt.team = s.team
    ${where} GROUP BY s.player ORDER BY games DESC, s.player`).all(...q) as Record<string, unknown>[];
  // Win rate of every two players on the same team.
  const pairs = db.prepare(`
    SELECT a.player a, b.player b, COUNT(*) games, SUM(t.win) wins
    FROM stats a JOIN stats b ON b.match_id = a.match_id AND b.team = a.team AND b.player > a.player
    JOIN teams t ON t.match_id = a.match_id AND t.team = a.team JOIN matches m ON m.id = a.match_id
    ${where} GROUP BY a.player, b.player`).all(...q);
  const trios = db.prepare(`
    SELECT a.player a, b.player b, c.player c, COUNT(*) games, SUM(t.win) wins
    FROM stats a JOIN stats b ON b.match_id = a.match_id AND b.team = a.team AND b.player > a.player
    JOIN stats c ON c.match_id = a.match_id AND c.team = a.team AND c.player > b.player
    JOIN teams t ON t.match_id = a.match_id AND t.team = a.team JOIN matches m ON m.id = a.match_id
    ${where} GROUP BY a.player, b.player, c.player HAVING games >= 3
    ORDER BY ${rank()} DESC, games DESC LIMIT 15`).all(...q);
  // The exact team and who played which role; roles are empty outside Summoner's Rift, so there it is the roster alone.
  const lineups = (db.prepare(`
    SELECT l.lineup, COUNT(*) games, SUM(t.win) wins FROM (
      SELECT match_id, team, group_concat(player || '|' || COALESCE(role, ''), char(10) ORDER BY player) lineup FROM stats GROUP BY match_id, team
    ) l JOIN teams t ON t.match_id = l.match_id AND t.team = l.team JOIN matches m ON m.id = l.match_id
    ${where} GROUP BY l.lineup HAVING games >= 3
    ORDER BY ${rank()} DESC, games DESC LIMIT 15`).all(...q) as { lineup: string }[])
    .map(({ lineup, ...r }) => ({ ...r, players: lineup.split('\n').map((x) => ({ player: x.split('|')[0], role: x.split('|')[1] || null })) }));
  // Single-game bests: the top row for each expression, newest first on a tie.
  const best = (expr: string, from = 'stats s JOIN matches m ON m.id = s.match_id', cols = 's.player, s.champion', extra = '') => db.prepare(`
    SELECT ${cols}, ${expr} value, m.start, m.queue_id queue FROM ${from}
    ${where} ${extra} ORDER BY value DESC, m.start DESC LIMIT 1`).get(...q) ?? null;
  const records = {
    ...Object.fromEntries(['kills', 'deaths', 'assists', 'damage', 'taken', 'gold', 'cs', 'vision'].map((c) => [c, best(`s.${c}`)])),
    kda: best('(s.kills + s.assists) * 1.0 / MAX(s.deaths, 1)'),
    longest: best('m.duration', 'teams t JOIN matches m ON m.id = t.match_id', 't.win, t.kills, t.deaths'),
    fastest: best('-m.duration', 'teams t JOIN matches m ON m.id = t.match_id', 't.win, t.kills, t.deaths', 'AND t.win = 1'),
  };
  // Every team game, oldest first, as [start, duration, win]: the page buckets them in the viewer's time zone and finds streaks.
  // A 4th item indexes `rosters` when the team was five players, so the page can find each lineup's streaks.
  const rosters: string[][] = [];
  const rosterIdx = new Map<string, number>();
  const games = db.prepare(`SELECT m.start, m.duration, t.win,
      (SELECT CASE WHEN COUNT(*) = 5 THEN group_concat(s.player, char(10) ORDER BY s.player) END
        FROM stats s WHERE s.match_id = t.match_id AND s.team = t.team) lineup
    FROM teams t JOIN matches m ON m.id = t.match_id ${where} ORDER BY m.start`)
    .all(...q).map((g) => {
      const key = g.lineup as string | null;
      if (key != null && !rosterIdx.has(key)) rosterIdx.set(key, rosters.push(key.split('\n')) - 1);
      return [g.start, g.duration, g.win, key == null ? null : rosterIdx.get(key)];
    });
  // Laning-phase jungle presence per player and role; the page sums it by lane, jungler and laner.
  const jungleRows = db.prepare(`
    SELECT s.player, s.role, COUNT(*) games, SUM(t.win) wins, SUM(j.samples) samples, SUM(j.ally_near) ally_near, SUM(j.enemy_near) enemy_near,
      SUM(j.ganked) ganked, SUM(j.gank_kills) gank_kills, SUM(j.top) top, SUM(j.mid) mid, SUM(j.bot) bot,
      -- Games where their jungler was around more than ours, and the wins among them.
      SUM(j.enemy_near > j.ally_near) pressed, SUM(CASE WHEN j.enemy_near > j.ally_near THEN t.win ELSE 0 END) pressed_wins
    FROM jungle j JOIN stats s ON s.match_id = j.match_id AND s.player = j.player
    JOIN teams t ON t.match_id = s.match_id AND t.team = s.team JOIN matches m ON m.id = s.match_id
    ${where} AND s.role IS NOT NULL GROUP BY s.player, s.role`).all(...q);
  // Each player's last 119 games, oldest first, as [win, kills, deaths, assists]: the page's rolling 20 over the last 100.
  const form = Object.fromEntries([...Map.groupBy(db.prepare(`
    SELECT s.player, t.win, s.kills, s.deaths, s.assists
    FROM stats s JOIN teams t ON t.match_id = s.match_id AND t.team = s.team JOIN matches m ON m.id = s.match_id
    ${where} ORDER BY m.start`).all(...q) as { player: string; win: number; kills: number; deaths: number; assists: number }[], (r) => r.player)]
    .map(([player, rs]) => [player, rs.slice(-119).map((r) => [r.win, r.kills, r.deaths, r.assists])]));
  // Gold leads and first objectives, from the games whose timeline Riot had.
  const flow = summarize((db.prepare(`
    SELECT f.gold, t.win, f.first_blood blood, f.first_tower tower, f.first_dragon dragon, f.first_grubs grubs, f.first_herald herald, f.first_baron baron
    FROM flow f JOIN teams t ON t.match_id = f.match_id AND t.team = f.team JOIN matches m ON m.id = f.match_id
    ${where} AND f.gold IS NOT NULL`).all(...q) as Record<string, number | string | null>[]).map(({ gold, win, ...firsts }) =>
    ({ gold: JSON.parse(gold as string) as number[], win: win as number, firsts: firsts as Flow['firsts'] })));
  const champs = db.prepare(`
    SELECT s.player, s.champion, COUNT(*) games, SUM(t.win) wins
    FROM stats s JOIN matches m ON m.id = s.match_id JOIN teams t ON t.match_id = s.match_id AND t.team = s.team
    ${where} GROUP BY s.player, s.champion ORDER BY games DESC, wins DESC`).all(...q) as { player: string }[];
  for (const p of players) p.champions = champs.filter((c) => c.player === p.player).slice(0, 3);
  // MVPs over every game here, picked the same way as on Recent games and in Discord.
  const norms = mvpNorms(db);
  const teamRows = db.prepare(`SELECT s.match_id || '|' || s.team k, ${MVP_COLS} FROM stats s JOIN matches m ON m.id = s.match_id ${where}`)
    .all(...q) as unknown as (StatRow & { k: string })[];
  const mvps = new Map<string, number>();
  for (const team of Map.groupBy(teamRows, (r) => r.k).values()) {
    const { player } = mvpOf(team, norms);
    mvps.set(player, (mvps.get(player) ?? 0) + 1);
  }
  for (const p of players) p.mvps = mvps.get(p.player as string) ?? 0;
  // Role order on Summoner's Rift (roles are null elsewhere, so there it is by name). The MVP and tilt are flagged; their inputs stay on the server.
  const roster = db.prepare(`SELECT ${MVP_COLS}, tl.score, tl.from_min, tl.to_min, tl.kills tk, tl.deaths td, tl.assists ta, tl.gpm_before, tl.gpm_after
    FROM stats s LEFT JOIN tilt tl ON tl.match_id = s.match_id AND tl.player = s.player WHERE s.match_id = ? AND s.team = ?
    ORDER BY CASE s.role WHEN 'TOP' THEN 1 WHEN 'JUNGLE' THEN 2 WHEN 'MIDDLE' THEN 3 WHEN 'BOTTOM' THEN 4 WHEN 'UTILITY' THEN 5 END, s.player`);
  type RosterRow = StatRow & Record<'score' | 'from_min' | 'to_min' | 'tk' | 'td' | 'ta' | 'gpm_before' | 'gpm_after', number | null>;
  const withMvp = (rows: RosterRow[]) => {
    const mvp = mvpOf(rows, norms);
    return rows.map((r) => ({
      player: r.player, champion: r.champion, kills: r.kills, deaths: r.deaths, assists: r.assists, mvp: r === mvp,
      tilt: r.score != null && r.score >= TILTED
        ? { from: r.from_min, to: r.to_min, kills: r.tk, deaths: r.td, assists: r.ta, gpmBefore: r.gpm_before, gpmAfter: r.gpm_after }
        : null,
    }));
  };
  const recent = (db.prepare(`
    SELECT t.match_id id, t.team, m.queue_id queue, m.start, m.duration, t.win, t.placement, t.kills, t.deaths, t.assists
    FROM teams t JOIN matches m ON m.id = t.match_id ${where} ORDER BY m.start DESC LIMIT 25`).all(...q) as { id: string; team: string }[])
    .map((g) => ({ ...g, players: withMvp(roster.all(g.id, g.team) as unknown as RosterRow[]) }));
  // Champions on the same team, whoever played them. ORDER BY name keeps each combo counted once.
  const combo = (n: 2 | 3) => {
    const al = ['a', 'b', 'c'].slice(0, n);
    return db.prepare(`
      SELECT ${al.map((x, i) => `${x}.champion c${i}`).join(", ")}, COUNT(*) games, SUM(t.win) wins
      FROM stats a${al.slice(1).map((x, i) => ` JOIN stats ${x} ON ${x}.match_id = a.match_id AND ${x}.team = a.team AND ${x}.champion > ${al[i]}.champion`).join('')}
      JOIN teams t ON t.match_id = a.match_id AND t.team = a.team JOIN matches m ON m.id = a.match_id
      ${where} GROUP BY ${al.map((x) => `${x}.champion`).join(', ')} HAVING games >= 3
      ORDER BY ${rank()} DESC, games DESC LIMIT 5`).all(...q).map((r) => {
        const row = r as Record<string, unknown>;
        return { champions: Object.values(row).slice(0, n), games: row.games, wins: row.wins };
      });
  };
  const champions = { duos: combo(2), trios: combo(3) };
  const roles = db.prepare(`
    SELECT s.player, s.role, COUNT(*) games, SUM(t.win) wins
    FROM stats s JOIN matches m ON m.id = s.match_id JOIN teams t ON t.match_id = s.match_id AND t.team = s.team
    ${where} AND s.role IS NOT NULL GROUP BY s.player, s.role`).all(...q);
  // Counters: enemy champions we lost to more than we beat, worst first. `by` groups them (one key for the whole team),
  // `lane` keeps only the champion in the same role as the listed player. Arena is left out: its foes are the whole lobby,
  // most of whom we never fought.
  const counters = (by: string, lane: boolean, min: number, top: number) => db.prepare(`
    SELECT k, champion, games, wins FROM (
      SELECT ${by} k, f.champion, COUNT(*) games, SUM(t.win) wins,
        ROW_NUMBER() OVER (PARTITION BY ${by} ORDER BY ${rank('SUM(t.win)', 'COUNT(*)')}, COUNT(*) DESC, f.champion) n
      FROM ${lane ? 'stats s JOIN foes f ON f.match_id = s.match_id AND f.team = s.team AND f.role = s.role' : 'foes f'}
      JOIN teams t ON t.match_id = f.match_id AND t.team = f.team JOIN matches m ON m.id = f.match_id
      ${where} AND m.map_id != ${ARENA_MAP} GROUP BY ${by}, f.champion HAVING games >= ${min} AND wins * 2 < games
    ) WHERE n <= ${top} ORDER BY k, n`).all(...q);
  const counter = { team: counters("''", false, 3, 8), roles: counters('s.role', true, 2, 5), players: counters('s.player', true, 2, 3) };
  // Every mode's ranked LP, so not filtered by queue: one point per sync pass that credited any, the average change of the
  // players it credited. A sum would swing with how many were credited, not with how the games went.
  const lp = db.prepare('SELECT at, ROUND(SUM(gain) * 1.0 / COUNT(DISTINCT player)) gain FROM lp WHERE at >= ? GROUP BY at ORDER BY at')
    .all(Date.now() - 30 * 86_400_000);
  const queues = db.prepare(`
    SELECT m.queue_id queue, COUNT(*) games FROM teams t JOIN matches m ON m.id = t.match_id
    GROUP BY m.queue_id ORDER BY games DESC`).all();
  return { flow, form, jungle: jungleRows, team, players, pairs, trios, lineups, records, games, rosters, recent, queues, champions, lp, roles, counters: counter };
}
