// Posts each new team game to a Discord channel through a webhook.
import { mvpOf, type Extracted } from './extract.ts';
import type { tiltedIn } from './db.ts';
import { queueName } from '../public/queues.js';

const WIN = 0x3ba55d;
const LOSS = 0xed4245;
const name = (riotId: string) => riotId.split('#')[0];
// Riot names can hold Discord markdown characters.
const md = (s: string) => s.replace(/[\\*_~`|>]/g, '\\$&');
const mins = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

type Tilted = ReturnType<typeof tiltedIn>;

/** One Discord embed per team of ours in the match. */
export function gameEmbeds(ex: Extracted, tilted: Tilted = [], norms?: Map<string, number>) {
  return ex.teams.map((t) => {
    const rows = ex.rows.filter((r) => r.team === t.team);
    const line = (r: (typeof rows)[number]) => `**${md(name(r.player))}** ${md(r.champion)} ${r.kills}/${r.deaths}/${r.assists}`;
    const mvp = mvpOf(rows, norms);
    const feeder = rows.reduce((a, b) => (b.deaths > a.deaths ? b : a));
    const tilts = tilted.filter((x) => rows.some((r) => r.player === x.player));
    const result = t.placement != null ? `#${t.placement} place` : t.win ? 'Victory' : 'Defeat';
    return {
      title: `${result} · ${queueName(ex.queueId)}`,
      color: t.win ? WIN : LOSS,
      description: rows.map(line).join('\n'),
      fields: [
        { name: 'MVP', value: `${md(name(mvp.player))}, ${md(mvp.champion)} ${mvp.kills}/${mvp.deaths}/${mvp.assists}`, inline: true },
        ...(feeder.deaths ? [{ name: 'Most deaths', value: `${md(name(feeder.player))}, ${feeder.deaths}`, inline: true }] : []),
        ...(tilts.length ? [{ name: 'Tilted', value: tilts.map((x) => `${md(name(x.player))} from ${x.from_min}:00, ${x.kills}/${x.deaths}/${x.assists} for ${x.to_min - x.from_min} min`).join('\n'), inline: false }] : []),
      ],
      footer: { text: `${mins(ex.duration)} · team ${t.kills}/${t.deaths}/${t.assists}` },
      timestamp: new Date(ex.start + ex.duration * 1000).toISOString(),
    };
  });
}

/** Posts the games oldest first; a failure is logged and never fails the sync. */
/** `norms`: each role's average MVP score (mvpNorms), so the post names the same MVP as the page. */
export async function postGames(webhook: string, games: { ex: Extracted; tilted: Tilted }[], norms?: Map<string, number>) {
  for (const { ex, tilted } of [...games].sort((a, b) => a.ex.start - b.ex.start)) {
    try {
      const res = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Discord takes up to 10 embeds a message; Arena can have a few teams of ours, never that many.
        body: JSON.stringify({ embeds: gameEmbeds(ex, tilted, norms), allowed_mentions: { parse: [] } }),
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
