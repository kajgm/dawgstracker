const QUEUES = {
  400: 'Normal Draft', 420: 'Ranked Solo/Duo', 430: 'Normal Blind', 440: 'Ranked Flex', 450: 'ARAM',
  480: 'Swiftplay', 490: 'Quickplay', 700: 'Clash', 720: 'ARAM Clash', 900: 'ARURF', 1020: 'One for All',
  1300: 'Nexus Blitz', 1400: 'Ultimate Spellbook', 1700: 'Arena', 1710: 'Arena', 1900: 'URF',
  2300: 'Brawl', 2400: 'ARAM Mayhem',
};
const queueName = (id) => QUEUES[id] ?? (id >= 800 && id < 900 ? 'Co-op vs AI' : `Queue ${id}`);

const $ = (id) => document.getElementById(id);
const name = (riotId) => riotId.split('#')[0];
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const big = (n) => (n == null ? '–' : compact.format(n));
const small = (n) => (n == null ? '–' : Number(n).toFixed(1));
// [column, header, format for the per-game average]
const SHARE_COLS = [
  ['damage', 'Damage', big], ['taken', 'Dmg taken', big], ['gold', 'Gold', big], ['cs', 'CS', big],
  ['kills', 'Kills', small], ['obj_damage', 'Objective dmg', big], ['tower_damage', 'Tower dmg', big],
  ['wards_placed', 'Wards placed', small], ['wards_killed', 'Wards cleared', small],
  ['control_wards', 'Control wards', small], ['vision', 'Vision', small],
];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fix = (n, d = 1) => (n == null ? '–' : Number(n).toFixed(d));
const int = (n) => (n == null ? '–' : Math.round(n).toLocaleString());
const pct = (w, g) => (g ? `${Math.round((100 * w) / g)}%` : '–');
const kda = (k, d, a) => (k == null ? '–' : fix((k + a) / Math.max(d, 1), 2));
const mins = (s) => (s == null ? '–' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`);
const ago = (iso) => {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

// Champion icons from Riot's Data Dragon CDN; the match API's names match its file names except these.
let ddragon = null;
fetch('https://ddragon.leagueoflegends.com/api/versions.json')
  .then((r) => r.json())
  .then((v) => { ddragon = v[0]; render(); })
  .catch(() => {});
const ICON_NAMES = { FiddleSticks: 'Fiddlesticks' };
const icon = (champ) =>
  ddragon
    ? `<img class="champ" loading="lazy" alt="${esc(champ)}" title="${esc(champ)}" onerror="this.style.visibility='hidden'"
        src="https://ddragon.leagueoflegends.com/cdn/${ddragon}/img/champion/${encodeURIComponent(ICON_NAMES[champ] ?? champ)}.png">`
    : `<span class="champ" title="${esc(champ)}"></span>`;

let queue = new URLSearchParams(location.search).get('queue') ?? '';
let data = null;

async function load() {
  try {
    const r = await fetch(`/api/stats${queue ? `?queue=${encodeURIComponent(queue)}` : ''}`);
    if (!r.ok) throw new Error(r.status);
    data = await r.json();
    render();
  } catch {
    $('sync').textContent = 'Could not load stats.';
    $('sync').className = 'sync error';
  }
}

function render() {
  if (!data) return;
  const { team: t, players, recent, queues, sync } = data;

  const s = $('sync');
  s.className = sync.lastError ? 'sync error' : 'sync';
  s.textContent = sync.running
    ? `Syncing… ${sync.done}/${sync.total || '?'} matches checked`
    : sync.lastError ?? (sync.lastSync ? `Updated ${ago(sync.lastSync)}` : 'Waiting for first sync');

  const total = queues.reduce((n, q) => n + q.games, 0);
  $('queues').innerHTML = [{ queue: '', games: total }, ...queues]
    .map((q) => `<button data-q="${q.queue}" aria-pressed="${String(q.queue) === queue}">${q.queue === '' ? 'All modes' : esc(queueName(q.queue))}<span>${q.games}</span></button>`)
    .join('');

  const tiles = [
    ['Games', int(t.games)],
    ['Win rate', pct(t.wins, t.games)],
    ['Record', t.games ? `${t.wins}–${t.games - t.wins}` : '–'],
    ['Team KDA', kda(t.kills, t.deaths, t.assists)],
    ['Kills / game', fix(t.kills)],
    ['Deaths / game', fix(t.deaths)],
    ['Assists / game', fix(t.assists)],
    ['Damage / game', int(t.damage)],
    ['Gold / game', int(t.gold)],
    ['Avg length', mins(t.duration)],
  ];
  if (t.towers != null) tiles.push(['Towers / game', fix(t.towers)], ['Dragons / game', fix(t.dragons)], ['Barons / game', fix(t.barons)]);
  if (t.placement != null) tiles.push(['Arena avg place', fix(t.placement)]);
  $('tiles').innerHTML = tiles.map(([k, v]) => `<div class="tile"><b>${v}</b><small>${k}</small></div>`).join('');

  $('players').innerHTML = players.length
    ? `<thead><tr><th>Player</th><th>Games</th><th>Win</th><th>KDA</th><th>K / D / A</th><th>KP</th><th>Dmg/min</th><th>Gold/min</th><th>CS/min</th><th>Vision</th><th>Top champs</th></tr></thead>
      <tbody>${players.map((p) => `<tr>
        <td>${esc(p.player.split('#')[0])}</td><td>${p.games}</td><td>${pct(p.wins, p.games)}</td>
        <td>${kda(p.kills, p.deaths, p.assists)}</td><td>${fix(p.kills)} / ${fix(p.deaths)} / ${fix(p.assists)}</td>
        <td>${p.kp == null ? '–' : `${Math.round(p.kp * 100)}%`}</td><td>${int(p.dpm)}</td><td>${int(p.gpm)}</td>
        <td>${fix(p.cspm)}</td><td>${fix(p.vision)}</td>
        <td class="champs">${p.champions.map((c) => `<span title="${esc(c.champion)}: ${c.games} games, ${pct(c.wins, c.games)} win">${icon(c.champion)}</span>`).join('')}</td>
      </tr>`).join('')}</tbody>`
    : `<tbody><tr><td class="empty">No team games yet${sync.running ? ' — the first sync can take a while.' : '.'}</td></tr></tbody>`;

  // Columns no player has a share in (e.g. towers in Arena) are left out.
  const cols = SHARE_COLS.filter(([c]) => players.some((p) => p[`${c}_share`] != null));
  $('shares').innerHTML = players.length
    ? `<thead><tr><th>Player</th>${cols.map(([, label]) => `<th>${label}</th>`).join('')}</tr></thead>
      <tbody>${players.map((p) => `<tr><td>${esc(name(p.player))}</td>${cols.map(([c, , f]) => {
        const s = p[`${c}_share`];
        return `<td>${s == null ? '–' : `<b>${Math.round(s * 100)}%</b>`}<small>${f(p[`${c}_avg`])}</small></td>`;
      }).join('')}</tr>`).join('')}</tbody>`
    : '';

  const pair = new Map(data.pairs.flatMap((r) => [[`${r.a}|${r.b}`, r], [`${r.b}|${r.a}`, r]]));
  const best = data.pairs.filter((r) => r.games >= 3).sort((x, y) => y.wins / y.games - x.wins / x.games || y.games - x.games)[0];
  $('best').textContent = best
    ? `Best pair: ${name(best.a)} + ${name(best.b)}, ${pct(best.wins, best.games)} in ${best.games} games.`
    : 'Pairs need 3 games together to rank.';
  $('pairs').innerHTML = players.length > 1
    ? `<thead><tr><th></th>${players.map((p) => `<th>${esc(name(p.player))}</th>`).join('')}</tr></thead>
      <tbody>${players.map((a) => `<tr><th>${esc(name(a.player))}</th>${players.map((b) => {
        if (a.player === b.player) return `<td class="self" title="${esc(name(a.player))} overall"><b>${pct(a.wins, a.games)}</b><small>${a.games} games</small></td>`;
        const r = pair.get(`${a.player}|${b.player}`);
        if (!r) return '<td class="self">–</td>';
        const wr = r.wins / r.games;
        // Diverging around 50%; fades toward the panel color when there are few games.
        const alpha = (Math.min(1, Math.abs(wr - 0.5) / 0.25) * Math.min(1, r.games / 10) * 0.55).toFixed(2);
        return `<td style="background: rgb(var(--${wr >= 0.5 ? 'up' : 'down'}) / ${alpha})"
          title="${esc(name(a.player))} + ${esc(name(b.player))}: ${r.wins}–${r.games - r.wins} (${pct(r.wins, r.games)})"><b>${pct(r.wins, r.games)}</b><small>${r.games} games</small></td>`;
      }).join('')}</tr>`).join('')}</tbody>`
    : '';

  $('recent').innerHTML = recent
    .map((g) => `<li class="${g.win ? 'win' : ''}">
      <div class="meta"><b>${g.placement != null ? `#${g.placement}` : g.win ? 'Victory' : 'Defeat'} · ${esc(queueName(g.queue))}</b>
        <small>${new Date(g.start).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · ${mins(g.duration)} · ${g.kills}/${g.deaths}/${g.assists}</small></div>
      <div class="roster">${g.players.map((p) => `<span>${icon(p.champion)} ${esc(p.player.split('#')[0])} <em>${p.kills}/${p.deaths}/${p.assists}</em></span>`).join('')}</div>
    </li>`)
    .join('');
}

$('queues').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  queue = b.dataset.q;
  history.replaceState(null, '', queue ? `?queue=${queue}` : '/');
  load();
});

load();
setInterval(load, 60_000);
