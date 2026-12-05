import { queueName } from './queues.js';
import { rank, rolling, sessionStats, zone, ZONES } from './calc.js';

const MIN_MODE_GAMES = 10;
// Normal Draft, Ranked Solo/Duo, Ranked Flex, Clash, Ranked 5s: modes with a pick order.
const DRAFT_QUEUES = [400, 420, 440, 700, 710];

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const name = (riotId) => riotId.split('#')[0];
const fix = (n, d = 1) => (n == null ? '–' : Number(n).toFixed(d));
const int = (n) => (n == null ? '–' : Math.round(n).toLocaleString());
const pct = (w, g) => (g ? `${Math.round((100 * w) / g)}%` : '–');
const kda = (k, d, a) => (k == null ? '–' : fix((k + a) / Math.max(d, 1), 2));
const mins = (s) => (s == null ? '–' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`);
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const big = (n) => (n == null ? '–' : compact.format(n));
const small = (n) => (n == null ? '–' : Number(n).toFixed(1));
const day = (ms) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const weekday = (ms) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const tiltLine = (t) => `tilted from ${t.from}:00: ${t.kills}/${t.deaths}/${t.assists} for ${t.to - t.from} min, gold a minute ${t.gpmBefore} to ${t.gpmAfter}`;
const clock = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const ago = (iso) => {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const reduce = matchMedia('(prefers-reduced-motion: reduce)');

// [column, header, format for the per-game average]
const SHARE_COLS = [
  ['damage', 'Damage', big], ['taken', 'Dmg taken', big], ['gold', 'Gold', big], ['cs', 'CS', big],
  ['kills', 'Kills', small], ['obj_damage', 'Objective dmg', big], ['tower_damage', 'Tower dmg', big],
  ['wards_placed', 'Wards placed', small], ['wards_killed', 'Wards cleared', small],
  ['control_wards', 'Control wards', small], ['vision', 'Vision', small],
];

// Champion icons from Riot's Data Dragon CDN; the match API's names match its file names except these.
let ddragon = null;
fetch('https://ddragon.leagueoflegends.com/api/versions.json')
  .then((r) => r.json())
  .then((v) => { ddragon = v[0]; if (data) renderStats(); })
  .catch(() => {});
const ICON_NAMES = { FiddleSticks: 'Fiddlesticks' };
const icon = (champ) =>
  ddragon
    ? `<img class="champ" loading="lazy" alt="${esc(champ)}" title="${esc(champ)}" onerror="this.style.visibility='hidden'"
        src="https://ddragon.leagueoflegends.com/cdn/${ddragon}/img/champion/${encodeURIComponent(ICON_NAMES[champ] ?? champ)}.png">`
    : `<span class="champ" title="${esc(champ)}"></span>`;

// Summoner icon beside a player's name, so players are told apart at a glance.
const who = (p) =>
  (ddragon && p.icon != null
    ? `<img class="face" loading="lazy" alt="" onerror="this.remove()" src="https://ddragon.leagueoflegends.com/cdn/${ddragon}/img/profileicon/${p.icon}.png">`
    : '') + `<span class="nm" title="${esc(name(p.player))}">${esc(name(p.player))}</span>`;

// Sortable columns: [header, value to sort by]; null is not sortable. A header tap sorts, a second tap flips.
const PLAYER_COLS = [
  ['Player', (p) => name(p.player).toLowerCase()], ['Games', (p) => p.games], ['Win', (p) => p.wins / p.games],
  ['KDA', (p) => (p.kills + p.assists) / Math.max(p.deaths, 1)], ['K / D / A', (p) => p.kills], ['KP', (p) => p.kp],
  ['Dmg/min', (p) => p.dpm], ['Gold/min', (p) => p.gpm], ['CS/min', (p) => p.cspm], ['Vision', (p) => p.vision],
  ['MVPs', (p) => p.mvps, 'mvp'], ['Tilted', (p) => (p.tilt_games ? p.tilts : null), 'tilt'], ['Top champs', null],
];
// How a column is worked out, shown from an (i) beside its header: [intro, [part, weight]..., outro].
const tipRows = (r) => `<span class="tip__rows">${r.map(([k, v]) => `<span>${k}</span><b>${v}</b>`).join('')}</span>`;
const INFO = {
  mvp: `<b>MVP</b>: each game, the player furthest above what their role usually scores, from a weighted share of our team’s totals.
    ${tipRows([['KDA', '25%'], ['Damage to champions', '20%'], ['Vision score', '15%'], ['Damage taken', '10%'], ['Objective damage, not towers', '10%'], ['Tower damage', '10%'], ['CS', '10%']])}
    A share is their stat ÷ the team’s total, so one stat can’t win it alone. Comparing with the role’s usual score keeps junglers and ADCs from winning it just for their role.`,
  tilt: `<b>Tilted</b>: Summoner’s Rift games where, after a fine start (KDA 1.5+), a stretch of 6+ minutes from minute 8 on, with 3+ deaths, scores 55% or more:
    ${tipRows([['Share of team deaths, up', '40%'], ['Kills + assists a minute, down', '30%'], ['Gold a minute, down', '30%']])}
    Each drop is against their own pace before the stretch.`,
};
const info = (key) => `<span class="info" tabindex="0" aria-label="How ${key === 'mvp' ? 'MVP' : 'tilted'} is worked out"><span aria-hidden="true">i</span><span class="tip" role="tooltip">${INFO[key]}</span></span>`;
// The Jungle tab's laners table, sortable like the Players table.
const LANER_COLS = [
  ['Player', (r) => name(r.player).toLowerCase()], ['Lane', (r) => roleOrder(r.lane)],
  ['Ally jungler near', (r) => r.ally_near / r.samples], ['Enemy jungler near', (r) => r.enemy_near / r.samples],
  ['Ganked', (r) => r.ganked / r.games], ['Gank kills', (r) => r.gank_kills / r.games],
  ['Win when out-pressured', (r) => (r.pressed ? r.pressed_wins / r.pressed : null)],
  ['Win otherwise', (r) => (r.games > r.pressed ? (r.wins - r.pressed_wins) / (r.games - r.pressed) : null)],
];
// A player needs this many games in a role to get a row on the Jungle tab.
const MIN_JUNGLE_GAMES = 3;
const sorts = { players: null, shares: null, 'jg-laners': null }; // { col: header, dir: 1 up | -1 down }
const head = (table, cols) => `<thead><tr>${cols.map(([label, v, key]) => {
  if (!v) return `<th>${label}</th>`;
  const s = sorts[table];
  const by = s?.col === label ? (s.dir > 0 ? 'ascending' : 'descending') : 'none';
  return `<th aria-sort="${by}"><button type="button" class="sort" data-table="${table}" data-col="${esc(label)}">${label}</button>${key ? info(key) : ''}</th>`;
}).join('')}</tr></thead>`;
function sortRows(table, cols, rows) {
  const s = sorts[table];
  const v = s && cols.find(([label]) => label === s.col)?.[1];
  if (!v) return rows;
  // Missing values always go last.
  return [...rows].sort((a, b) => {
    const x = v(a), y = v(b);
    return x == null ? (y == null ? 0 : 1) : y == null ? -1 : (x < y ? -1 : x > y ? 1 : 0) * s.dir;
  });
}

// Top tabs and their sub-tabs: [group, label, [[sub-tab, panel, view]...]]. A view picks within a panel (pairs, counters).
const GROUPS = [
  ['players', 'Players', [['Stats', 'players'], ['Team %', 'shares'], ['Roles', 'roles']]],
  ['synergies', 'Synergies', [['Pairs', 'pairs', 'pairs'], ['Trios', 'pairs', 'trios'], ['Lineups', 'pairs', 'lineups'], ['Champions', 'champs']]],
  ['counters', 'Counters', [['Team & roles', 'counters', 'team'], ['By player', 'counters', 'players']]],
  ['game', 'In game', [['Gold & objectives', 'flow'], ['Jungle', 'jungle'], ['Deaths', 'deaths']]],
  ['history', 'History', [['Recent games', 'recent'], ['Records', 'records'], ['Timing', 'timing']]],
];
// Panels, as in ?tab=: old links keep working since the panels didn't change.
const TABS = [...new Set(GROUPS.flatMap(([, , subs]) => subs.map(([, panel]) => panel)))];
const groupOf = (panel) => GROUPS.find(([, , subs]) => subs.some(([, p]) => p === panel));
const lastPanel = {}; // group -> the panel last shown in it, so its top tab returns there
const ROLES = [['TOP', 'Top'], ['JUNGLE', 'Jungle'], ['MIDDLE', 'Mid'], ['BOTTOM', 'Bot'], ['UTILITY', 'Support']];
const roleName = (r) => ROLES.find(([k]) => k === r)?.[1] ?? r;

/** A win-rate cell tinted around 50%: full strength 25 points out, fading toward the panel when there are few games. */
function heat(wins, games, title) {
  const wr = wins / games;
  const mix = Math.round(Math.min(1, Math.abs(wr - 0.5) / 0.25) * Math.min(1, games / 10) * 55);
  return `<td style="background: color-mix(in oklab, var(--color-${wr >= 0.5 ? 'win' : 'loss'}) ${mix}%, transparent)"
    title="${esc(title)}: ${wins} won, ${games - wins} lost"><b>${pct(wins, games)}</b><small>${games} games</small></td>`;
}
const params = new URLSearchParams(location.search);
// '' is All modes (?queue=all). No mode in the link: null until the first load picks the most-played one, since All modes
// mixes 2- and 3-player Arena teams with 5-player games in every average.
let queue = params.get('queue') === 'all' ? '' : params.get('queue');
let tab = TABS.includes(params.get('tab')) ? params.get('tab') : 'players';
let data = null;
let lastStats = '';

function saveUrl() {
  const p = new URLSearchParams();
  if (queue != null) p.set('queue', queue || 'all');
  if (tab !== 'players') p.set('tab', tab);
  if (tab === 'counters' && counterView !== 'team') p.set('view', counterView);
  if (tab === 'pairs' && pairView !== 'pairs') p.set('view', pairView);
  history.replaceState(null, '', p.size ? `?${p}` : location.pathname);
}

/** Counts a figure from its last value to the new one; the label key carries it across re-renders. */
const shown = new Map();
function count(el, key, to, fmt) {
  const from = shown.get(key);
  shown.set(key, to);
  if (to == null || from == null || from === to || reduce.matches) return void (el.textContent = fmt(to));
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / 600);
    el.textContent = fmt(from + (to - from) * (1 - (1 - k) ** 3));
    if (k < 1) requestAnimationFrame(step);
  };
  el.textContent = fmt(from);
  requestAnimationFrame(step);
}

/** Entrance motion (rows rise, chips pop, meters fill). Off for the background refresh, so a redraw updates in place. */
let motion = true;
const rise = () => (motion ? 'rise' : '');

/** `user`: a mode switch or retry, which dims the old numbers and replays the entrance. The minute refresh does neither. */
async function load(user = false) {
  if (user) document.body.classList.add('is-loading');
  $('retry').disabled = true;
  const q = queue;
  try {
    const r = await fetch(`/api/stats${q ? `?queue=${encodeURIComponent(q)}` : ''}`);
    if (!r.ok) throw new Error(String(r.status));
    const body = await r.json();
    if (q !== queue) return; // the mode changed while this was in flight; the newer load draws
    if (q == null && body.queues.length) {
      queue = String(body.queues[0].queue);
      saveUrl();
      return load(user);
    }
    data = body;
    $('error').hidden = true;
    renderSync();
    const { sync, ...rest } = data;
    const key = JSON.stringify(rest);
    // The minute refresh only redraws when the numbers moved, and then without the entrance motion.
    if (key !== lastStats) {
      lastStats = key;
      motion = user || document.body.classList.contains('is-booting');
      renderStats();
      motion = true; // sorting and tab switches still animate
    }
  } catch {
    if (q !== queue) return;
    if (!data) $('error').hidden = false;
    else {
      $('sync').textContent = 'Could not refresh. Showing the last numbers.';
      $('sync').parentElement.classList.add('is-error');
      $('sync').parentElement.classList.remove('is-syncing');
      $('sync-meter').hidden = true;
    }
  } finally {
    if (q === queue) {
      document.body.classList.remove('is-loading', 'is-booting');
      $('retry').disabled = false;
    }
  }
}

let follow = null;
function renderSync() {
  const { sync } = data;
  const box = $('sync').parentElement;
  box.title = sync.minutes
    ? `Checks Riot for new games every ${sync.minutes} minutes. This page refreshes every minute.`
    : 'Not checking Riot for new games. This page refreshes every minute.';
  box.classList.toggle('is-error', !!sync.lastError && !sync.running);
  box.classList.toggle('is-syncing', sync.running);
  // Follow a running sync closely so the progress moves and the spinner stops when it ends.
  clearTimeout(follow);
  if (sync.running) follow = setTimeout(load, 5000);
  $('sync').textContent = sync.running
    ? `Syncing, ${sync.done} of ${sync.total || '?'} matches`
    : sync.lastError ?? (sync.lastSync ? `Updated ${ago(sync.lastSync)}` : 'Waiting for the first sync');
  const meter = $('sync-meter');
  meter.hidden = !sync.running;
  meter.classList.toggle('is-indeterminate', !sync.total); // still listing matches: no count yet
  meter.firstElementChild.style.setProperty('--v', sync.total ? sync.done / sync.total : 0);
}

function renderStats() {
  const { team: t, players, pairs, recent, queues } = data;

  const total = queues.reduce((n, q) => n + q.games, 0);
  // Modes with under 10 games get no button (their games still count in All modes); a selected one stays, e.g. from a shared link.
  const shownQueues = queues.filter((q) => q.games >= MIN_MODE_GAMES || String(q.queue) === queue);
  $('queues').innerHTML = [{ queue: '', games: total }, ...shownQueues]
    .map((q) => `<button type="button" data-q="${q.queue}" aria-pressed="${String(q.queue) === (queue ?? '')}">${q.queue === '' ? 'All modes' : esc(queueName(q.queue))}<span>${q.games}</span></button>`)
    .join('');

  // Headline
  count($('wr'), 'wr', t.games ? (100 * t.wins) / t.games : null, (v) => (v == null ? '–' : String(Math.round(v))));
  $('record').innerHTML = t.games
    ? `<span>${t.wins} won</span><span>${t.games - t.wins} lost</span><span>${t.games} games</span>`
    : '<span>No team games yet</span>';

  renderForm();
  const now = streaks(data.games).now;
  $('streak').className = `streak ${now?.win ? 'is-win' : 'is-loss'}`;
  $('streak').textContent = !now ? '' : now.n < 2 ? (now.win ? 'Won the last game' : 'Lost the last game') : `${now.win ? 'Won' : 'Lost'} the last ${now.n}`;

  const figs = [
    ['Team KDA', t.games ? (t.kills + t.assists) / Math.max(t.deaths, 1) : null, (v) => fix(v, 2)],
    ['Kills a game', t.kills, small],
    ['Deaths a game', t.deaths, small],
    ['Assists a game', t.assists, small],
    ['Damage a game', t.damage, big],
    ['Gold a game', t.gold, big],
    ['Game length', t.duration, mins],
  ];
  if (t.towers != null) figs.push(['Towers', t.towers, small], ['Dragons', t.dragons, small], ['Barons', t.barons, small]);
  if (t.placement != null) figs.push(['Arena place', t.placement, small]);
  // Arena has no sides, so these only show where there are some. In draft, blue always picks first and red last.
  const draft = DRAFT_QUEUES.includes(Number(queue));
  for (const s of t.sides) {
    const label = s.side === '100' ? (draft ? 'First pick (blue)' : 'Blue side win') : draft ? 'Last pick (red)' : 'Red side win';
    figs.push([label, (100 * s.wins) / s.games, (v) => `${Math.round(v)}%`]);
  }
  $('figs').innerHTML = figs.map(([k]) => `<div><dt>${k}</dt><dd></dd></div>`).join('');
  [...$('figs').querySelectorAll('dd')].forEach((dd, i) => count(dd, figs[i][0], figs[i][1], figs[i][2]));

  renderTables();
  renderTrends();

  // Together
  const pair = new Map(pairs.flatMap((r) => [[`${r.a}|${r.b}`, r], [`${r.b}|${r.a}`, r]]));
  const best = pairs.filter((r) => r.games >= 3).sort((x, y) => rank(y) - rank(x) || y.games - x.games)[0];
  $('best').textContent = best
    ? `Best pair: ${name(best.a)} and ${name(best.b)}, ${pct(best.wins, best.games)} in ${best.games} games.`
    : 'A pair needs 3 games together to rank.';
  $('pairs').innerHTML = players.length > 1
    ? `<thead><tr><th></th>${players.map((p) => `<th>${esc(name(p.player))}</th>`).join('')}</tr></thead>
      <tbody>${players.map((a, i) => `<tr class="${rise()}" style="--i:${i}"><td class="player">${who(a)}</td>${players.map((b) => {
        if (a.player === b.player) return `<td class="self" title="${esc(name(a.player))} overall"><b>${pct(a.wins, a.games)}</b><small>overall</small></td>`;
        const r = pair.get(`${a.player}|${b.player}`);
        return r ? heat(r.wins, r.games, `${name(a.player)} and ${name(b.player)}`) : '<td class="self">–</td>';
      }).join('')}</tr>`).join('')}</tbody>`
    : '';

  // Roles: one row per player, a dash for a role they haven't played.
  const role = new Map(data.roles.map((r) => [`${r.player}|${r.role}`, r]));
  $('roles').innerHTML = players.length
    ? `<thead><tr><th></th>${ROLES.map(([, label]) => `<th>${label}</th>`).join('')}</tr></thead>
      <tbody>${players.map((p, i) => `<tr class="${rise()}" style="--i:${i}"><td class="player">${who(p)}</td>${ROLES.map(([k, label]) => {
        const r = role.get(`${p.player}|${k}`);
        return r ? heat(r.wins, r.games, `${name(p.player)} in ${label}`) : '<td class="self">–</td>';
      }).join('')}</tr>`).join('')}</tbody>`
    : '';

  renderPairViews();
  renderCounters();
  renderRecords();
  renderTiming();
  renderSessions();
  renderJungle();
  renderFlow();

  // Champion synergies
  for (const [id, rows] of [['duos', data.champions.duos], ['trios', data.champions.trios]]) {
    $(id).innerHTML = rows.length
      ? `<thead><tr><th>Champions</th><th>Win</th><th>Games</th></tr></thead>
        <tbody>${rows.map((r, i) => `<tr class="${rise()}" style="--i:${i}">
          <td class="combo">${r.champions.map((c) => `<span>${icon(c)} ${esc(c)}</span>`).join('')}</td>
          <td>${pct(r.wins, r.games)}<span class="meter"><span style="--v:${r.wins / r.games}"></span></span></td><td>${r.games}</td>
        </tr>`).join('')}</tbody>`
      : '<tbody><tr><td class="empty">No combo has 3 games together here yet.</td></tr></tbody>';
  }

  renderLp();

  // Recent games under a header for each day; one roster column a player, so the rows line up.
  let lastDay = '';
  $('recent').innerHTML = recent.length
    ? recent.map((g, i) => {
        const d = weekday(g.start);
        const head = d === lastDay ? '' : `<li class="day">${(lastDay = d)}</li>`;
        return `${head}<li class="game ${rise()} ${g.win ? 'win' : ''}" style="--i:${i}">
        <div class="meta"><b>${g.placement != null ? `#${g.placement} place` : g.win ? 'Victory' : 'Defeat'}</b>
          <span>${esc(queueName(g.queue))} · ${mins(g.duration)}</span><span class="at">${clock(g.start)}</span></div>
        <ol class="roster">${g.players.map((p) => `<li class="${p.mvp ? 'mvp' : ''} ${p.tilt ? 'tilt' : ''}" title="${esc(name(p.player))}, ${esc(p.champion)}${p.mvp ? ', MVP' : ''}${p.tilt ? `, ${tiltLine(p.tilt)}` : ''}">
          ${p.mvp ? '<span class="tag">MVP</span>' : ''}${p.tilt ? '<span class="tag tag--tilt">TILT</span>' : ''}${icon(p.champion)}<b>${esc(name(p.player))}</b><em>${p.kills}/${p.deaths}/${p.assists}</em></li>`).join('')}</ol>
        <div class="tot"><span>Team</span><b>${g.kills}/${g.deaths}/${g.assists}</b></div>
      </li>`;
      }).join('')
    : '<li class="empty">No team games here yet.</li>';

  showTab(tab, false);
}

/** The Players and Team % tables, in the order their sort asks for. */
function renderTables() {
  const { players } = data;
  $('players').innerHTML = players.length
    ? `${head('players', PLAYER_COLS)}
      <tbody>${sortRows('players', PLAYER_COLS, players).map((p, i) => `<tr class="${rise()}" style="--i:${i}">
        <td class="player">${who(p)}</td><td>${p.games}</td>
        <td>${pct(p.wins, p.games)}<span class="meter"><span style="--v:${p.games ? p.wins / p.games : 0}"></span></span></td>
        <td>${kda(p.kills, p.deaths, p.assists)}</td><td>${fix(p.kills)} / ${fix(p.deaths)} / ${fix(p.assists)}</td>
        <td>${p.kp == null ? '–' : `${Math.round(p.kp * 100)}%`}</td><td>${int(p.dpm)}</td><td>${int(p.gpm)}</td>
        <td>${fix(p.cspm)}</td><td>${fix(p.vision)}</td>
        <td title="MVP in ${pct(p.mvps, p.games)} of games">${p.mvps}</td>
        <td${p.tilt_games ? ` title="Tilted in ${pct(p.tilts, p.tilt_games)} of ${p.tilt_games} Summoner’s Rift games"` : ''}>${p.tilt_games ? p.tilts : '–'}</td>
        <td class="champs">${p.champions.map((c) => `<span title="${esc(c.champion)}: ${c.games} games, ${pct(c.wins, c.games)} won">${icon(c.champion)}</span>`).join('')}</td>
      </tr>`).join('')}</tbody>`
    : `<tbody><tr><td class="empty">No team games here yet. ${data.sync.running ? 'The first sync is still running.' : 'They show up after the next sync.'}</td></tr></tbody>`;

  // Share of team. Columns nobody has a share in (towers in Arena) are left out.
  const cols = SHARE_COLS.filter(([c]) => players.some((p) => p[`${c}_share`] != null));
  const shareCols = [PLAYER_COLS[0], ...cols.map(([c, label]) => [label, (p) => p[`${c}_share`]])];
  $('shares').innerHTML = players.length
    ? `${head('shares', shareCols)}
      <tbody>${sortRows('shares', shareCols, players).map((p, i) => `<tr class="${rise()}" style="--i:${i}"><td class="player">${who(p)}</td>${cols.map(([c, , f]) => {
        const s = p[`${c}_share`];
        return `<td><b>${s == null ? '–' : `${Math.round(s * 100)}%`}</b><small>${f(p[`${c}_avg`])}</small></td>`;
      }).join('')}</tr>`).join('')}</tbody>`
    : '';

}

/** Player synergies: pairs (the grid), trios and exact lineups, picked in the row of buttons above. */
let pairView = ['trios', 'lineups'].includes(params.get('view')) ? params.get('view') : 'pairs';
const roleOrder = (r) => (r ? ROLES.findIndex(([k]) => k === r) : 9);
/** A listed player by Riot ID, for their icon; anyone no longer listed gets a plain name. */
const byId = (id) => data.players.find((p) => p.player === id) ?? { player: id };
function renderPairViews() {
  for (const el of document.querySelectorAll('[data-pairview]')) el.hidden = el.dataset.pairview !== pairView;
  const table = (rows, cell, none) => rows.length
    ? `<thead><tr><th>Players</th><th>Win</th><th>Games</th></tr></thead>
      <tbody>${rows.map((r, i) => `<tr class="${rise()}" style="--i:${i}"><td class="combo">${cell(r)}</td>
        <td>${pct(r.wins, r.games)}<span class="meter"><span style="--v:${r.wins / r.games}"></span></span></td><td>${r.games}</td></tr>`).join('')}</tbody>`
    : `<tbody><tr><td class="empty">${none}</td></tr></tbody>`;
  $('trios-p').innerHTML = table(data.trios, (r) => [r.a, r.b, r.c].map((id) => `<span>${who(byId(id))}</span>`).join(''),
    'No three players have 3 games together here yet.');
  $('lineups').innerHTML = table(data.lineups,
    (r) => [...r.players].sort((a, b) => roleOrder(a.role) - roleOrder(b.role))
      .map((p) => `<span>${who(byId(p.player))}${p.role ? `<small>${roleName(p.role)}</small>` : ''}</span>`).join(''),
    'No lineup has 3 games together here yet.');
}

/** Longest winning and losing runs, and the current one, over every game in the mode. */
function streaks(games) {
  const best = { 1: null, 0: null };
  let run = null;
  for (const [start, , win] of games) {
    if (run?.win === win) { run.n++; run.end = start; } else run = { win, n: 1, start, end: start };
    if (run.n > (best[win]?.n ?? 0)) best[win] = { ...run };
  }
  return { win: best[1], loss: best[0], now: run };
}
/** The longest winning and losing runs any one 5-player lineup had over the games it played together. */
function lineupStreaks() {
  const by = new Map();
  for (const g of data.games) if (g[3] != null) by.set(g[3], [...(by.get(g[3]) ?? []), g]);
  const best = { win: null, loss: null };
  for (const [k, gs] of by) {
    const s = streaks(gs);
    for (const w of ['win', 'loss']) if (s[w] && s[w].n > (best[w]?.n ?? 0)) best[w] = { ...s[w], players: data.rosters[k] };
  }
  return best;
}
const span = (r) => (r.n < 2 ? day(r.start) : `${day(r.start)} to ${day(r.end)}`);
// [key, title, format of the value]; the game-length ones have no player.
const RECORDS = [
  ['kills', 'Most kills', int], ['assists', 'Most assists', int], ['kda', 'Best KDA', (v) => fix(v, 1)], ['damage', 'Most damage', big],
  ['taken', 'Most damage taken', big], ['gold', 'Most gold', big], ['cs', 'Most CS', int], ['vision', 'Best vision score', int],
  ['deaths', 'Most deaths', int], ['longest', 'Longest game', mins], ['fastest', 'Fastest win', (v) => mins(-v)],
];
function renderRecords() {
  const s = streaks(data.games);
  const l = lineupStreaks();
  const card = (i, title, value, line, sub, cls = '') => `<div class="card rec ${cls} ${rise()}" style="--i:${i}">
    <h3>${title}</h3><p class="rec__v">${value}</p><p class="rec__who">${line}</p><p class="rec__when">${sub}</p></div>`;
  $('streaks').innerHTML = s.now
    ? [
      ['Longest win streak', s.win, 'is-win'], ['Longest losing streak', s.loss, 'is-loss'],
      [`Current ${s.now.win ? 'win' : 'losing'} streak`, s.now, s.now.win ? 'is-win' : 'is-loss'],
    ].map(([title, r, cls], i) => card(i, title, r ? r.n : '–', r ? `${r.n === 1 ? 'game' : 'games'} in a row` : 'None yet', r ? span(r) : '', cls)).join('')
      // A run of one game isn't a lineup streak, so those read as none.
      + [['Lineup win streak', l.win, 'is-win'], ['Lineup losing streak', l.loss, 'is-loss']].map(([title, r, cls], i) => r?.n >= 2
        ? card(i + 3, title, r.n, `<span class="rec__team">${r.players.map((id) => esc(name(id))).join(' · ')}</span>`, span(r), cls)
        : card(i + 3, title, '–', 'None yet', 'Same five players, 2 games or more', cls)).join('')
    : '<p class="none">No team games here yet.</p>';
  $('records').innerHTML = RECORDS.filter(([k]) => data.records[k]).map(([k, title, f], i) => {
    const r = data.records[k];
    const line = r.player
      ? `${who(byId(r.player))}<span class="rec__on">on</span>${icon(r.champion)}`
      : `${r.win ? 'Victory' : 'Defeat'}, ${r.kills} kills to ${r.deaths} deaths`;
    return card(i, title, f(r.value), line, `${esc(queueName(r.queue))}, ${day(r.start)}`, k === 'deaths' ? 'is-loss' : '');
  }).join('');
}

/** Win rate by game length, weekday and start time. Bucketed here so days and hours are the viewer's own. */
const LENGTHS = [[0, 'Under 20 min'], [20, '20–25 min'], [25, '25–30 min'], [30, '30–35 min'], [35, '35–40 min'], [40, '40 min or more']];
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0]; // Monday first
const HOURS = [6, 9, 12, 15, 18, 21, 0, 3]; // three-hour blocks from the morning, so a late night stays together
const hour = (h) => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' });
/** Jungle presence from the per-player, per-role rows: by lane, by jungler of ours, and by laner. */
function renderJungle() {
  const rows = data.jungle;
  const sum = (rs, k) => rs.reduce((n, r) => n + (r[k] ?? 0), 0);
  const per = (n, d) => (d ? n / d : null);
  const share = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : '–');
  const small = (v, unit) => `${v == null ? '–' : v.toFixed(2)}<small>${unit}</small>`;
  const none = '<tbody><tr><td class="empty">No Summoner’s Rift games with a timeline read here yet.</td></tr></tbody>';

  // By lane: the lane's own player (supports get their row below), so a bot-lane gank counts once.
  const lanes = ROLES.filter(([r]) => ['TOP', 'MIDDLE', 'BOTTOM'].includes(r)).map(([role, label]) => {
    const rs = rows.filter((r) => r.role === role);
    const s = sum(rs, 'samples'), g = sum(rs, 'games');
    return { label, s, g, a: per(sum(rs, 'ally_near'), s), b: per(sum(rs, 'enemy_near'), s), gf: per(sum(rs, 'gank_kills'), g), ga: per(sum(rs, 'ganked'), g) };
  }).filter((l) => l.s);
  $('jg-lanes').innerHTML = lanes.length
    ? `<thead><tr><th>Lane</th><th>Ally jungler near</th><th>Enemy jungler near</th><th class="mid">Ally vs enemy</th><th>Net</th><th>Ganks for</th><th>Ganks against</th></tr></thead>
      <tbody>${lanes.map((l, i) => `<tr class="${rise()}" style="--i:${i}"><td><b>${l.label}</b></td>
        <td>${share(l.a * l.s, l.s)}<small>of laning minutes</small></td><td>${share(l.b * l.s, l.s)}<small>of laning minutes</small></td>
        <td class="mid"><div class="vs"><span class="us" style="width:${l.a * 200}%"></span><span class="them" style="width:${l.b * 200}%"></span></div></td>
        <td class="net ${l.a >= l.b ? 'up' : 'down'}"><b>${l.a >= l.b ? '+' : '−'}${Math.round(Math.abs(l.a - l.b) * 100)} pts</b></td>
        <td>${small(l.gf, 'a game')}</td><td>${small(l.ga, 'a game')}</td></tr>`).join('')}</tbody>`
    : none;

  const jgs = rows.filter((r) => r.role === 'JUNGLE' && r.games >= MIN_JUNGLE_GAMES).sort((x, y) => y.games - x.games);
  $('jg-junglers').innerHTML = jgs.length
    ? `<thead><tr><th>Jungler</th><th>Games</th><th>Top · Mid · Bot</th><th>Ganks a game</th><th>Win</th></tr></thead>
      <tbody>${jgs.map((r, i) => {
        const split = ['top', 'mid', 'bot'].map((k) => per(r[k], r.top + r.mid + r.bot) ?? 0);
        return `<tr class="${rise()}" style="--i:${i}"><td class="player">${who(byId(r.player))}</td><td>${r.games}</td>
          <td><div class="split">${split.map((x) => `<span style="width:${x * 100}%"></span>`).join('')}</div><small>${split.map((x) => `${Math.round(x * 100)}%`).join(' · ')}</small></td>
          <td>${fix(r.gank_kills / r.games)}</td><td>${pct(r.wins, r.games)}</td></tr>`;
      }).join('')}</tbody>`
    : none;

  // Each player over every lane they played; "lane" is the one they played most.
  const laners = [...Map.groupBy(rows.filter((r) => r.role !== 'JUNGLE'), (r) => r.player)].map(([player, rs]) => {
    const t = Object.fromEntries(['games', 'wins', 'samples', 'ally_near', 'enemy_near', 'ganked', 'gank_kills', 'pressed', 'pressed_wins'].map((k) => [k, sum(rs, k)]));
    return { player, lane: rs.reduce((x, y) => (y.games > x.games ? y : x)).role, ...t };
  }).filter((r) => r.games >= MIN_JUNGLE_GAMES).sort((x, y) => y.games - x.games);
  $('jg-laners').innerHTML = laners.length
    ? `${head('jg-laners', LANER_COLS)}
      <tbody>${sortRows('jg-laners', LANER_COLS, laners).map((r, i) => `<tr class="${rise()}" style="--i:${i}"><td class="player">${who(byId(r.player))}</td><td>${roleName(r.lane)}</td>
        <td>${share(r.ally_near, r.samples)}</td><td>${share(r.enemy_near, r.samples)}</td>
        <td>${small(per(r.ganked, r.games), 'a game')}</td><td>${small(per(r.gank_kills, r.games), 'a game')}</td>
        <td>${pct(r.pressed_wins, r.pressed)}<small>${r.pressed} games</small></td>
        <td>${pct(r.wins - r.pressed_wins, r.games - r.pressed)}<small>${r.games - r.pressed} games</small></td></tr>`).join('')}</tbody>`
    : none;
}

function renderTiming() {
  const tally = (keys, keyOf) => {
    const m = new Map(keys.map(([k, label]) => [k, { label, games: 0, wins: 0 }]));
    for (const g of data.games) { const b = m.get(keyOf(g)); b.games++; b.wins += g[2]; }
    return [...m.values()].filter((b) => b.games);
  };
  const cards = [
    ['Game length', tally(LENGTHS, ([, d]) => LENGTHS.findLast(([m]) => d >= m * 60)[0])],
    // 2 Jan 2000 was a Sunday, so 2 + d is weekday d.
    ['Day of the week', tally(WEEKDAYS.map((d) => [d, new Date(2000, 0, 2 + d).toLocaleDateString(undefined, { weekday: 'long' })]), ([t]) => new Date(t).getDay())],
    ['Start time', tally(HOURS.map((h) => [h, `${hour(h)} to ${hour((h + 3) % 24)}`]), ([t]) => Math.floor(new Date(t).getHours() / 3) * 3)],
  ];
  $('timing').innerHTML = data.games.length
    ? cards.map(([title, rows], i) => barCard(i, title, rows)).join('')
    : '<p class="none">No team games here yet.</p>';
}

/** Win-rate bars, [{ label, games, wins }], marking the best and worst row that has 3 games or more. */
function bars(rows) {
  const ranked = rows.filter((r) => r.games >= 3).sort((a, b) => rank(b) - rank(a));
  const mark = (r) => (ranked.length < 2 ? '' : r === ranked[0] ? 'is-best' : r === ranked.at(-1) ? 'is-worst' : '');
  return rows.map((r) => `<li class="${mark(r)}"
    title="${esc(r.label)}: ${r.wins} won, ${r.games - r.wins} lost"><b>${esc(r.label)}</b><em>${pct(r.wins, r.games)}</em>
    <span class="meter"><span style="--v:${r.wins / r.games}"></span></span><small>${r.games} games</small></li>`).join('');
}
const barCard = (i, title, rows, note = '') =>
  `<div class="card ${rise()}" style="--i:${i}"><h3>${title}${note ? `<small>${note}</small>` : ''}</h3><ol class="bars">${bars(rows)}</ol></div>`;
const tile = (title, value, note) => `<div class="tile"><h3>${title}</h3><p class="tile__v">${value}</p><p class="tile__sub">${note}</p></div>`;

/** Sessions: runs of games less than an hour apart (calc.js), over every team game in the mode. */
function renderSessions() {
  const s = sessionStats(data.games);
  const l2 = s.after.losses2;
  $('sess-tiles').innerHTML = s.sessions
    ? [tile('Sessions', s.sessions, `${fix(s.games / s.sessions)} games a session`),
      tile('Winning sessions', s.winning, `${s.losing} losing, ${s.even} even`),
      tile('After 2 losses in a row', pct(l2.w, l2.n), `won the next game, ${l2.n} games`)].join('')
    : '';
  const rows = (list) => list.map(([label, b]) => ({ label, games: b.n, wins: b.w })).filter((r) => r.games);
  const cards = [
    ['Game of the session', rows(['1st', '2nd', '3rd', '4th', '5th', '6th or later'].map((l, i) => [l, s.byIndex[i]]))],
    ['After the last game', rows([['After a win', s.after.win], ['After a loss', s.after.loss], ['After 2 wins in a row', s.after.wins2], ['After 2 losses in a row', l2]]), 'same session'],
    ['Session length', rows([['1 game', s.byLength[0]], ['2–3 games', s.byLength[1]], ['4–5 games', s.byLength[2]], ['6 or more', s.byLength[3]]]), 'win rate of their games'],
  ];
  $('sessions').innerHTML = s.sessions ? cards.map(([title, r, note], i) => barCard(i, title, r, note)).join('') : '<p class="none">No team games here yet.</p>';
}

/** Form: each player's rolling 20-game win rate or KDA over their last 100 games, one small chart each, all on one scale. */
const TREND_SIZE = 20;
const TREND_SHOWN = 100;
const TW = 260, TH = 84, TPAD = 40; // viewBox; the right TPAD holds the reference label
let trendView = 'wr';
function renderTrends() {
  for (const b of $('trend-views').children) b.setAttribute('aria-pressed', b.dataset.view === trendView);
  const wr = trendView === 'wr';
  const series = data.players.map((p) => {
    const r = rolling(data.form[p.player] ?? [], TREND_SIZE);
    return { p, v: (wr ? r.winRate : r.kda).slice(-TREND_SHOWN) };
  }).filter((s) => s.v.length >= 2);
  if (!series.length) return void ($('trends').innerHTML = `<p class="none">Form needs ${TREND_SIZE + 1} games or more by a player here.</p>`);
  const all = series.flatMap((s) => s.v);
  const [lo, hi] = wr ? [Math.min(0.3, Math.floor(Math.min(...all) * 10) / 10), Math.max(0.7, Math.ceil(Math.max(...all) * 10) / 10)]
    : [0, Math.ceil(Math.max(...all))];
  const ref = wr ? 0.5 : (data.team.kills + data.team.assists) / Math.max(data.team.deaths, 1);
  const fmt = (v) => (wr ? `${Math.round(v * 100)}%` : fix(v, 2));
  const y = (v) => TH - 6 - ((v - lo) / (hi - lo)) * (TH - 12);
  $('trends').innerHTML = series.map(({ p, v }, i) => {
    const x = (k) => (k / (v.length - 1)) * (TW - TPAD);
    const d = v.map((val, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)},${y(val).toFixed(1)}`).join('');
    const change = wr ? `${Math.round((v.at(-1) - v[0]) * 100)} pts` : fix(v.at(-1) - v[0], 2);
    const now = `${fmt(v.at(-1))} now · ${v.at(-1) >= v[0] ? '+' : '−'}${change.replace('-', '')}`;
    return `<div class="sm ${rise()}" style="--i:${i}"><h4><span>${esc(name(p.player))}</span><span data-now="${now}">${now}</span></h4>
      <svg viewBox="0 0 ${TW} ${TH}" data-player="${esc(p.player)}" role="img" aria-label="${esc(name(p.player))}: ${wr ? 'win rate' : 'KDA'} over the last ${TREND_SIZE} games, ${fmt(v[0])} to ${fmt(v.at(-1))}">
        <line class="axis" x1="0" x2="${TW - TPAD}" y1="${y(ref)}" y2="${y(ref)}"></line>
        <text class="tick" x="${TW - TPAD + 6}" y="${y(ref) + 3}">${wr ? '50%' : `team ${fix(ref, 1)}`}</text>
        <path d="${d}" fill="none" stroke="var(--mark-win)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"></path>
        <circle cx="${x(v.length - 1)}" cy="${y(v.at(-1))}" r="4" fill="var(--mark-win)" stroke="var(--color-paper-3)" stroke-width="2"></circle>
        <rect width="${TW - TPAD}" height="${TH}" fill="transparent"></rect>
      </svg></div>`;
  }).join('');
  // Hover: the dot follows the pointer and the header reads that point.
  for (const svg of $('trends').querySelectorAll('svg')) {
    const v = series.find((s) => s.p.player === svg.dataset.player).v;
    const dot = svg.querySelector('circle'), label = svg.parentElement.querySelector('[data-now]');
    const x = (k) => (k / (v.length - 1)) * (TW - TPAD);
    svg.addEventListener('pointermove', (e) => {
      const r = svg.getBoundingClientRect();
      const k = Math.max(0, Math.min(v.length - 1, Math.round((((e.clientX - r.left) / r.width) * TW / (TW - TPAD)) * (v.length - 1))));
      dot.setAttribute('cx', x(k)); dot.setAttribute('cy', y(v[k]));
      label.textContent = `${fmt(v[k])} ${k === v.length - 1 ? 'now' : `${v.length - 1 - k} games ago`}`;
    });
    svg.addEventListener('pointerleave', () => {
      dot.setAttribute('cx', x(v.length - 1)); dot.setAttribute('cy', y(v.at(-1)));
      label.textContent = label.dataset.now;
    });
  }
}

