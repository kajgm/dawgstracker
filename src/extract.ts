// Pure: decides whether a match counts and pulls out the numbers we keep.

export interface Participant {
  puuid: string;
  teamId: number;
  playerSubteamId?: number;
  placement?: number;
  win: boolean;
  championName: string;
  /** TOP, JUNGLE, MIDDLE, BOTTOM or UTILITY; empty outside Summoner's Rift. */
  teamPosition?: string;
  profileIcon: number;
  kills: number;
  deaths: number;
  assists: number;
  totalDamageDealtToChampions: number;
  goldEarned: number;
  totalMinionsKilled: number;
  neutralMinionsKilled: number;
  visionScore: number;
  totalDamageTaken: number;
  damageDealtToObjectives: number;
  damageDealtToTurrets: number;
  wardsPlaced: number;
  wardsKilled: number;
  visionWardsBoughtInGame: number;
  gameEndedInEarlySurrender?: boolean;
}

export interface Match {
  metadata: { matchId: string };
  info: {
    queueId: number;
    mapId: number;
    gameStartTimestamp: number;
    gameDuration: number; // seconds
    participants: Participant[];
    teams: { teamId: number; objectives?: Record<string, { kills: number }> }[];
  };
}

export interface TeamRow {
  team: string;
  win: number;
  placement: number | null;
  kills: number;
  deaths: number;
  assists: number;
  damage: number;
  gold: number;
  towers: number | null;
  dragons: number | null;
  barons: number | null;
}

export interface StatRow {
  player: string;
  team: string;
  champion: string;
  role: string | null;
  icon: number;
  kills: number;
  deaths: number;
  assists: number;
  damage: number;
  gold: number;
  cs: number;
  vision: number;
  taken: number;
  objDamage: number;
  towerDamage: number;
  wardsPlaced: number;
  wardsKilled: number;
  controlWards: number;
}

export interface Extracted {
  queueId: number;
  mapId: number;
  start: number;
  duration: number;
  teams: TeamRow[];
  rows: StatRow[];
  /** Everyone each of our teams played against, for the counters. */
  foes: { team: string; champion: string; role: string | null }[];
}

export const ARENA_MAP = 30;
const sum = (ps: Participant[], f: (p: Participant) => number) => ps.reduce((n, p) => n + f(p), 0);

/**
 * Returns the match's teams made up only of listed players (puuid -> player name),
 * or null when there are none. A team is a side (teamId), or a team in Arena (playerSubteamId), whatever its size.
 */
export function extract(match: Match, players: Map<string, string>): Extracted | null {
  const { info } = match;
  const ps = info.participants;
  // Customs (queue 0) can put friends on both sides; remakes would skew every average.
  if (info.queueId === 0 || ps.some((p) => p.gameEndedInEarlySurrender)) return null;

  const arena = info.mapId === ARENA_MAP;
  const groups = new Map<string, Participant[]>();
  for (const p of ps) {
    const key = arena ? `s${p.playerSubteamId}` : String(p.teamId);
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }

  const teams: TeamRow[] = [];
  const rows: StatRow[] = [];
  const foes: Extracted['foes'] = [];
  for (const [team, members] of groups) {
    if (members.length < 2 || !members.every((p) => players.has(p.puuid))) continue;
    const obj = arena ? undefined : info.teams.find((t) => t.teamId === members[0].teamId)?.objectives;
    const placement = arena ? (members[0].placement ?? null) : null;
    teams.push({
      team,
      // Arena: finishing in the top half of the teams counts as a win, however many teams the match had.
      win: Number(arena ? placement !== null && placement <= groups.size / 2 : members[0].win),
      placement,
      kills: sum(members, (p) => p.kills),
      deaths: sum(members, (p) => p.deaths),
      assists: sum(members, (p) => p.assists),
      damage: sum(members, (p) => p.totalDamageDealtToChampions),
      gold: sum(members, (p) => p.goldEarned),
      towers: obj?.tower?.kills ?? null,
      dragons: obj?.dragon?.kills ?? null,
      barons: obj?.baron?.kills ?? null,
    });
    for (const p of members) {
      rows.push({
        player: players.get(p.puuid)!,
        team,
        champion: p.championName,
        role: p.teamPosition || null,
        icon: p.profileIcon,
        kills: p.kills,
        deaths: p.deaths,
        assists: p.assists,
        damage: p.totalDamageDealtToChampions,
        gold: p.goldEarned,
        cs: p.totalMinionsKilled + p.neutralMinionsKilled,
        vision: p.visionScore,
        taken: p.totalDamageTaken,
        objDamage: p.damageDealtToObjectives,
        towerDamage: p.damageDealtToTurrets,
        wardsPlaced: p.wardsPlaced,
        wardsKilled: p.wardsKilled,
        controlWards: p.visionWardsBoughtInGame,
      });
    }
    for (const p of ps) if (!members.includes(p)) foes.push({ team, champion: p.championName, role: p.teamPosition || null });
  }
  if (!teams.length) return null;
  return {
    queueId: info.queueId,
    mapId: info.mapId,
    start: info.gameStartTimestamp,
    duration: info.gameDuration,
    teams,
    rows,
    foes,
  };
}

const kda = (r: StatRow) => (r.kills + r.assists) / Math.max(r.deaths, 1);

/** MVP: each stat as the player's share of the team's total, weighted. Shares keep every mode and game length on one
scale and cap any one stat, so a deathless support's huge KDA can't win alone. A stat the team has none of (towers in Arena) counts for nobody.
Riot's objective damage already holds tower damage, so towers are taken out of it to count once. */
const WEIGHTS: [(r: StatRow) => number, number][] = [
  [kda, 0.25], [(r) => r.damage, 0.2], [(r) => r.vision, 0.15], [(r) => r.taken, 0.1],
  [(r) => Math.max(0, r.objDamage - r.towerDamage), 0.1], [(r) => r.towerDamage, 0.1], [(r) => r.cs, 0.1],
];
export function mvpScore(r: StatRow, team: StatRow[]) {
  return WEIGHTS.reduce((s, [f, w]) => {
    const total = team.reduce((n, x) => n + f(x), 0);
    return s + (total ? (w * f(r)) / total : 0);
  }, 0);
}
/** Each role's average mvpScore over the given teams. A role's usual shares (a jungler's objectives, an ADC's damage)
 * would otherwise make whoever plays it MVP; outside Summoner's Rift there are no roles. */
export function roleNorms(teams: StatRow[][]): Map<string, number> {
  const sums = new Map<string, { s: number; n: number }>();
  for (const team of teams) {
    for (const r of team) {
      if (!r.role) continue;
      const t = sums.get(r.role) ?? { s: 0, n: 0 };
      t.s += mvpScore(r, team);
      t.n++;
      sums.set(r.role, t);
    }
  }
  return new Map([...sums].map(([role, t]) => [role, t.s / t.n]));
}
/** The team's MVP: the highest mvpScore against their role's average (raw without one), the first listed on a tie. */
export const mvpOf = <T extends StatRow>(team: T[], norms?: Map<string, number>) => {
  const fair = (r: T) => mvpScore(r, team) / ((r.role && norms?.get(r.role)) || 1);
  return team.reduce((a, b) => (fair(b) > fair(a) ? b : a));
};
