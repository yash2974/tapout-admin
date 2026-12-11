# TapOut Packs Admin

A separate web dashboard and CLI for the downloadable level packs
(`public.level_packs` + the `level-packs` Storage bucket), with game
analytics. It is a Vite + React + TypeScript app that uses `@supabase/supabase-js`
and Recharts, with plain CSS. Overview for the game team: `tapout_app/ADMIN_DASHBOARD.md` in the (private)
TapOut repo.

This repo is **public** (moved out of `TapOut/admin_dashboard/` on 2026-12-10
so GitHub Pages can host it for free). It holds no secrets: real `.env.*`
files are gitignored and stay on your machine, and the build only ever gets
the public project URL and publishable key. Clone it next to TapOut
(`dev-001/TapOut` and `dev-001/tapout-admin`).

- **Packs**: list, enable / disable (the kill switch), edit title / sort /
  min app build, delete (only disabled packs), and per-pack audit history.
- **Upload pack**: drop a level_generator export folder or a ready `.tar`.
  The browser builds the ustar bundle, validates every level, computes the
  SHA-256 and shows a report. Then it uploads to
  `level-packs/<key>/<key>-v<version>.tar` and upserts the row. A new pack
  starts **disabled**. Its Nightmare (tier 4) levels go into
  `public.level_meta`, so `claim_grants()` pays the 50-coin grant.
- **Analytics**: DAU / WAU / MAU, new players, plays / wins / losses / win
  rate per pack and per level, average moves and stars, the hardest levels,
  Nightmare clears, the progression funnel, the coin economy (grants, spends
  and purchases from `wallet_tx`), bombs and hints, ad hearts, and adoption
  of downloadable packs. It has a date range and pack filter, and CSV export
  on every table. All figures are aggregates, with no account ids or emails.
- **Daily stats** (`#/stats`): an **IST / UTC** switch decides where each day
  starts. Players who played, new and returning players, plays and win rate,
  minutes played, players per mode (classic, Time Attack, Daily Challenge),
  Daily Challenge players / attempts / winners, hints, bombs, ad hearts and
  ad moves, Play purchases; plus plays by hour of day, sign-up retention (day
  1 / 3 / 7 / 30) and app versions. Needs TapOut migration
  `20261210120000_admin_daily_stats.sql`.
  Click a **New players** tile to list those players' Google sign-in
  emails (name, platform, app version, plays), with CSV export. Guests have no
  server account, so they are not listed. Every load writes a
  `view_new_player_emails` row to the audit log. Needs TapOut migration
  `20261211120000_admin_new_players.sql`.
- **Environment**: what the build points at, plus the full audit log.
- **CLI** (`npm run packs`) uses the same code for Claude Code and scripts.

## Safety model

- The browser and the CLI use only the **anon / publishable key** plus the
  admin's own login. The **service-role key is never used**:
  `src/lib/env.ts` refuses a service-role JWT or an `sb_secret_` key, even
  if one is pasted by mistake.
- Admin rights come from `public.admins` + `public.is_admin()` and RLS
  (migration `supabase/migrations/20261125120000_admin_dashboard.sql`).
  Players get nothing new.
- Every change to `level_packs` / `level_meta` is written to
  `public.admin_audit_log` by database triggers. This covers changes from the
  dashboard, the CLI, the Table Editor and SQL. The `source` column comes
  from the `x-tapout-source` request header: `dashboard`, `claude-cli`,
  `api` for other API calls, and `sql` when there is no API request.
- UAT builds must point at a loopback URL. PROD builds must be https and not
  loopback. A mismatched mode or env file stops the app with a configuration
  error.
- PROD shows a red banner. Every PROD write (enable, disable, edit, upload,
  delete) needs the pack key typed. UAT asks for typing only on delete. In
  the CLI, PROD writes need `--yes-prod`.

## Setup

```bash
cd admin_dashboard
npm install
cp .env.uat.example .env.uat      # local stack; the demo anon key is prefilled
cp .env.prod.example .env.prod    # fill in the cloud URL + anon/publishable key
```

`.env.uat` and `.env.prod` are gitignored, and so are all `.env.*` files
except the two examples. Only `VITE_*` values reach the browser. CLI
credentials (`TAPOUT_ADMIN_EMAIL`, `TAPOUT_ADMIN_PASSWORD`) can go in
`.env.uat.local` / `.env.prod.local`, or in your shell environment.