/** Gold & objectives: gold leads and first objectives from the games whose timeline Riot had (src/flow.ts). */
const FIRST_NAMES = { blood: 'First blood', tower: 'First tower', dragon: 'First dragon', grubs: 'First Voidgrubs', herald: 'Rift Herald', baron: 'First Baron' };
const signedGold = (v) => (v == null ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${big(Math.abs(v))}`);
function renderFlow() {
  const f = data.flow;
  if (!f.games) {
    $('flow-tiles').innerHTML = '<p class="none">No Summoner’s Rift games with a timeline read here yet.</p>';
    for (const id of ['gold-line', 'gold-bars', 'firsts']) $(id).innerHTML = '';
    $('gold-read').textContent = '';
    return;
  }
  $('flow-tiles').innerHTML = [
    tile('Gold difference at 15:00', signedGold(f.at15.avg), `average, ${f.at15.n} games`),
    tile('Comebacks', pct(f.comeback.wins, f.comeback.n), `won, when 3,000+ behind at 15:00 (${f.comeback.n} games)`),
    tile('Throws', pct(f.throw.n - f.throw.wins, f.throw.n), `lost, when 3,000+ ahead at 15:00 (${f.throw.n} games)`),
  ].join('');
  $('gold-bars').innerHTML = bars(f.buckets.map((b) => ({ label: b.label, games: b.n, wins: b.wins })).filter((r) => r.games));
  drawGold(f.curve);
  const cell = (w, n) => (n ? heat(w, n, '') : '<td class="self">–</td>');
  $('firsts').innerHTML = `<thead><tr><th>Objective</th><th>We took it first</th><th>Win when we did</th><th>Win when they did</th></tr></thead>
    <tbody>${f.firsts.filter((r) => r.n).map((r, i) => `<tr class="${rise()}" style="--i:${i}"><td><b>${FIRST_NAMES[r.key]}</b></td>
      <td><b>${pct(r.took, r.n)}</b><small>${r.took} of ${r.n} games</small></td>${cell(r.tookWins, r.took)}${cell(r.otherWins, r.n - r.took)}</tr>`).join('')}</tbody>`;
}

/** Average gold difference a minute, wins and losses, with a crosshair that reads each minute. */
function drawGold({ win, loss }) {
  const W = 640, H = 280, L = 44, B = 24, R = 76;
  const last = Math.max(...[win, loss].map((c) => c.findLastIndex((v) => v != null)));
  const top = Math.max(2000, Math.ceil(Math.max(...[...win, ...loss].filter((v) => v != null).map(Math.abs)) / 2000) * 2000);
  const x = (m) => L + (m / Math.max(last, 1)) * (W - L - R), y = (v) => (H - B) / 2 - (v / top) * ((H - B) / 2 - 8);
  const path = (c) => c.map((v, m) => (v == null ? '' : `${m && c[m - 1] != null ? 'L' : 'M'}${x(m).toFixed(1)},${y(v).toFixed(1)}`)).join('');
  const ticks = [-top, -top / 2, 0, top / 2, top].map((v) => `<line class="axis" x1="${L}" x2="${x(last)}" y1="${y(v)}" y2="${y(v)}"${v ? ' opacity=".45"' : ''}></line>
    <text class="tick" x="${L - 8}" y="${y(v) + 3}" text-anchor="end">${signedGold(v)}</text>`).join('');
  const minutes = [0, 5, 10, 15, 20, 25, 30].filter((m) => m <= last).map((m) => `<text class="tick" x="${x(m)}" y="${H - 6}" text-anchor="middle">${m}:00</text>`).join('');
  const end = (c, color, word) => {
    const m = c.findLastIndex((v) => v != null);
    return m < 0 ? '' : `<circle cx="${x(m)}" cy="${y(c[m])}" r="4" fill="${color}" stroke="var(--color-paper-3)" stroke-width="2"></circle>
      <text x="${x(m) + 10}" y="${y(c[m]) + 4}" class="tick tick--ink">${word} ${signedGold(c[m])}</text>`;
  };
  const svg = $('gold-line');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('aria-label', `Average gold difference by minute: games we won end at ${signedGold(win[last])}, games we lost at ${signedGold(loss[last])}`);
  svg.innerHTML = ticks + minutes +
    `<path d="${path(win)}" fill="none" stroke="var(--mark-win)" stroke-width="2" stroke-linejoin="round"></path>
    <path d="${path(loss)}" fill="none" stroke="var(--mark-loss)" stroke-width="2" stroke-linejoin="round"></path>` +
    end(win, 'var(--mark-win)', 'Won') + end(loss, 'var(--mark-loss)', 'Lost') +
    `<line class="cross" x1="0" x2="0" y1="8" y2="${H - B}"></line><rect x="${L}" width="${W - L - R}" height="${H}" fill="transparent"></rect>`;
  const read = $('gold-read'), cross = svg.querySelector('.cross');
  const idle = 'Point at the chart to read a minute.';
  read.textContent = idle;
  svg.onpointermove = (e) => {
    const r = svg.getBoundingClientRect();
    const m = Math.max(0, Math.min(last, Math.round((((e.clientX - r.left) / r.width) * W - L) / (W - L - R) * last)));
    cross.setAttribute('x1', x(m)); cross.setAttribute('x2', x(m)); cross.classList.add('is-on');
    read.textContent = `${m}:00 · games we won ${signedGold(win[m])} · games we lost ${signedGold(loss[m])}`;
  };
  svg.onpointerleave = () => { cross.classList.remove('is-on'); read.textContent = idle; };
}

/** Deaths: fetched when the tab opens (it's too big for the minute refresh), binned on the map by the server. */
let deathWho = '';
let deathPhase = 'all';
let deathData = null; // { key, body }: refetched when the mode or the game count changes
async function loadDeaths() {
  const key = `${queue}|${data.team.games}`;
  if (deathData?.key !== key) {
    try {
      const r = await fetch(`/api/deaths${queue ? `?queue=${encodeURIComponent(queue)}` : ''}`);
      if (!r.ok) throw new Error(String(r.status));
      const body = await r.json();
      if (key !== `${queue}|${data.team.games}`) return; // the mode changed meanwhile; its own load draws
      deathData = { key, body };
    } catch {
      $('zones').innerHTML = '<tbody><tr><td class="empty">The death map didn’t load. It tries again with the next refresh.</td></tr></tbody>';
      return;
    }
  }
  renderDeaths();
}
const PHASES = { all: 'whole game', 0: 'laning, to 14:00', 1: 'mid game, 14 to 25 min', 2: 'late game, after 25 min' };
function renderDeaths() {
  const { grid, bins } = deathData.body;
  const who = [...new Set(bins.map((b) => b[0]))].sort((p, q) => data.players.findIndex((x) => x.player === p) - data.players.findIndex((x) => x.player === q));
  if (deathWho && !who.includes(deathWho)) deathWho = '';
  $('death-who').innerHTML = ['', ...who].map((p) => `<button type="button" data-p="${esc(p)}" aria-pressed="${p === deathWho}">${p ? esc(name(p)) : 'Everyone'}</button>`).join('');
  for (const b of $('death-phase').children) b.setAttribute('aria-pressed', b.dataset.phase === deathPhase);
  if (ddragon) $('map-img').src = `https://ddragon.leagueoflegends.com/cdn/${ddragon}/img/map/map11.png`;
  const cells = new Map();
  for (const [p, i, j, phase, n] of bins) {
    if ((deathWho && p !== deathWho) || (deathPhase !== 'all' && phase !== Number(deathPhase))) continue;
    cells.set(j * grid + i, (cells.get(j * grid + i) ?? 0) + n);
  }
  // One hue, more is stronger; j counts up from the bottom, the canvas down from the top.
  const cv = $('death-heat'), g = cv.getContext('2d'), size = cv.width / grid;
  g.clearRect(0, 0, cv.width, cv.height);
  const max = Math.max(1, ...cells.values());
  const byZone = new Map(ZONES.map((z) => [z, 0]));
  for (const [k, n] of cells) {
    const i = k % grid, j = Math.floor(k / grid);
    g.fillStyle = `rgb(223 105 94 / ${(0.12 + 0.83 * (n / max) ** 0.7).toFixed(3)})`;
    g.beginPath(); g.roundRect(i * size + 1, (grid - 1 - j) * size + 1, size - 2, size - 2, 3); g.fill();
    const z = zone((i + 0.5) / grid, (j + 0.5) / grid);
    byZone.set(z, byZone.get(z) + n);
  }
  const total = [...cells.values()].reduce((a, b) => a + b, 0);
  const top = [...byZone].sort((a, b) => b[1] - a[1])[0];
  cv.setAttribute('aria-label', total ? `Death map: ${total} deaths, the most in ${top[0].toLowerCase()} (${pct(top[1], total)})` : 'Death map: no deaths');
  $('zones-title').textContent = `By area · ${deathWho ? name(deathWho) : 'Everyone'}, ${PHASES[deathPhase]}`;
  $('zones').innerHTML = total
    ? `<thead><tr><th>Area</th><th>Deaths</th><th>Share</th></tr></thead><tbody>${ZONES.map((z) => `<tr><td>${z}</td><td>${byZone.get(z)}</td>
      <td>${pct(byZone.get(z), total)}<span class="meter"><span style="--v:${byZone.get(z) / total}"></span></span></td></tr>`).join('')}</tbody>`
    : '<tbody><tr><td class="empty">No Summoner’s Rift deaths here yet.</td></tr></tbody>';
}

