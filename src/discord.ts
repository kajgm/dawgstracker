// Posts each new team game to a Discord channel through a webhook.
import type { Extracted, StatRow } from './extract.ts';
import { queueName } from '../public/queues.js';

const WIN = 0x3ba55d;
const LOSS = 0xed4245;
const name = (riotId: string) => riotId.split('#')[0];
// Riot names can hold Discord markdown characters.
const md = (s: string) => s.replace(/[\\*_~`|>]/g, '\\$&');
const kda = (r: StatRow) => (r.kills + r.assists) / Math.max(r.deaths, 1);

// MVP: each stat as the player's share of the team's total, weighted. Shares keep every mode and game length on one
// scale and cap any one stat, so a deathless support's huge KDA can't win alone. A stat the team has none of (towers in Arena) counts for nobody.
const WEIGHTS: [(r: StatRow) => number, number][] = [
  [kda, 0.25], [(r) => r.damage, 0.2], [(r) => r.vision, 0.15], [(r) => r.taken, 0.1],
  [(r) => r.objDamage, 0.1], [(r) => r.towerDamage, 0.1], [(r) => r.cs, 0.1],
];
export function mvpScore(r: StatRow, team: StatRow[]) {
  return WEIGHTS.reduce((s, [f, w]) => {
    const total = team.reduce((n, x) => n + f(x), 0);
    return s + (total ? (w * f(r)) / total : 0);
  }, 0);
}
const mins = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** One Discord embed per team of ours in the match. */
export function gameEmbeds(ex: Extracted) {
  return ex.teams.map((t) => {
    const rows = ex.rows.filter((r) => r.team === t.team);
    const line = (r: (typeof rows)[number]) => `**${md(name(r.player))}** ${md(r.champion)} ${r.kills}/${r.deaths}/${r.assists}`;
    const mvp = rows.reduce((a, b) => (mvpScore(b, rows) > mvpScore(a, rows) ? b : a));
    const feeder = rows.reduce((a, b) => (b.deaths > a.deaths ? b : a));
    const result = t.placement != null ? `#${t.placement} place` : t.win ? 'Victory' : 'Defeat';
    return {
      title: `${result} · ${queueName(ex.queueId)}`,
      color: t.win ? WIN : LOSS,
      description: rows.map(line).join('\n'),
      fields: [
        { name: 'MVP', value: `${md(name(mvp.player))}, ${md(mvp.champion)} ${mvp.kills}/${mvp.deaths}/${mvp.assists}`, inline: true },
        ...(feeder.deaths ? [{ name: 'Most deaths', value: `${md(name(feeder.player))}, ${feeder.deaths}`, inline: true }] : []),
      ],
      footer: { text: `${mins(ex.duration)} · team ${t.kills}/${t.deaths}/${t.assists}` },
      timestamp: new Date(ex.start + ex.duration * 1000).toISOString(),
    };
  });
}

/** Posts the games oldest first; a failure is logged and never fails the sync. */
export async function postGames(webhook: string, games: Extracted[]) {
  for (const ex of [...games].sort((a, b) => a.start - b.start)) {
    try {
      const res = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Discord takes up to 10 embeds a message; Arena can have a few teams of ours, never that many.
        body: JSON.stringify({ embeds: gameEmbeds(ex), allowed_mentions: { parse: [] } }),
        signal: AbortSignal.timeout(10_000),
      });
      // Never log the webhook URL: it is the credential.
      if (!res.ok) console.error(`discord post failed: ${res.status}`);
    } catch (err) {
      console.error('discord post failed:', err instanceof Error ? err.message : err);
    }
    await new Promise((r) => setTimeout(r, 1000)); // well under a webhook's 5 posts per 2 s
  }
}