| Mode | Scripts | Supabase |
| --- | --- | --- |
| `uat` | `npm run dev:uat`, `npm run build:uat` (to `dist/uat`) | local stack `http://127.0.0.1:54321` (TapOut `tapout_app/UAT_SUPABASE.md`) |
| `prod` | `npm run dev:prod`, `npm run build:prod` (to `dist/prod`) | cloud project `kmjpmpbatdyfuohlmhyk` |

Without `.env.<mode>`, Vite falls back to `.env.<mode>.example`. That works
as-is for UAT. For PROD it shows the "not configured" page until you fill in
`.env.prod`.

**PROD dependency:** PROD mode works only after
`20261125000000_level_packs.sql` (branch `feat/downloadable-levels`) and
`20261125120000_admin_dashboard.sql` (this branch) are on production. That
happens only after the code is merged to `main`, through
`scripts/promote_migrations.sh`. Until then PROD calls fail with "relation
does not exist" or "function not found".

## Bootstrapping an admin

Admins are ordinary Supabase Auth users who are listed in `public.admins`.
No emails are hard-coded anywhere. For each environment:

1. Create the user. In **UAT**, use Studio (http://127.0.0.1:54323 >
   Authentication > Add user, with "Auto confirm" on) or sign up through the
   API. In **PROD**, use Dashboard > Authentication > Users > Add user (email
   + password). The game's Google sign-in users can be admins too, but
   email + password is what the CLI needs.
2. In the SQL editor (Studio for UAT, the Dashboard for PROD), run:

   ```sql
   insert into public.admins (account_id)
   select id from auth.users where email = 'you@example.com'
   on conflict do nothing;
   ```

3. To remove an admin:
   `delete from public.admins where account_id = (select id from auth.users where email = 'you@example.com');`

The dashboard's magic-link button only works for users who already exist
(`shouldCreateUser: false`).

## CLI (for Claude Code and scripts)

```bash
export TAPOUT_ADMIN_EMAIL=you@example.com TAPOUT_ADMIN_PASSWORD=...   # or .env.<env>.local

npm run packs -- validate <dir|file.tar> [--key k --title t --version n --min-app-version n --type 001|002] [--out file.tar]
npm run packs -- publish  <dir|file.tar> --key k --title t --version n [--min-app-version n] [--type 001|002] [--sort n] --env uat [--dry-run]
npm run packs -- list     --env uat
npm run packs -- enable   <key> --env uat
npm run packs -- disable  <key> --env uat
npm run packs -- audit    --env uat [--pack k] [--limit n]
npm run packs -- stats    --env uat [--from YYYY-MM-DD --to YYYY-MM-DD] [--pack k]
# Daily Challenge (tapout_app/DAILY_CHALLENGE.md):
npm run packs -- validate <dir> --daily [--key daily_k ...]          # weekly tier order, key daily_*
npm run packs -- publish  <dir> --daily --key daily_k --title t --version n --env uat [--dry-run]
npm run packs -- daily        --env uat                                # today's level, runs, packs
npm run packs -- daily-start  <daily_key> --level n [--date YYYY-MM-DD] --env uat   # date defaults to the first fitting one
npm run packs -- daily-stop   --env uat
npm run packs -- daily-pause  --env uat
npm run packs -- daily-resume --env uat
# PROD: same commands with --env prod; writes also need --yes-prod (dry runs and reads do not)
```

`publish` validates the pack, signs in, prints the plan (create / update /
no-op / reject), uploads, calls `admin_publish_pack()`, then downloads the
public object and checks its SHA-256. A new pack stays disabled until
`enable`. Publishing the same version with the same content is a no-op. The
same version with different content, or a lower version, is refused: bump
`--version`, because the app caches bundles by version. Audit rows from the
CLI show as **Claude CLI** in the dashboard.

The Claude Code workflow is in
TapOut's `.claude/skills/publish-level-pack/SKILL.md`.

## Level types

A pack has one level type (tapout_app/TIME_ATTACK.md section 14), kept in
`src/lib/levelTypes.ts`:

| Id | Name | Bundle `pack.json` | Min app build | index.json |
| --- | --- | --- | --- | --- |
| `001` | Classic | `format: 1`, no `level_type` | 1 | `id, name, difficulty` (+ optional `arrows`) |
| `002` | Time Attack | `format: 2`, `"level_type": "002"` | **8** | every entry also has `ta: {start_ms, gain_ms, penalty_ms, cap_ms}` |

- The type comes from `--type` (CLI) or the Upload page's select. When not
  given it is detected: the input's `pack.json` `level_type`, else `002` when
  every index entry has `ta`, else `001`. `--min-app-version` defaults to the
  type's minimum.