/** Counters: two views (team and roles together, or by player), picked in the row of buttons above the cards. */
let counterView = params.get('view') === 'players' ? 'players' : 'team';
const COUNTER_NOTES = {
  team: 'Enemy champions we beat less than half the time, worst first, with more games weighing more. The team card needs 3 games against a champion; each role card counts only the lane opponent and needs 2. Arena is left out: a lobby holds teams we never fought.',
  players: 'The lane opponents each player beats least, worst first, with more games weighing more. Needs 2 games against a champion.',
};
function renderCounters() {
  const { counters, players } = data;
  // One card per group: [heading html, side label, rows, wide]. The team card spans the row, its champions in columns.
  const cards = {
    team: [['Whole team', 'any enemy', counters.team, true], ...ROLES.map(([k, label]) => [esc(label), 'lane opponent', counters.roles.filter((r) => r.k === k)])],
    players: players.map((p) => [who(p), '', counters.players.filter((r) => r.k === p.player)]),
  }[counterView];
  $('counters-note').textContent = COUNTER_NOTES[counterView];
  $('counters').innerHTML = cards.map(([title, side, rows, wide], i) => `<div class="card${wide ? ' card--wide' : ''} ${rise()}" style="--i:${i}">
    <h3>${title}<small>${esc(side)}</small></h3>
    ${rows.length
      ? `<ol>${rows.map((r) => `<li title="${esc(r.champion)}: ${r.wins} won, ${r.games - r.wins} lost">${icon(r.champion)}<b>${esc(r.champion)}</b>
          <em>${pct(r.wins, r.games)}</em><span class="meter"><span style="--v:${r.wins / r.games}"></span></span><small>${r.games} games</small></li>`).join('')}</ol>`
      : '<p class="none">No champion beats us that often yet.</p>'}
  </div>`).join('');
}

