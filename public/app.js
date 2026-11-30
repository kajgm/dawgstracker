const QUEUES = {
  400: 'Normal Draft', 420: 'Ranked Solo/Duo', 430: 'Normal Blind', 440: 'Ranked Flex', 450: 'ARAM',
  480: 'Swiftplay', 490: 'Quickplay', 700: 'Clash', 720: 'ARAM Clash', 900: 'ARURF', 1020: 'One for All',
  1300: 'Nexus Blitz', 1400: 'Ultimate Spellbook', 1700: 'Arena', 1710: 'Arena', 1900: 'URF',
  2300: 'Brawl', 2400: 'ARAM Mayhem',
};
const queueName = (id) => QUEUES[id] ?? (id >= 800 && id < 900 ? 'Co-op vs AI' : `Queue ${id}`);

const $ = (id) => document.getElementById(id);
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
