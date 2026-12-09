# Production backup (manual, before any installation)

The production project is on the Supabase Free plan: there is **no automatic backup**. Before every production
installation, the owner takes this backup **on their own computer**. The files contain personal data: keep them
private, never commit them, never upload them to staging.

## Needs (one-time setup, ~15 min)
1. **Docker Desktop**: install from docker.com and start it (the CLI's dump runs in Docker).
2. **Supabase CLI**: macOS `brew install supabase/tap/supabase`; Windows `scoop install supabase`; or `npx supabase …` instead of `supabase …`.
3. **Node.js** (for the verifier): `node --version` must print v18 or later.
4. **This repository** on your computer (`git clone https://github.com/andreibarbusoiu46-arch/noexcuse`), for `scripts/backup/`.
5. **The production connection string**: supabase.com → project **noexcuse** → **Connect** (top bar) → *Session pooler* → copy the URI and
   put your database password in place of `[YOUR-PASSWORD]`. If you don't know the password: **Project Settings → Database → Reset database
   password** — this changes a production credential (the app and Edge Functions don't use it, but anything else you connected with it stops),
   so do it deliberately. Never paste the URI into chat or commit it.

## 1. Dump (official commands)
```bash
mkdir -p ~/noexcuse-backup-$(date +%Y%m%d) && cd ~/noexcuse-backup-$(date +%Y%m%d)
supabase db dump --remote="<CONNECTION_STRING>" -f roles.sql --role-only
supabase db dump --remote="<CONNECTION_STRING>" -f schema.sql
supabase db dump --remote="<CONNECTION_STRING>" -f data.sql --use-copy --data-only -x "storage.buckets_vectors" -x "storage.vector_indexes"
```
(As in the official Supabase docs. If your CLI version rejects `--remote`, `supabase db dump --help` shows the flag it uses, e.g. `--db-url`.)

## 2. Live row counts at the same moment
Supabase → `noexcuse` → **SQL Editor** → run `scripts/backup/row_counts.sql` (read-only) → copy the JSON result into
`counts.json` in the backup folder.

## 3. Verify (touches nothing online)
```bash
node scripts/backup/verify-backup.mjs ~/noexcuse-backup-YYYYMMDD
```
It must print **`BACKUP VALID`**: all three files present and non-empty, every app table in the schema, and for
every table the rows in the dump equal the live count. Sessions, tokens and logs (`auth.sessions`, `auth.refresh_tokens`,
`notification_log`, `ai_usage`, …) change by themselves every minute, so a difference of up to 50 rows there is accepted
and printed as a `note:` line; user data must match exactly. If it reports a small difference in user data
(e.g. `public.targets`), cron changed it between the two steps: run the `data.sql` dump and `row_counts.sql` again,
back to back. Tested on real dumps (COPY and INSERT formats; a dump with
one row removed is reported as invalid).

## 4. Optional: full restore test, locally
In an empty folder: `supabase init && supabase start` (a local Supabase in Docker), then restore into it with the
official command, using the local connection string that `supabase start` prints:
```bash
psql --single-transaction --variable ON_ERROR_STOP=1 \
  --file roles.sql --file schema.sql --command 'SET session_replication_role = replica' --file data.sql \
  --dbname "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
```
Production uses Vault secrets (`project_url`, `cron_secret`); in a local restore test errors about Vault objects
can be ignored, but tables and row counts must load. `supabase stop --no-backup` removes the local copy afterwards.

## Photos
Database dumps do not include files. The `proofs` bucket is small today; to copy it, Supabase → Storage → `proofs`
→ download, or keep it as an accepted risk for the beta (owner decision).