/** Form: a line that steps up for each win and down for each loss, oldest game on the left. */
function renderForm(animate = motion) {
  const plot = $('form');
  const games = [...data.recent].reverse();
  const W = plot.clientWidth, H = 96, P = 7;
  if (!W) return;
  let run = 0;
  const pts = [0, ...games.map((g) => (run += g.win ? 1 : -1))];
  const top = Math.max(1, ...pts.map(Math.abs));
  const x = (i) => P + (i / Math.max(pts.length - 1, 1)) * (W - 2 * P);
  const y = (v) => H / 2 - (v / top) * (H / 2 - P);
  const wins = games.filter((g) => g.win).length;
  // Dots shrink when games crowd a narrow screen, so the line still shows between them.
  const r = Math.min(5, Math.max(2.5, (x(1) - x(0)) / 4));
  plot.innerHTML = games.length
    ? `<svg class="${animate ? 'draw' : ''}" width="${W}" height="${H}" role="img" aria-label="Last ${games.length} games: ${wins} won, ${games.length - wins} lost, ending ${signed(run)}.">
      <line class="zero" x1="${P}" x2="${W - P}" y1="${y(0)}" y2="${y(0)}"/>
      <polyline class="line" points="${pts.map((v, i) => `${x(i)},${y(v)}`).join(' ')}"/>
      ${games.map((g, i) => {
        const res = g.placement != null ? `#${g.placement}` : g.win ? 'Victory' : 'Defeat';
        return `<circle class="${g.win ? 'win' : 'loss'}" cx="${x(i + 1)}" cy="${y(pts[i + 1])}" r="${r}"><title>${esc(`${res}, ${queueName(g.queue)}, ${day(g.start)}, ${g.kills}/${g.deaths}/${g.assists}`)}</title></circle>`;
      }).join('')}
    </svg>`
    : '<p class="empty">No team games here yet.</p>';
}

/** Cumulative LP over the last 30 days: a stepped line, since LP only moves when a game ends. */
const LP_DAYS = 30;
const signed = (n) => (n > 0 ? `+${n}` : String(n));
const when = (ms) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function renderLp() {
  const plot = $('lp-plot');
  const now = Date.now();
  let run = 0;
  const pts = data.lp.map((p) => ({ at: p.at, gain: p.gain, total: (run += p.gain) }));
  count($('lp-total'), 'lp', run, (v) => signed(Math.round(v)));
  $('lp-note').textContent = pts.length
    ? 'Each step is a sync that saw LP change after your 5-stack Flex or Ranked 5s games: the average change of the players it counted.'
    : 'Nothing yet. Riot keeps no LP history, so counting started with this version: each ranked game you play as a full stack adds a step.';
  const W = plot.clientWidth, H = 180, L = 40, R = 12, T = 10, B = 24;
  if (!W) return;
  // One even step per change: on a time axis each game day was a cliff after weeks of flat line.
  const x = (i) => L + ((i + 1) / (pts.length + 1)) * (W - L - R);
  // Nice round gridlines: steps of 10, 25, 50, 100... sized to the range, always including 0.
  const lo = Math.min(0, ...pts.map((p) => p.total)), hi = Math.max(0, ...pts.map((p) => p.total));
  const step = [10, 25, 50, 100, 250, 500, 1000].find((s) => (hi - lo) / s <= 4) ?? 2500;
  const y0 = Math.floor(lo / step) * step, y1 = Math.max(Math.ceil(hi / step) * step, y0 + step);
  const y = (v) => T + ((y1 - v) / (y1 - y0)) * (H - T - B);
  const ticks = [];
  for (let v = y0; v <= y1; v += step) ticks.push(v);
  // A day label under the first change of each day, skipping any that would crowd the one before.
  const days = [];
  pts.forEach((p, i) => { if (day(p.at) !== day(pts[i - 1]?.at ?? 0) && (!days.length || x(i) - x(days.at(-1)) > 48)) days.push(i); });
  const path = `M${L},${y(0)}${pts.map((p, i) => `H${x(i)}V${y(p.total)}`).join('')}H${W - R}`;
  plot.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="Cumulative LP a player from 5-stack ranked games over the last ${LP_DAYS} days: ${signed(run)} LP over ${pts.length} changes.">
    ${ticks.map((v) => `<line class="${v === 0 ? 'zero' : 'grid'}" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="tick" x="${L - 8}" y="${y(v)}" dy="0.32em" text-anchor="end">${signed(v)}</text>`).join('')}
    ${days.map((i) => `<text class="tick" x="${x(i)}" y="${H - 6}" text-anchor="middle">${day(pts[i].at) === day(now) ? 'Today' : day(pts[i].at)}</text>`).join('')}
    <path class="line" d="${path}"/>
    ${pts.map((p, i) => `<circle class="dot" cx="${x(i)}" cy="${y(p.total)}" r="3"/>`).join('')}
    <line class="cross" y1="${T}" y2="${H - B}" hidden/><circle class="focus" r="5" hidden/>
  </svg><div class="lp__tip" hidden></div>`;
  if (!pts.length) return;
  const svg = plot.querySelector('svg'), cross = svg.querySelector('.cross'), focus = svg.querySelector('.focus'), tip = plot.querySelector('.lp__tip');
  const hide = () => { cross.hidden = focus.hidden = tip.hidden = true; };
  // Hover anywhere on the plot: snap to the nearest step.
  svg.onpointermove = (e) => {
    const px = e.clientX - svg.getBoundingClientRect().left;
    const i = Math.min(pts.length - 1, Math.max(0, Math.round(((px - L) / (W - L - R)) * (pts.length + 1)) - 1));
    const p = pts[i], cx = x(i), cy = y(p.total);
    cross.setAttribute('x1', cx); cross.setAttribute('x2', cx);
    focus.setAttribute('cx', cx); focus.setAttribute('cy', cy);
    tip.innerHTML = `<b>${signed(p.total)} LP</b> total<br>${signed(p.gain)} LP · ${when(p.at)}`;
    tip.style.left = `${Math.min(Math.max(cx, 70), W - 70)}px`;
    tip.style.top = `${cy}px`;
    cross.hidden = focus.hidden = tip.hidden = false;
  };
  svg.onpointerleave = hide;
}

