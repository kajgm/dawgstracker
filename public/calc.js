// Pure helpers for the page, shared with the tests.

/** A new session starts when a game begins more than this long after the last one ended. */
export const SESSION_GAP = 60 * 60_000;

/** Splits team games [start ms, duration s, win, ...] (oldest first) into sessions. */
export function sessions(games) {
  const out = [];
  for (const g of games) {
    const last = out.at(-1)?.at(-1);
    if (last && g[0] - (last[0] + last[1] * 1000) <= SESSION_GAP) out.at(-1).push(g);
    else out.push([g]);
  }
  return out;
}

/** Best-first order for win rates ({ wins, games }): 5 wins and 5 losses added, so 3-0 doesn't outrank 15-5. */
export const rank = (r) => (r.wins + 5) / (r.games + 10);

/** The Timing tab's session tallies: each bucket is { n games, w wins }. */
export function sessionStats(games) {
  const ss = sessions(games);
  const tally = () => ({ n: 0, w: 0 });
  const add = (b, g) => { b.n++; b.w += g[2]; };
  const byIndex = Array.from({ length: 6 }, tally); // 1st to 5th game of a session, then 6th or later
  const after = { win: tally(), loss: tally(), wins2: tally(), losses2: tally() };
  const byLength = [tally(), tally(), tally(), tally()]; // sessions of 1, 2-3, 4-5, 6+ games: their games' win rate
  // A game's result, or null when our teams in it split (two of them in one Arena lobby).
  const result = (game) => (game.every((g) => g[2] === game[0][2]) ? game[0][2] : null);
  let winning = 0, losing = 0;
  for (const s of ss) {
    const w = s.reduce((n, g) => n + g[2], 0);
    if (w * 2 > s.length) winning++;
    else if (w * 2 < s.length) losing++;
    // Our teams that started together were in one Arena lobby: one game of the session, not two in a row.
    const played = [];
    for (const g of s) (played.at(-1)?.[0][0] === g[0] ? played.at(-1).push(g) : played.push([g]));
    const len = played.length === 1 ? 0 : played.length <= 3 ? 1 : played.length <= 5 ? 2 : 3;
    played.forEach((game, i) => {
      const last = i > 0 ? result(played[i - 1]) : null, before = i > 1 ? result(played[i - 2]) : null;
      for (const g of game) {
        add(byIndex[Math.min(i, 5)], g);
        add(byLength[len], g);
        if (last == null) continue;
        add(last ? after.win : after.loss, g);
        if (last === before) add(last ? after.wins2 : after.losses2, g);
      }
    });
  }
  return { sessions: ss.length, games: games.length, winning, losing, even: ss.length - winning - losing, byIndex, after, byLength };
}

/** Rolling win rate and KDA over the last `size` games at each game from the size-th on; games are [win, k, d, a]. */
export function rolling(games, size) {
  const winRate = [], kda = [];
  for (let i = size; i <= games.length; i++) {
    const w = games.slice(i - size, i);
    const [wins, k, d, a] = w.reduce((t, g) => t.map((v, j) => v + g[j]), [0, 0, 0, 0]);
    winRate.push(wins / size);
    kda.push((k + a) / Math.max(d, 1));
  }
  return { winRate, kda };
}

/**
 * The area of Summoner's Rift a point is in; u, v from 0 to 1 with our base at bottom left (0, 0).
 * Rough boxes on the map's layout: bases in the corners, lanes along the edges and the diagonal, the river across.
 */
export function zone(u, v) {
  if (Math.hypot(u, v) < 0.3) return 'Our base';
  if (Math.hypot(1 - u, 1 - v) < 0.3) return 'Their base';
  if (u < 0.12 || v > 0.88) return 'Top lane';
  if (v < 0.12 || u > 0.88) return 'Bot lane';
  if (Math.abs(u - v) < 0.07) return 'Mid lane';
  if (Math.abs(u + v - 1) < 0.08) return 'River';
  return u + v < 1 ? 'Our jungle' : 'Their jungle';
}
export const ZONES = ['Top lane', 'Mid lane', 'Bot lane', 'Our jungle', 'Their jungle', 'River', 'Our base', 'Their base'];