- `002` checks: `ta` on every entry, each value a whole number of ms > 0,
  `cap_ms >= start_ms`; `arrows` (any type, when present) equals the level
  file's arrow count; min app build >= 8; a ready tar's `pack.json` must have
  the chosen `level_type` and the type's `format`.
- The row's `level_type` is stored by `admin_publish_pack(p_level_type)`
  (migration `20261126120000_level_pack_types.sql`; sent only for non-classic
  packs so classic publishing works on a database without it). A key's type
  never changes; publish a new key instead.
- The report and `validate` / `publish` output show the per-tier timing
  ranges; `list` shows the type.
- Unknown ids are refused. A new mode = one registry entry here, in
  `tool/publish_pack.dart`, in the app (`LevelType`) and the generator.

## Bundle format

An uncompressed ustar archive with flat, regular files, written in this
order (deterministic: mtime 0, mode 644):

| File | Content |
| --- | --- |
| `pack.json` | `{"format":1,"key","title","version","level_count","min_app_version"}`; other types `{"format":2,...,"level_type":"002"}` |
| `index.json` | `[{"id","name","difficulty"}]` (difficulty = tier 1-4), as the generator writes it; Time Attack adds `arrows` + `ta` |
| `<id>.json.gz` | `{"XSize","YSize","Arrows":[{"Points":[cell,...]}]}` |

Validation checks:
- The key matches `^[a-z0-9_]{1,40}$` and is not a bundled key (`rect`).
- The version and min app build are integers of 1 or more.
- `index.json` ids are unique, every listed level has its file, and no file
  is unlisted.
- Every `.gz` decodes and its JSON parses.
- The grid is 1-200 per side.
- Each arrow has 2 or more corner points joined by straight runs inside the
  grid, and no arrows overlap.
- `pack.json` matches the publish key / version / level count, and (ready
  tar) the level type and format.
- Level-type rules (section "Level types").
- The bundle is at most 50 MB (the bucket limit).
- A ready `.tar` may only hold root-level regular files (no directories or
  pax headers). Rebuild such archives from the folder.

`pack.json` field names need to be checked against
`tapout_app/tool/publish_pack.dart` / the app reader when
`feat/downloadable-levels` lands. The validator also accepts `count` in
place of `level_count`.

## Tests

```bash
npm test             # Vitest: tar, sha256, gzip, pack validation (incl. level types / ta timings), env guards, CSV
npm run test:sql     # applies ../TapOut/supabase/migrations (or TAPOUT_MIGRATIONS=/path) to in-process Postgres (PGlite) and checks RLS,
                     # audit, publish and analytics. Before level_packs is merged, point it at the draft:
                     # LEVEL_PACKS_SQL=/path/to/20261125000000_level_packs.sql npm run test:sql
npm run lint && npm run typecheck
npm run build:uat && npm run build:prod
```

## Hosting: GitHub Pages (PROD)

The PROD build is published to **https://yash2974.github.io/tapout-admin/** by
`.github/workflows/pages.yml`. Until 2026-12-10 it lived at
`yash2974.github.io/TapOut/`, built from the private TapOut repo; that stopped
serving when the GitHub Student Pack (Pro) ended, since free accounts only get
Pages on public repos.

- Runs on every push to `main`, or by hand: Actions → "Admin dashboard →
  GitHub Pages" → Run workflow.
- It runs `npm ci`, `npm test`, writes `.env.prod` from the repository
  **variables** `ADMIN_PROD_SUPABASE_URL` and `ADMIN_PROD_SUPABASE_ANON_KEY`
  (public values; it refuses an `sb_secret_` key), then `npm run build:prod`
  and deploys `dist/prod`.
- The site and this source are **public**. That is acceptable because the page
  holds no secrets and every write and analytics call is checked by RLS
  against `public.admins`; non-admins get nothing. If a gate in front is
  wanted later, move to Cloudflare Pages + Access.
- **Never commit** `.env.uat`, `.env.prod` or `.env.*.local` (gitignored), a
  service-role / `sb_secret_` key, or admin passwords. Secrets go in your shell
  or the gitignored local files only.
- For magic-link login on the hosted site, add
  `https://yash2974.github.io/tapout-admin/` to Supabase (PROD) Auth → URL
  Configuration → Redirect URLs. Password login needs nothing extra.
- UAT stays local (`npm run dev:uat`); it is never hosted.

## Apple platforms

Not applicable. This is a web tool and touches no iOS or macOS setup.