function moveInk() {
  const b = document.querySelector(`[data-group="${groupOf(tab)[0]}"]`);
  const ink = $('ink');
  ink.style.setProperty('--x', `${b.offsetLeft}px`);
  ink.style.setProperty('--w', b.offsetWidth);
}

function showTab(next, focus) {
  // Redraws call this too: only a real tab change fades the pane in.
  const changed = next !== tab;
  tab = next;
  const [group, label, subs] = groupOf(tab);
  lastPanel[group] = tab;
  for (const b of document.querySelectorAll('[role="tab"]')) {
    const on = b.dataset.group === group;
    b.setAttribute('aria-selected', on);
    b.tabIndex = on ? 0 : -1;
    if (on) b.setAttribute('aria-controls', `panel-${tab}`);
    else b.removeAttribute('aria-controls');
    if (on && focus) b.focus();
  }
  for (const id of TABS) {
    const pane = $(`panel-${id}`);
    pane.hidden = id !== tab;
    pane.classList.toggle('is-entering', id === tab && changed);
  }
  // A sub-tab with a view is on when its panel shows that view.
  const view = { pairs: pairView, counters: counterView };
  $('subtabs').setAttribute('aria-label', label);
  $('subtabs').innerHTML = subs.map(([name, panel, v]) => `<button type="button" data-panel="${panel}"${v ? ` data-view="${v}"` : ''}
    aria-pressed="${panel === tab && (!v || v === view[panel])}">${esc(name)}</button>`).join('');
  moveInk();
  saveUrl();
  if (tab === 'deaths' && data) loadDeaths();
}

