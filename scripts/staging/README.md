# Staging

A separate Supabase project for testing before production: **`noexcuse-staging`** (ref `ivkoadurpdeamdrdriub`, eu-central-1).
It is never filled with production data; test accounts are created by signing up.

| Piece | Staging |
|---|---|
| Database, storage buckets, cron | its own (19 migrations, same as production + PR #5) |
| Edge Functions | all 18, shims pinned to a commit of this repo, `verify_jwt` from `scripts/deploy/functions.json` |
| Web | Vercel **Preview** deployments. `EXPO_PUBLIC_SUPABASE_URL` / `_ANON_KEY` are set for Preview + Development only; `scripts/build-vercel.mjs` refuses a preview built against production |
| Secrets | its own Gemini key and Stripe **sandbox** key, set in the staging project only |

## Order (new staging project)
1. `00_before_migrations.sql`: Vault `project_url` = the staging URL, **before** any migration (a migration otherwise stores the production URL for cron).
2. Migrations, in file order (`supabase/migrations/*.sql`), one by one. Never `supabase db push` against production.
3. `99_assert_isolated.sql`: must return `isolated`.
4. Edge Functions from the manifest (`node scripts/deploy/shim.mjs <name> <sha>`).
5. `cron_retry_regression.sql`: real-backend check of cron retries (PART 1, wait 2–3 min, PART 2, PART 3 cleanup).

## Results so far
- 7 Dec 2026: project created; 19 migrations applied (each verified by SHA-256 against the repo); `99_assert_isolated` = isolated; schema = production + PR #5 additions (1 table, 4 functions); 18 functions deployed at `705724e`; cron-tick 200 every minute; `cron_retry_regression` PASS (retry claim, excuse without points, live proof untouched).
