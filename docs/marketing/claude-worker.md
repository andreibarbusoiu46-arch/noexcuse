# NoExcuse AI Marketing Department: the Claude worker

The server worker (`marketing-tick`, every 10 minutes) runs the reasoning agents on Gemini. Some steps need tools that
only Claude has: live web research, the Buffer connector (publishing and post metrics) and the video renderer. Those
tasks are queued with `runtime = 'claude'` and are done by a **Claude scheduled task** that follows this runbook.

The engine is the authority. The worker never writes to `marketing.*` tables except through `public.mkt_worker(op, args)`
(and the one metrics update below), and never publishes, contacts or spends outside an approved action.

## Project
- Supabase project: `noexcuse-staging` (`ivkoadurpdeamdrdriub`) until the department is promoted to production.
- Buffer organization `6afd8a5ea871a9fa1a3cd764`; Instagram channel `6afd8a90ece6dfde5f099608` (`noexcuse.app`).

## One run
1. `select public.mkt_worker('claim', '{"runtime":"claude","worker":"claude-scheduled","limit":6}');`
   An empty array means nothing to do, or the emergency stop is on, or the agent is paused. Stop there.
2. For each task, do the work for its `kind` (below), then
   `select public.mkt_worker('complete', jsonb_build_object('task', '<id>', 'worker', 'claude-scheduled', 'output', '<json>'::jsonb));`
   On an error: `select public.mkt_worker('fail', jsonb_build_object('task','<id>','worker','claude-scheduled','error','<what happened>','retryable', true|false));`
3. Report what was done in 3–6 lines.

## Task kinds
- **research.daily / research.topic** (Research): search the web (recent, reputable sources) for the brief in `input`.
  Write one memory entry: `mkt_worker('memory', {kind:'research', agent:'research', title, body, data:{sources:[urls]}, source_task})`.
  Body: findings in your own words, each with its source URL. No quotes over 15 words. Output: `{sources: n}`.
- **community.scan** (Community & Growth): find up to 10 real creators, communities or conversations about discipline,
  habits and accountability where NoExcuse would genuinely fit. For each, `mkt_worker('opportunity_upsert', {kind, name,
  platform, url, audience, size_hint, fit_score 0–100, why, source_task})`. Public information only. **Never contact anyone.**
- **creative.render** (Video & Creative): leave it queued unless a render session is available. Renders happen in an
  interactive session with the `noexcuse-video-ad-producer` skill (Lemo Opuscar, real app screens only, no paid
  generation). The finished file's https link is attached in the Command Center (Content Studio → attach asset).
  The scheduled worker releases a render task (retryable) for up to 24 hours, then fails it with the reason so it
  shows up in the Command Center.
- **social.publish_approved** (Social Media Manager): publish only what a person approved.
  1. `select id, payload from marketing.approvals where action = 'publish' and status = 'approved' and decided_by is not null and expires_at > now() order by decided_at;`
  2. For each (Instagram only, the one connected channel): `select public.mkt_worker('begin_action', jsonb_build_object('approval', '<id>', 'idem', 'publish:<id>', 'worker', 'claude-scheduled', 'platform', 'instagram'));`
     If it raises (limit reached, stop on, duplicate key), skip it.
  3. Buffer `upload_asset` from `payload.asset.url`, then `create_post` on channel `6afd8a90ece6dfde5f099608` with exactly
     `payload.caption`, scheduled at `payload.suggested_time_local` (Europe/Bucharest) if it is in the future, else added to the queue.
  4. On success: `mkt_worker('confirm_action', {action:<id from step 2>, ref:'<Buffer post id>', url:'<post url if returned>'})`,
     and `mkt_worker('integration', {id:'buffer_instagram', status:'connected', detail:'Last post accepted by Buffer', by:'claude-scheduled'})`.
     On failure: `mkt_worker('fail_action', {action, error})`. Never retry a post in the same run.
  A post counts as published only with the platform's reference. Never write "published" any other way.
- **analytics.social** (Analytics): for content items with a `platform_post_id`, read Buffer post metrics
  (`get_post` / `get_aggregated_post_metrics`) and store them:
  `update marketing.content_items set metrics = '<json>'::jsonb || jsonb_build_object('collected_at', now()), updated_at = now() where id = '<id>';`
  and the daily totals: `insert into marketing.metrics_daily (day, source, metric, value) values (marketing.today(), 'buffer', '<metric>', <n>) on conflict (day, source, metric) do update set value = excluded.value, updated_at = now();`
  Also refresh `buffer_instagram` with the real result of `list_channels` (connected / error).

## Never
Fake engagement of any kind, bulk or unsolicited messages, following/unfollowing, buying anything, changing ad
budgets, deleting data, touching production data or configuration, or publishing anything that is not an approved action.