$('queues').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.dataset.q === queue) return;
  queue = b.dataset.q;
  for (const x of $('queues').children) x.setAttribute('aria-pressed', x === b);
  saveUrl();
  load(true);
});

const tabs = document.querySelector('[role="tablist"]');
// A top tab opens the sub-tab it last showed, else its first.
const openGroup = (i, focus) => { const [g, , subs] = GROUPS[i]; showTab(lastPanel[g] ?? subs[0][1], focus); };
tabs.addEventListener('click', (e) => {
  const b = e.target.closest('[role="tab"]');
  if (b && b.dataset.group !== groupOf(tab)[0]) openGroup(GROUPS.findIndex(([g]) => g === b.dataset.group), false);
});
tabs.addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  openGroup((GROUPS.indexOf(groupOf(tab)) + step + GROUPS.length) % GROUPS.length, true);
});
$('subtabs').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const { panel, view } = b.dataset;
  if (panel === 'pairs') pairView = view;
  if (panel === 'counters') counterView = view;
  showTab(panel, false);
  if (data && panel === 'pairs') renderPairViews();
  if (data && panel === 'counters') renderCounters();
});
$('retry').addEventListener('click', () => load(true));
$('trend-views').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.dataset.view === trendView) return;
  trendView = b.dataset.view;
  if (data) renderTrends();
});
$('death-who').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || !deathData) return;
  deathWho = b.dataset.p;
  renderDeaths();
});
$('death-phase').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || !deathData) return;
  deathPhase = b.dataset.phase;
  renderDeaths();
});
for (const t of ['players', 'shares', 'jg-laners']) {
  $(t).addEventListener('click', (e) => {
    const b = e.target.closest('.sort');
    if (!b) return;
    const { col } = b.dataset;
    const s = sorts[t];
    // First tap: names A to Z, numbers highest first. Next tap flips.
    sorts[t] = s?.col === col ? { col, dir: -s.dir } : { col, dir: ['Player', 'Lane'].includes(col) ? 1 : -1 };
    if (t === 'jg-laners') renderJungle();
    else renderTables();
    $(t).querySelector(`[data-col="${CSS.escape(col)}"]`).focus();
  });
}
for (const pane of document.querySelectorAll('.pane')) pane.addEventListener('animationend', (e) => e.target === pane && pane.classList.remove('is-entering'));

addEventListener('resize', () => { moveInk(); if (data) { renderLp(); renderForm(false); } });
document.fonts?.ready.then(moveInk);
addEventListener('scroll', () => $('bar').classList.toggle('is-scrolled', scrollY > 4), { passive: true });

showTab(tab, false);
load();
setInterval(load, 60_000);
