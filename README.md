# dawgstracker

League of Legends stats for the games our group played **as a team**, at https://dawgs.kajgm.com.

A game counts only when every player on our team is in the player list. Solo queue and games with randoms are left out. This works in every mode:

| Mode | Team |
|---|---|
| Summoner's Rift (flex, normals, Swiftplay, Clash, ...), ARAM, rotating modes | the 5-player side |
| Arena | each 2- or 3-player team (a finish in the top half of the teams counts as a win; average placement shown) |

Customs (queue 0) and remakes are skipped. The page opens on the most-played mode, since All modes mixes Arena teams with 5-player ones in every average.

## How it works

- No dependencies. Node 26 runs `src/*.ts` directly; `node:sqlite` stores the data in `$DATA_DIR/dawgs.db`, with a daily `VACUUM INTO` copy in `$DATA_DIR/backups/` (14 kept) for off-site backup; `public/` is a static page.
- Every `SYNC_MINUTES` the server looks up each player's PUUID, lists their match IDs since the last pass (the first pass goes back as far as Riot keeps history), and fetches only the matches at least two listed players share. Each fetched match is recorded in `seen`, so no match is downloaded twice.
- Calls are spaced 1.25 s apart to stay under a personal key's 100 requests / 2 minutes. The first backfill can take a while (about 50 matches a minute); the page shows progress.
- Tilt, jungle presence, gold leads, first objectives and deaths read each Summoner's Rift game's timeline: one more call a game, up to 200 a pass, newest first, so a backfill takes a few passes. A game counts as read once it has a `flow` row, so games read before that table existed are read once more.
- Changing the player list wipes the data and backfills again, because the list decides which games count.
- The match data is only a copy of Riot data: when the schema changes (`SCHEMA_VERSION` in `src/db.ts`) it is dropped and re-synced, never migrated. The LP history and rank readings are kept, since Riot cannot give them back.
- LP: Riot keeps no per-game LP, so each pass also reads every player's ranks (Flex and Ranked 5s) and credits a ladder's change only when the games played on it since the last reading were all our 5-stack games in that queue. The chart shows each sync's average change over the players it credited. This history starts when tracking began and is lost when the player list changes.
- Stats are stored under the Riot ID as written in the list. If someone changes their Riot ID, update the list (this triggers a full re-sync).

## Configuration

| Env | Default | |
|---|---|---|
| `RIOT_API_KEY` | (none) | Riot developer portal key. Without it the site serves what it has and does not sync. |
| `PLAYERS` | (none) | Comma-separated Riot IDs, e.g. `Name One#NA1,Name Two#NA1`. Only seeds the list: once the admin page saves one, that wins. |
| `ADMIN_TOKEN` | (none) | Key for the admin page at `/admin`. Unset: the admin page is off. |
| `RIOT_ROUTE` | `americas` | Match-v5 region for the players' server: `americas`, `europe`, `asia`, `sea` |
| `SYNC_MINUTES` | `15` | Time between syncs |
| `DISCORD_WEBHOOK` | (none) | Discord webhook URL. Each new team game is posted there: result, mode, roster, MVP (weighted share of the team's KDA, damage, vision, damage taken, turret damage and other objective damage, CS, against what that role usually scores), most deaths, and anyone tilted (Summoner's Rift). Nothing is posted on a backfill or for games that ended over a day ago. |
| `DATA_DIR` | `./data` | SQLite location |
| `PORT` | `3000` | |

## Develop

```sh
cp .env.template .env   # fill in the key and players
npm run dev             # http://localhost:3000
npm test
```

## Admin

`/admin` changes the player list and starts a sync without waiting for the next one. It asks for `ADMIN_TOKEN` and keeps it in that browser tab only. The list it saves is stored in the database (`settings` table) and outlives restarts and schema rebuilds.

## Endpoints

- `GET /api/stats?queue=<queueId>`: team averages, per-player stats (with MVP and tilted counts), laning-phase jungle presence per player and role and share of team totals (damage, damage taken, gold, CS, kills, objective and tower damage, wards, vision), win rate of every pair of players, win rate per player and role, worst enemy champions outside Arena (team, per lane role, per player), recent games and per-queue counts, each player's last 119 games for the Form charts, and gold leads and first objectives; omit `queue` for all modes.
- `GET /api/deaths?queue=<queueId>`: our players' deaths binned on a 40 x 40 Summoner's Rift map by game phase, for the Deaths tab (fetched only when it opens).
- `GET /api/admin/players`, `PUT /api/admin/players` (`{"players": ["Name#TAG", ...]}`), `POST /api/admin/sync`: need `Authorization: Bearer $ADMIN_TOKEN`.
- `GET /healthz`, `GET /version.json`.

## Release

Actions → **Release** on `main` (bump patch/minor/major) tags `vX.Y.Z` and builds `ghcr.io/kajgm/dawgstracker:X.Y.Z`. Without Actions permission: `gh release create vX.Y.Z --target <main sha> --generate-notes`; the tag push triggers `image.yml`. Deploy by bumping `newTag` in `kajgm/homelab` `k8s/apps/public/dawgstracker/manifests/kustomization.yaml`.

Riot's legal note: dawgstracker isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties.
