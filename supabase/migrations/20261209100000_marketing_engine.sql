-- NoExcuse AI Marketing Department: the execution engine.
-- Everything lives in the `marketing` schema (not exposed through the REST API). Clients reach it only through
-- public.mkt_* functions that check public.is_admin(); workers use service-role-only functions.
-- Rules enforced here, not in the UI:
--   * emergency stop: no task is claimed and no external action starts while it is on;
--   * per-agent pause and per-agent + global daily AI cost caps (EUR);
--   * idempotency keys on tasks and external actions (no duplicate work, no double posting);
--   * retry limits with backoff; stuck tasks are reclaimed;
--   * an external action (publish, reply, contact, DM, spend…) can only start against an APPROVED approval whose
--     payload hash still matches what was approved; it is only "done" when a platform reference is recorded;
--   * Level 3 actions (spend, campaigns, budgets, purchases, deletion, production config) can never be auto-approved.

create schema if not exists marketing;
revoke all on schema marketing from public, anon, authenticated;
grant usage on schema marketing to service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- Settings
create table marketing.settings (
  key         text primary key,
  value       jsonb not null,
  description text not null,
  updated_at  timestamptz not null default now()
);
insert into marketing.settings (key, value, description) values
  ('emergency_stop',      'false',                                 'When true, no agent task is claimed and no external action can start.'),
  ('daily_cost_cap_eur',  '1.0',                                   'Global daily cap for marketing AI spend (Gemini), EUR, Europe/Bucharest day.'),
  ('eur_per_usd',         '0.93',                                  'Conversion used for the cap (ai_pricing is in USD).'),
  ('timezone',            '"Europe/Bucharest"',                    'Day boundary and operating-cycle clock.'),
  ('cycle',               '{"morning":"07:30","midday":"12:30","evening":"20:30","enabled":true}', 'Daily operating cycle times (local).'),
  ('max_publish_per_day', '2',                                     'Hard limit of published posts per platform per day.'),
  ('max_outreach_per_day','5',                                     'Hard limit of creator/community contacts per day (each one individually approved).'),
  ('safe_permissions',    '[]',                                    'Level-2 actions allowed without approval, e.g. ["reply_to_own_comment"]. Level 3 can never be listed.'),
  ('brand',               '{"name":"NoExcuse","handle":"@noexcuse.app","site":"https://noexcuse.vercel.app","voice":"Confident, calm, short sentences. Proof over intentions. No hustle clichés, no emoji stacks, no exclamation marks.","features":["Habits","Commitments","Challenges","Proof submission (live camera)","AI verification","Discipline Score","Arena","AI Coach (Premium)","Accountability partners"],"price":"Premium €9.99/month; free plan: 2 active commitments"}', 'Brand facts every agent must respect. Only these features may be advertised.');

create or replace function marketing.setting(p_key text) returns jsonb
language sql stable security definer set search_path = '' as $$ select value from marketing.settings where key = p_key $$;

create or replace function marketing.today() returns date
language sql stable security definer set search_path = '' as $$
  select (now() at time zone coalesce(marketing.setting('timezone') #>> '{}', 'Europe/Bucharest'))::date $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Agents
create table marketing.agents (
  id                  text primary key,
  name                text not null,
  role                text not null,
  runtime             text not null check (runtime in ('server', 'claude', 'both')),
  max_level           smallint not null check (max_level between 1 and 3),
  status              text not null default 'active' check (status in ('active', 'paused')),
  daily_cost_cap_eur  numeric(8,4) not null default 0.25,
  last_run_at         timestamptz,
  last_status         text,
  updated_at          timestamptz not null default now()
);
insert into marketing.agents (id, name, role, runtime, max_level, daily_cost_cap_eur) values
  ('cmo',        'AI CMO',                 'Sets objectives, assigns work, evaluates results, keeps the strategy and memory, writes reports.', 'server', 3, 0.30),
  ('research',   'Market Research',        'Trends, competitors, formats that work, audience insight. Live web research runs in Claude.',      'both',   1, 0.15),
  ('content',    'Content Creation',       'Ideas, scripts, hooks, captions and CTAs per platform, in the brand voice.',                       'server', 1, 0.20),
  ('creative',   'Video & Creative',       'Production packages: storyboard, VO script, subtitles, edit notes, real app screens. Renders in Claude (Lemo Opuscar).', 'both', 1, 0.10),
  ('social',     'Social Media Manager',   'Platform versions, calendar, approval requests; publishes approved posts through Buffer and records the post ID.', 'both', 2, 0.05),
  ('community',  'Community & Growth',     'Creators, communities, conversations; drafts personal outreach for approval. Never bulk messages.', 'both', 2, 0.10),
  ('performance','Performance Marketing',  'Paid strategy, ad variations, experiments and budget recommendations. Never spends.',              'server', 3, 0.05),
  ('analytics',  'Analytics & Optimization','Collects real metrics (funnel from the database, social metrics via Buffer), finds patterns, feeds the CMO.', 'both', 1, 0.05);

-- ---------------------------------------------------------------------------------------------------------------
-- Task queue
create table marketing.tasks (
  id               uuid primary key default gen_random_uuid(),
  agent_id         text not null references marketing.agents (id),
  kind             text not null,
  runtime          text not null default 'server' check (runtime in ('server', 'claude')),
  title            text not null,
  input            jsonb not null default '{}',
  output           jsonb,
  status           text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'cancelled', 'blocked')),
  priority         smallint not null default 5,
  run_after        timestamptz not null default now(),
  depends_on       uuid[] not null default '{}',
  attempts         smallint not null default 0,
  max_attempts     smallint not null default 3 check (max_attempts between 1 and 10),
  idempotency_key  text unique,
  parent_id        uuid references marketing.tasks (id) on delete set null,
  workflow_id      uuid,
  created_by       text not null default 'system',
  error            text,
  locked_by        text,
  locked_at        timestamptz,
  created_at       timestamptz not null default now(),
  started_at       timestamptz,
  finished_at      timestamptz
);
create index on marketing.tasks (status, runtime, run_after, priority);
create index on marketing.tasks (workflow_id);
create index on marketing.tasks (created_at desc);

-- Execution log (one row per attempt) with AI cost
create table marketing.runs (
  id          bigint generated always as identity primary key,
  task_id     uuid references marketing.tasks (id) on delete cascade,
  agent_id    text not null references marketing.agents (id),
  worker      text not null,
  status      text not null check (status in ('ok', 'error', 'skipped')),
  model       text,
  input_tokens  integer,
  output_tokens integer,
  cost_usd    numeric(12,6) not null default 0,
  latency_ms  integer,
  note        text,
  created_at  timestamptz not null default now()
);
create index on marketing.runs (created_at desc);
create index on marketing.runs (agent_id, created_at);

-- Shared memory: strategy, objectives, research findings, decisions, learnings
create table marketing.memory (
  id          bigint generated always as identity primary key,
  kind        text not null check (kind in ('strategy', 'objective', 'research', 'insight', 'decision', 'learning', 'report')),
  agent_id    text references marketing.agents (id),
  title       text not null,
  body        text not null,
  data        jsonb not null default '{}',
  source_task uuid references marketing.tasks (id) on delete set null,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create index on marketing.memory (kind, created_at desc);

-- Content pipeline
create table marketing.content_items (
  id              uuid primary key default gen_random_uuid(),
  workflow_id     uuid,
  pillar          text not null,
  platform        text not null check (platform in ('instagram', 'tiktok', 'youtube', 'x', 'reddit', 'multi')),
  format          text not null,
  audience        text not null,
  hook            text not null,
  objective       text not null,
  cta             text not null,
  success_metric  text not null,
  concept         text,
  script          jsonb,
  caption         text,
  package         jsonb,
  assets          jsonb not null default '[]',    -- [{type:'video'|'image', url, source}] (real files only)
  status          text not null default 'idea' check (status in ('idea', 'selected', 'script', 'package', 'needs_asset', 'pending_approval', 'approved', 'scheduled', 'published', 'rejected', 'failed', 'archived')),
  approval_id     uuid,
  scheduled_for   timestamptz,
  published_at    timestamptz,
  platform_post_id text,
  platform_url    text,
  metrics         jsonb not null default '{}',
  source_task     uuid references marketing.tasks (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index on marketing.content_items (status, updated_at desc);

-- Approvals (Level 2 and 3)
create table marketing.approvals (
  id            uuid primary key default gen_random_uuid(),
  level         smallint not null check (level in (2, 3)),
  action        text not null check (action in ('publish', 'reply', 'contact_creator', 'dm', 'external_change', 'spend', 'launch_campaign', 'change_budget', 'purchase', 'delete', 'production_config')),
  summary       text not null,
  target_type   text not null,
  target_id     uuid,
  payload       jsonb not null,
  payload_hash  text not null,
  requested_by  text not null references marketing.agents (id),
  status        text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'expired', 'executed', 'failed')),
  decided_by    uuid,
  decided_at    timestamptz,
  note          text,
  expires_at    timestamptz not null default now() + interval '7 days',
  executed_at   timestamptz,
  execution_ref text,
  created_at    timestamptz not null default now(),
  constraint level3_actions check (
    (action in ('spend', 'launch_campaign', 'change_budget', 'purchase', 'delete', 'production_config') and level = 3)
    or (action not in ('spend', 'launch_campaign', 'change_budget', 'purchase', 'delete', 'production_config') and level = 2))
);
create index on marketing.approvals (status, created_at desc);

-- External action ledger: one row per attempt to act outside NoExcuse; the platform reference is the only proof of success
create table marketing.actions (
  id               bigint generated always as identity primary key,
  approval_id      uuid not null references marketing.approvals (id),
  action           text not null,
  platform         text,
  idempotency_key  text not null unique,
  status           text not null default 'started' check (status in ('started', 'confirmed', 'failed')),
  platform_ref     text,
  platform_url     text,
  error            text,
  worker           text not null,
  started_at       timestamptz not null default now(),
  finished_at      timestamptz
);

-- Growth & community pipeline
create table marketing.opportunities (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('creator', 'community', 'conversation', 'mention', 'partnership', 'trend')),
  name        text not null,
  platform    text,
  url         text,
  audience    text,
  size_hint   text,
  fit_score   smallint check (fit_score between 0 and 100),
  why         text,
  status      text not null default 'new' check (status in ('new', 'shortlisted', 'draft_ready', 'pending_approval', 'contacted', 'replied', 'partner', 'declined', 'dismissed')),
  draft       jsonb,
  approval_id uuid references marketing.approvals (id),
  source_task uuid references marketing.tasks (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (kind, url)
);

-- Experiments
create table marketing.experiments (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  hypothesis  text not null,
  metric      text not null,
  variants    jsonb not null,
  min_sample  text not null,
  status      text not null default 'planned' check (status in ('planned', 'running', 'concluded', 'stopped')),
  result      jsonb,
  started_at  timestamptz,
  ended_at    timestamptz,
  created_at  timestamptz not null default now()
);

-- Daily metrics (real numbers only; each row names its source)
create table marketing.metrics_daily (
  day     date not null,
  source  text not null,     -- 'db' | 'web' | 'buffer:instagram' | …
  metric  text not null,
  value   numeric not null,
  updated_at timestamptz not null default now(),
  primary key (day, source, metric)
);

-- Integrations (status only from real checks)
create table marketing.integrations (
  id          text primary key,
  name        text not null,
  purpose     text not null,
  status      text not null default 'not_connected' check (status in ('connected', 'not_connected', 'needs_setup', 'error')),
  detail      text,
  checked_at  timestamptz,
  checked_by  text
);
insert into marketing.integrations (id, name, purpose, status, detail) values
  ('gemini',        'Gemini API',              'Server-side agent reasoning (existing GEMINI_API_KEY)', 'needs_setup', 'Checked by marketing-tick on its first run.'),
  ('buffer_instagram','Buffer → Instagram',    'Publishing and post metrics for @noexcuse.app',        'needs_setup', 'Checked by the Claude publishing run.'),
  ('buffer_tiktok', 'Buffer → TikTok',         'Publishing to TikTok',                                  'not_connected', 'Add a TikTok channel in Buffer (free plan allows 3 channels).'),
  ('buffer_youtube','Buffer → YouTube Shorts', 'Publishing to YouTube',                                 'not_connected', 'Add a YouTube channel in Buffer.'),
  ('buffer_x',      'Buffer → X',              'Publishing to X',                                       'not_connected', 'Add an X channel in Buffer.'),
  ('meta_graph',    'Instagram Graph API',     'Account-level insights (followers, reach)',             'not_connected', 'Needs a Meta app with instagram_basic + instagram_manage_insights and App Review.'),
  ('web_visits',    'Website visits (first-party)', 'Cookieless visit counts on the landing page',     'needs_setup', 'Active once the landing page with the counter is deployed.'),
  ('waitlist',      'Waitlist',                'E-mail waitlist on the landing page',                   'needs_setup', 'Active once the landing page with the form is deployed.'),
  ('claude_agents', 'Claude scheduled agents', 'Web research, Buffer publishing/metrics, video renders', 'not_connected', 'Created as scheduled tasks in Claude; each run reports here.');

-- Audit log (every state change made by a person or an agent)
create table marketing.audit (
  id      bigint generated always as identity primary key,
  actor   text not null,          -- 'user:<uuid>' | 'agent:<id>' | 'worker:<name>' | 'system'
  action  text not null,
  ref     text,
  detail  jsonb not null default '{}',
  at      timestamptz not null default now()
);
create index on marketing.audit (at desc);

create or replace function marketing.log(p_actor text, p_action text, p_ref text, p_detail jsonb default '{}')
returns void language sql security definer set search_path = '' as $$
  insert into marketing.audit (actor, action, ref, detail) values (p_actor, p_action, p_ref, coalesce(p_detail, '{}')) $$;

alter table marketing.settings enable row level security;
alter table marketing.agents enable row level security;
alter table marketing.tasks enable row level security;
alter table marketing.runs enable row level security;
alter table marketing.memory enable row level security;
alter table marketing.content_items enable row level security;
alter table marketing.approvals enable row level security;
alter table marketing.actions enable row level security;
alter table marketing.opportunities enable row level security;
alter table marketing.experiments enable row level security;
alter table marketing.metrics_daily enable row level security;
alter table marketing.integrations enable row level security;
alter table marketing.audit enable row level security;
grant all on all tables in schema marketing to service_role;
grant all on all sequences in schema marketing to service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- Cost accounting
create or replace function marketing.cost_today_eur(p_agent text default null) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(r.cost_usd), 0) * coalesce((marketing.setting('eur_per_usd') #>> '{}')::numeric, 0.93)
    from marketing.runs r
   where (r.created_at at time zone coalesce(marketing.setting('timezone') #>> '{}', 'Europe/Bucharest'))::date = marketing.today()
     and (p_agent is null or r.agent_id = p_agent) $$;

create or replace function marketing.price_usd(p_model text, p_in integer, p_out integer) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce((select (coalesce(p_in, 0) * input_per_m + coalesce(p_out, 0) * output_per_m) / 1e6 from public.ai_pricing where model = p_model),
                  -- unknown model: price it like the most expensive one we know, so the cap errs on the safe side
                  (select (coalesce(p_in, 0) * max(input_per_m) + coalesce(p_out, 0) * max(output_per_m)) / 1e6 from public.ai_pricing)) $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Queue operations (workers: service_role)
create or replace function marketing.enqueue(
  p_agent text, p_kind text, p_title text, p_input jsonb default '{}', p_runtime text default 'server',
  p_idem text default null, p_parent uuid default null, p_workflow uuid default null, p_depends uuid[] default '{}',
  p_run_after timestamptz default now(), p_priority smallint default 5, p_created_by text default 'system', p_max_attempts smallint default 3)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  insert into marketing.tasks (agent_id, kind, runtime, title, input, idempotency_key, parent_id, workflow_id, depends_on, run_after, priority, created_by, max_attempts)
  values (p_agent, p_kind, p_runtime, p_title, coalesce(p_input, '{}'), p_idem, p_parent, coalesce(p_workflow, gen_random_uuid()), coalesce(p_depends, '{}'), p_run_after, p_priority, p_created_by, p_max_attempts)
  on conflict (idempotency_key) do nothing
  returning id into v_id;
  if v_id is null then      -- duplicate: return the existing task
    select id into v_id from marketing.tasks where idempotency_key = p_idem;
  else
    perform marketing.log(p_created_by, 'task_enqueued', v_id::text, jsonb_build_object('agent', p_agent, 'kind', p_kind, 'runtime', p_runtime));
  end if;
  return v_id;
end $$;

-- Claim due tasks for one runtime. Skips paused agents, agents over their cap, the global cap, unmet dependencies.
create or replace function marketing.claim(p_runtime text, p_worker text, p_limit integer default 3)
returns setof marketing.tasks language plpgsql security definer set search_path = '' as $$
declare
  v_cap numeric := coalesce((marketing.setting('daily_cost_cap_eur') #>> '{}')::numeric, 1);
begin
  if coalesce((marketing.setting('emergency_stop') #>> '{}')::boolean, false) then return; end if;
  -- reclaim tasks stuck in running for more than 10 minutes
  update marketing.tasks set status = 'queued', locked_by = null, locked_at = null, error = 'reclaimed after timeout',
         run_after = now() + interval '1 minute'
   where status = 'running' and locked_at < now() - interval '10 minutes' and attempts < max_attempts;
  update marketing.tasks set status = 'failed', finished_at = now(), error = 'timed out ' || attempts || ' times'
   where status = 'running' and locked_at < now() - interval '10 minutes' and attempts >= max_attempts;
  -- dependencies that failed or were cancelled block their dependants
  update marketing.tasks t set status = 'blocked', error = 'a dependency failed'
   where t.status = 'queued' and exists (select 1 from marketing.tasks d where d.id = any (t.depends_on) and d.status in ('failed', 'cancelled', 'blocked'));
  if p_runtime = 'server' and marketing.cost_today_eur() >= v_cap then return; end if;
  return query
  update marketing.tasks t set status = 'running', attempts = t.attempts + 1, locked_by = p_worker, locked_at = now(), started_at = coalesce(t.started_at, now())
   where t.id in (
     select q.id from marketing.tasks q join marketing.agents a on a.id = q.agent_id
      where q.status = 'queued' and q.runtime = p_runtime and q.run_after <= now() and a.status = 'active'
        and (p_runtime <> 'server' or marketing.cost_today_eur(a.id) < a.daily_cost_cap_eur)
        and not exists (select 1 from marketing.tasks d where d.id = any (q.depends_on) and d.status <> 'done')
      order by q.priority, q.run_after
      limit greatest(1, least(p_limit, 10))
      for update of q skip locked)
  returning t.*;
end $$;

create or replace function marketing.complete(p_task uuid, p_worker text, p_output jsonb, p_model text default null,
  p_in integer default null, p_out integer default null, p_latency integer default null, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare t marketing.tasks;
begin
  select * into t from marketing.tasks where id = p_task for update;
  if t.id is null or t.status <> 'running' then raise exception 'task % is not running', p_task; end if;
  update marketing.tasks set status = 'done', output = p_output, finished_at = now(), error = null, locked_by = null, locked_at = null where id = p_task;
  insert into marketing.runs (task_id, agent_id, worker, status, model, input_tokens, output_tokens, cost_usd, latency_ms, note)
  values (p_task, t.agent_id, p_worker, 'ok', p_model, p_in, p_out, case when p_model is null then 0 else marketing.price_usd(p_model, p_in, p_out) end, p_latency, p_note);
  update marketing.agents set last_run_at = now(), last_status = 'ok', updated_at = now() where id = t.agent_id;
  perform marketing.log('worker:' || p_worker, 'task_done', p_task::text, jsonb_build_object('kind', t.kind));
end $$;

create or replace function marketing.fail(p_task uuid, p_worker text, p_error text, p_retryable boolean default true,
  p_model text default null, p_in integer default null, p_out integer default null)
returns text language plpgsql security definer set search_path = '' as $$
declare t marketing.tasks; v_status text;
begin
  select * into t from marketing.tasks where id = p_task for update;
  if t.id is null then raise exception 'unknown task %', p_task; end if;
  v_status := case when p_retryable and t.attempts < t.max_attempts then 'queued' else 'failed' end;
  update marketing.tasks set status = v_status, error = left(p_error, 500), locked_by = null, locked_at = null,
         run_after = case when v_status = 'queued' then now() + make_interval(mins => (2 ^ t.attempts)::int) else run_after end,
         finished_at = case when v_status = 'failed' then now() else null end
   where id = p_task;
  insert into marketing.runs (task_id, agent_id, worker, status, model, input_tokens, output_tokens, cost_usd, note)
  values (p_task, t.agent_id, p_worker, 'error', p_model, p_in, p_out, case when p_model is null then 0 else marketing.price_usd(p_model, p_in, p_out) end, left(p_error, 300));
  update marketing.agents set last_run_at = now(), last_status = 'error', updated_at = now() where id = t.agent_id;
  perform marketing.log('worker:' || p_worker, 'task_' || v_status, p_task::text, jsonb_build_object('error', left(p_error, 200)));
  return v_status;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Approvals and the external-action gate
create or replace function marketing.hash_payload(p jsonb) returns text
language sql immutable set search_path = '' as $$ select encode(sha256(convert_to(p::text, 'utf8')), 'hex') $$;

create or replace function marketing.request_approval(p_level smallint, p_action text, p_summary text, p_target_type text,
  p_target uuid, p_payload jsonb, p_agent text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_safe jsonb := coalesce(marketing.setting('safe_permissions'), '[]');
begin
  insert into marketing.approvals (level, action, summary, target_type, target_id, payload, payload_hash, requested_by)
  values (p_level, p_action, p_summary, p_target_type, p_target, p_payload, marketing.hash_payload(p_payload), p_agent)
  returning id into v_id;
  -- Narrow, explicitly configured Level-2 permissions only. Level 3 is never auto-approved (also enforced below).
  if p_level = 2 and v_safe ? p_action then
    update marketing.approvals set status = 'approved', decided_at = now(), note = 'auto: safe permission ' || p_action where id = v_id;
  end if;
  perform marketing.log('agent:' || p_agent, 'approval_requested', v_id::text, jsonb_build_object('level', p_level, 'action', p_action));
  return v_id;
end $$;

create or replace function marketing.guard_approval() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status = 'approved' and new.level = 3 and new.decided_by is null then
    raise exception 'Level 3 actions need an explicit decision by a person';
  end if;
  if new.payload_hash <> marketing.hash_payload(new.payload) then
    raise exception 'payload changed after the hash was taken';
  end if;
  if tg_op = 'UPDATE' and old.payload <> new.payload and old.status <> 'pending' then
    raise exception 'an approval cannot change after a decision';
  end if;
  return new;
end $$;
create trigger approvals_guard before insert or update on marketing.approvals for each row execute function marketing.guard_approval();

-- Begin an external action. Raises unless: no emergency stop, approval approved, not expired, payload unchanged,
-- under the daily limits, and the idempotency key is new. Returns the action id.
create or replace function marketing.begin_action(p_approval uuid, p_idem text, p_worker text, p_platform text default null)
returns bigint language plpgsql security definer set search_path = '' as $$
declare a marketing.approvals; v_id bigint; v_count integer;
begin
  if coalesce((marketing.setting('emergency_stop') #>> '{}')::boolean, false) then raise exception 'emergency stop is on'; end if;
  select * into a from marketing.approvals where id = p_approval for update;
  if a.id is null then raise exception 'unknown approval'; end if;
  if a.status <> 'approved' then raise exception 'approval is %, not approved', a.status; end if;
  if a.expires_at < now() then update marketing.approvals set status = 'expired' where id = a.id; raise exception 'approval expired'; end if;
  if a.payload_hash <> marketing.hash_payload(a.payload) then raise exception 'payload does not match what was approved'; end if;
  if a.level = 3 then raise exception 'Level 3 actions are executed by a person, not by agents'; end if;
  if a.action = 'publish' then
    select count(*) into v_count from marketing.actions x where x.action = 'publish' and x.platform is not distinct from p_platform
       and x.status in ('started', 'confirmed') and (x.started_at at time zone 'Europe/Bucharest')::date = marketing.today();
    if v_count >= coalesce((marketing.setting('max_publish_per_day') #>> '{}')::int, 2) then raise exception 'daily publish limit reached for %', p_platform; end if;
  elsif a.action in ('contact_creator', 'dm', 'reply') then
    select count(*) into v_count from marketing.actions x where x.action in ('contact_creator', 'dm', 'reply')
       and x.status in ('started', 'confirmed') and (x.started_at at time zone 'Europe/Bucharest')::date = marketing.today();
    if v_count >= coalesce((marketing.setting('max_outreach_per_day') #>> '{}')::int, 5) then raise exception 'daily outreach limit reached'; end if;
  end if;
  insert into marketing.actions (approval_id, action, platform, idempotency_key, worker) values (a.id, a.action, p_platform, p_idem, p_worker)
  returning id into v_id;   -- unique idempotency_key: a second attempt with the same key fails here
  perform marketing.log('worker:' || p_worker, 'action_started', v_id::text, jsonb_build_object('approval', a.id, 'action', a.action));
  return v_id;
end $$;

-- Confirm with the platform's own reference (e.g. Buffer post id). Without a reference nothing is marked done.
create or replace function marketing.confirm_action(p_action bigint, p_ref text, p_url text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare x marketing.actions; a marketing.approvals;
begin
  if coalesce(trim(p_ref), '') = '' then raise exception 'a platform reference is required'; end if;
  update marketing.actions set status = 'confirmed', platform_ref = p_ref, platform_url = p_url, finished_at = now()
   where id = p_action and status = 'started' returning * into x;
  if x.id is null then raise exception 'action % is not in progress', p_action; end if;
  update marketing.approvals set status = 'executed', executed_at = now(), execution_ref = p_ref where id = x.approval_id returning * into a;
  if a.target_type = 'content_item' then
    update marketing.content_items set status = case when a.payload ? 'scheduled_for' then 'scheduled' else 'published' end,
           platform_post_id = p_ref, platform_url = p_url, published_at = case when a.payload ? 'scheduled_for' then null else now() end,
           scheduled_for = (a.payload ->> 'scheduled_for')::timestamptz, updated_at = now()
     where id = a.target_id;
  elsif a.target_type = 'opportunity' then
    update marketing.opportunities set status = 'contacted', updated_at = now() where id = a.target_id;
  end if;
  perform marketing.log('worker:' || x.worker, 'action_confirmed', x.id::text, jsonb_build_object('ref', p_ref));
end $$;

create or replace function marketing.fail_action(p_action bigint, p_error text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update marketing.actions set status = 'failed', error = left(p_error, 500), finished_at = now() where id = p_action and status = 'started';
  perform marketing.log('system', 'action_failed', p_action::text, jsonb_build_object('error', left(p_error, 200)));
end $$;

-- Mark a scheduled post as published once the platform confirms (Claude analytics run checks Buffer)
create or replace function marketing.mark_published(p_item uuid, p_ref text, p_url text default null)
returns void language sql security definer set search_path = '' as $$
  update marketing.content_items set status = 'published', published_at = coalesce(published_at, now()), platform_url = coalesce(p_url, platform_url), updated_at = now()
   where id = p_item and platform_post_id = p_ref $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Funnel: waitlist + first-party visit counter (public, privacy-safe)
create table public.waitlist (
  id          bigint generated always as identity primary key,
  email       text not null check (email ~* '^[^@\s]{1,64}@[^@\s]{1,255}\.[a-z]{2,}$' and length(email) <= 254),
  source      text check (length(source) <= 64),
  utm         jsonb not null default '{}',
  consent     boolean not null,
  lang        text check (lang in ('en', 'ro')),
  created_at  timestamptz not null default now()
);
create unique index waitlist_email_lower on public.waitlist (lower(email));
alter table public.waitlist enable row level security;
revoke all on public.waitlist from anon, authenticated;

create table public.web_visits_daily (
  day        date not null,
  path       text not null,
  referrer   text not null default '',
  utm_source text not null default '',
  visits     integer not null default 0,
  primary key (day, path, referrer, utm_source)
);
alter table public.web_visits_daily enable row level security;
revoke all on public.web_visits_daily from anon, authenticated;

-- No cookies, no IP, no user agent stored: only a per-day counter by page, referrer host and utm_source.
create or replace function public.track_visit(p_path text, p_referrer text default '', p_utm_source text default '')
returns void language plpgsql security definer set search_path = '' as $$
declare v_path text := left(coalesce(nullif(regexp_replace(p_path, '[?#].*$', ''), ''), '/'), 80);
        v_ref  text := left(lower(coalesce(substring(p_referrer from '^https?://([^/:?#]+)'), '')), 80);
        v_utm  text := left(lower(regexp_replace(coalesce(p_utm_source, ''), '[^a-z0-9_.-]', '', 'gi')), 40);
begin
  if v_ref in ('noexcuse.vercel.app', 'localhost') then v_ref := ''; end if;
  insert into public.web_visits_daily (day, path, referrer, utm_source, visits)
  values ((now() at time zone 'Europe/Bucharest')::date, v_path, v_ref, v_utm, 1)
  on conflict (day, path, referrer, utm_source) do update set visits = public.web_visits_daily.visits + 1;
end $$;

create or replace function public.join_waitlist(p_email text, p_consent boolean, p_source text default 'landing', p_utm jsonb default '{}', p_lang text default 'en')
returns text language plpgsql security definer set search_path = '' as $$
declare v_recent integer;
begin
  if not coalesce(p_consent, false) then return 'consent_required'; end if;
  if p_email is null or p_email !~* '^[^@\s]{1,64}@[^@\s]{1,255}\.[a-z]{2,}$' or length(p_email) > 254 then return 'invalid_email'; end if;
  -- coarse global flood guard (no IPs are stored anywhere)
  select count(*) into v_recent from public.waitlist where created_at > now() - interval '1 minute';
  if v_recent >= 30 then return 'busy'; end if;
  insert into public.waitlist (email, source, utm, consent, lang)
  values (trim(p_email), left(coalesce(p_source, 'landing'), 64),
          coalesce((select jsonb_object_agg(k, left(v, 60)) from jsonb_each_text(coalesce(p_utm, '{}')) e(k, v) where k in ('utm_source', 'utm_medium', 'utm_campaign', 'utm_content')), '{}'),
          true, case when p_lang in ('en', 'ro') then p_lang else 'en' end)
  on conflict ((lower(email))) do nothing;
  return 'ok';      -- same answer for new and existing e-mails (no enumeration)
end $$;
revoke execute on function public.track_visit(text, text, text), public.join_waitlist(text, boolean, text, jsonb, text) from public;
grant execute on function public.track_visit(text, text, text), public.join_waitlist(text, boolean, text, jsonb, text) to anon, authenticated;

-- Real funnel numbers from the database (aggregates only, no personal data)
create or replace function marketing.collect_db_metrics(p_day date default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare d date := coalesce(p_day, marketing.today()); tz text := 'Europe/Bucharest'; r jsonb;
begin
  r := jsonb_build_object(
    'web_visits',        (select coalesce(sum(visits), 0) from public.web_visits_daily where day = d),
    'waitlist_signups',  (select count(*) from public.waitlist where (created_at at time zone tz)::date = d),
    'waitlist_total',    (select count(*) from public.waitlist),
    'signups',           (select count(*) from public.profiles where (created_at at time zone tz)::date = d),
    'users_total',       (select count(*) from public.profiles),
    'active_users',      (select count(distinct user_id) from public.proofs where (created_at at time zone tz)::date = d),
    'proofs_verified',   (select count(*) from public.proofs where outcome = 'verified' and (created_at at time zone tz)::date = d),
    'paid_web_active',   (select count(*) from public.stripe_subscriptions where status in ('active', 'trialing')),
    'paid_ios_active',   (select count(*) from public.entitlements where is_active)
  );
  insert into marketing.metrics_daily (day, source, metric, value)
  select d, 'db', k, (v #>> '{}')::numeric from jsonb_each(r) e(k, v)
  on conflict (day, source, metric) do update set value = excluded.value, updated_at = now();
  return r;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Admin API (Command Center). Every function checks public.is_admin().
create or replace function marketing.require_admin() returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  return (select auth.uid());
end $$;

create or replace function public.mkt_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform marketing.require_admin();
  return jsonb_build_object(
    'emergency_stop', coalesce((marketing.setting('emergency_stop') #>> '{}')::boolean, false),
    'cost_today_eur', round(marketing.cost_today_eur(), 4),
    'cost_cap_eur', (marketing.setting('daily_cost_cap_eur') #>> '{}')::numeric,
    'tasks', (select jsonb_object_agg(status, n) from (select status, count(*) n from marketing.tasks group by status) s),
    'approvals_pending', (select count(*) from marketing.approvals where status = 'pending'),
    'content', (select jsonb_object_agg(status, n) from (select status, count(*) n from marketing.content_items group by status) s),
    'published_total', (select count(*) from marketing.content_items where status = 'published'),
    'opportunities_open', (select count(*) from marketing.opportunities where status in ('new', 'shortlisted', 'draft_ready', 'pending_approval')),
    'metrics_today', (select jsonb_object_agg(source || ':' || metric, value) from marketing.metrics_daily where day = marketing.today()),
    'metrics_14d', (select jsonb_agg(jsonb_build_object('day', day, 'source', source, 'metric', metric, 'value', value) order by day)
                      from marketing.metrics_daily where day > marketing.today() - 14),
    'strategy', (select jsonb_build_object('title', title, 'body', body, 'data', data, 'at', created_at) from marketing.memory where kind = 'strategy' and active order by created_at desc limit 1),
    'objectives', (select coalesce(jsonb_agg(jsonb_build_object('title', title, 'body', body, 'data', data, 'at', created_at) order by created_at desc), '[]') from (select * from marketing.memory where kind = 'objective' and active order by created_at desc limit 6) o),
    'last_report', (select jsonb_build_object('title', title, 'body', body, 'at', created_at) from marketing.memory where kind = 'report' order by created_at desc limit 1),
    'experiments', (select coalesce(jsonb_agg(to_jsonb(e) order by e.created_at desc), '[]') from (select * from marketing.experiments order by created_at desc limit 10) e)
  );
end $$;

create or replace function public.mkt_agents() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform marketing.require_admin();
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'name', a.name, 'role', a.role, 'runtime', a.runtime, 'max_level', a.max_level, 'status', a.status,
      'cap_eur', a.daily_cost_cap_eur, 'cost_today_eur', round(marketing.cost_today_eur(a.id), 4),
      'last_run_at', a.last_run_at, 'last_status', a.last_status,
      'current', (select jsonb_build_object('id', t.id, 'title', t.title, 'kind', t.kind, 'since', t.locked_at) from marketing.tasks t where t.agent_id = a.id and t.status = 'running' order by t.locked_at desc limit 1),
      'queued', (select count(*) from marketing.tasks t where t.agent_id = a.id and t.status = 'queued'),
      'done_7d', (select count(*) from marketing.tasks t where t.agent_id = a.id and t.status = 'done' and t.finished_at > now() - interval '7 days'),
      'failed_7d', (select count(*) from marketing.tasks t where t.agent_id = a.id and t.status = 'failed' and t.finished_at > now() - interval '7 days')
    ) order by array_position(array['cmo','research','content','creative','social','community','performance','analytics'], a.id)), '[]') from marketing.agents a);
end $$;

create or replace function public.mkt_tasks(p_limit integer default 60, p_status text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform marketing.require_admin();
  return (select coalesce(jsonb_agg(to_jsonb(t) - 'input' || jsonb_build_object('input_keys', (select jsonb_agg(k) from jsonb_object_keys(t.input) k)) order by t.created_at desc), '[]')
            from (select * from marketing.tasks where p_status is null or status = p_status order by created_at desc limit least(p_limit, 200)) t);
end $$;

create or replace function public.mkt_task(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform marketing.require_admin();
  return (select to_jsonb(t) || jsonb_build_object('runs', (select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at), '[]') from marketing.runs r where r.task_id = t.id),
                                                   'children', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'agent', c.agent_id, 'status', c.status)), '[]') from marketing.tasks c where c.parent_id = t.id))
            from marketing.tasks t where t.id = p_id);
end $$;

create or replace function public.mkt_activity(p_limit integer default 80) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform marketing.require_admin();
  return jsonb_build_object(
    'audit', (select coalesce(jsonb_agg(to_jsonb(a) order by a.at desc), '[]') from (select * from marketing.audit order by at desc limit least(p_limit, 300)) a),
    'runs', (select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc), '[]') from (select * from marketing.runs order by created_at desc limit least(p_limit, 300)) r),
    'cost_7d', (select coalesce(jsonb_agg(jsonb_build_object('day', d, 'agent', agent_id, 'usd', usd) order by d), '[]') from (
                 select (created_at at time zone 'Europe/Bucharest')::date d, agent_id, round(sum(cost_usd), 5) usd from marketing.runs
                  where created_at > now() - interval '7 days' group by 1, 2) c));
end $$;

create or replace function public.mkt_content(p_status text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform marketing.require_admin();
  return (select coalesce(jsonb_agg(to_jsonb(c) order by c.updated_at desc), '[]')
            from (select * from marketing.content_items where (p_status is null and status <> 'archived') or status = p_status order by updated_at desc limit 100) c);
end $$;

create or replace function public.mkt_approvals(p_status text default 'pending') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform marketing.require_admin();
  return (select coalesce(jsonb_agg(to_jsonb(a) order by a.created_at desc), '[]')
            from (select * from marketing.approvals where p_status is null or status = p_status order by created_at desc limit 100) a);
end $$;

create or replace function public.mkt_decide(p_approval uuid, p_decision text, p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := marketing.require_admin(); a marketing.approvals;
begin
  if p_decision not in ('approved', 'rejected') then raise exception 'decision must be approved or rejected'; end if;
  update marketing.approvals set status = p_decision, decided_by = v_uid, decided_at = now(), note = left(p_note, 500)
   where id = p_approval and status = 'pending' returning * into a;
  if a.id is null then raise exception 'approval is not pending'; end if;
  if a.target_type = 'content_item' then
    update marketing.content_items set status = case when p_decision = 'approved' then 'approved' else 'rejected' end, updated_at = now() where id = a.target_id;
  elsif a.target_type = 'opportunity' then
    update marketing.opportunities set status = case when p_decision = 'approved' then 'pending_approval' else 'dismissed' end, updated_at = now() where id = a.target_id;
  end if;
  perform marketing.log('user:' || v_uid, 'approval_' || p_decision, a.id::text, jsonb_build_object('action', a.action, 'level', a.level));
  -- tell the CMO, so the decision becomes a learning
  perform marketing.enqueue('cmo', 'cmo.note_decision', 'Learn from the decision on: ' || left(a.summary, 80),
    jsonb_build_object('approval_id', a.id, 'decision', p_decision, 'note', p_note, 'action', a.action, 'summary', a.summary),
    'server', 'decision:' || a.id, null, null, '{}', now(), 8::smallint, 'user:' || v_uid);
end $$;

create or replace function public.mkt_set_agent(p_agent text, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := marketing.require_admin();
begin
  if p_status not in ('active', 'paused') then raise exception 'status must be active or paused'; end if;
  update marketing.agents set status = p_status, updated_at = now() where id = p_agent;
  if not found then raise exception 'unknown agent'; end if;
  perform marketing.log('user:' || v_uid, 'agent_' || p_status, p_agent);
end $$;

create or replace function public.mkt_emergency_stop(p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := marketing.require_admin();
begin
  update marketing.settings set value = to_jsonb(p_on), updated_at = now() where key = 'emergency_stop';
  if p_on then   -- running tasks are released back to the queue; nothing new starts
    update marketing.tasks set status = 'queued', locked_by = null, locked_at = null, error = 'released by emergency stop' where status = 'running';
  end if;
  perform marketing.log('user:' || v_uid, case when p_on then 'emergency_stop_on' else 'emergency_stop_off' end, null);
end $$;

create or replace function public.mkt_settings() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform marketing.require_admin();
  return (select jsonb_object_agg(key, jsonb_build_object('value', value, 'description', description)) from marketing.settings);
end $$;

create or replace function public.mkt_set_setting(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := marketing.require_admin();
begin
  if p_key not in ('daily_cost_cap_eur', 'cycle', 'max_publish_per_day', 'max_outreach_per_day', 'safe_permissions', 'brand') then
    raise exception 'setting % cannot be changed here', p_key;
  end if;
  if p_key = 'safe_permissions' and (jsonb_typeof(p_value) <> 'array' or exists (
       select 1 from jsonb_array_elements_text(p_value) x where x in ('spend', 'launch_campaign', 'change_budget', 'purchase', 'delete', 'production_config', 'contact_creator', 'dm'))) then
    raise exception 'spending, campaigns, deletion, production changes, outreach and DMs always need approval';
  end if;
  if p_key = 'daily_cost_cap_eur' and ((p_value #>> '{}')::numeric < 0 or (p_value #>> '{}')::numeric > 20) then raise exception 'cap must be between 0 and 20 EUR'; end if;
  update marketing.settings set value = p_value, updated_at = now() where key = p_key;
  perform marketing.log('user:' || v_uid, 'setting_changed', p_key, jsonb_build_object('value', p_value));
end $$;

-- Start a workflow by hand (e.g. "run the morning cycle now", "research this topic")
create or replace function public.mkt_start(p_kind text, p_input jsonb default '{}') returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := marketing.require_admin(); v_agent text; v_runtime text := 'server';
begin
  v_agent := case p_kind
    when 'cycle.morning' then 'cmo' when 'cycle.evening' then 'cmo' when 'cmo.plan_week' then 'cmo' when 'report.daily' then 'cmo'
    when 'content.ideas' then 'content' when 'performance.plan' then 'performance' when 'analytics.collect' then 'analytics'
    when 'research.topic' then 'research' when 'community.scan' then 'community' else null end;
  if v_agent is null then raise exception 'unknown workflow %', p_kind; end if;
  if p_kind in ('research.topic', 'community.scan') then v_runtime := 'claude'; end if;
  return marketing.enqueue(v_agent, p_kind, 'Started by hand: ' || p_kind, coalesce(p_input, '{}'), v_runtime, null, null, null, '{}', now(), 3::smallint, 'user:' || v_uid);
end $$;

create or replace function public.mkt_cancel_task(p_task uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := marketing.require_admin();
begin
  update marketing.tasks set status = 'cancelled', finished_at = now(), locked_by = null where id = p_task and status in ('queued', 'blocked', 'failed');
  if not found then raise exception 'only queued, blocked or failed tasks can be cancelled'; end if;
  perform marketing.log('user:' || v_uid, 'task_cancelled', p_task::text);
end $$;

create or replace function public.mkt_retry_task(p_task uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := marketing.require_admin();
begin
  update marketing.tasks set status = 'queued', attempts = 0, error = null, run_after = now(), finished_at = null where id = p_task and status in ('failed', 'blocked');
  if not found then raise exception 'only failed or blocked tasks can be retried'; end if;
  perform marketing.log('user:' || v_uid, 'task_retried', p_task::text);
end $$;

create or replace function public.mkt_memory(p_kind text default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform marketing.require_admin();
  return (select coalesce(jsonb_agg(to_jsonb(m) order by m.created_at desc), '[]') from
            (select * from marketing.memory where (p_kind is null or kind = p_kind) order by created_at desc limit least(p_limit, 200)) m);
end $$;

create or replace function public.mkt_growth() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform marketing.require_admin();
  return (select coalesce(jsonb_agg(to_jsonb(o) order by o.fit_score desc nulls last, o.updated_at desc), '[]') from (select * from marketing.opportunities where status <> 'dismissed' order by updated_at desc limit 150) o);
end $$;

create or replace function public.mkt_set_opportunity(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := marketing.require_admin();
begin
  if p_status not in ('shortlisted', 'dismissed', 'replied', 'partner', 'declined') then raise exception 'not allowed here'; end if;
  update marketing.opportunities set status = p_status, updated_at = now() where id = p_id;
  if p_status = 'shortlisted' then
    perform marketing.enqueue('community', 'community.draft', 'Draft a personal note', jsonb_build_object('opportunity_id', p_id), 'server', 'draft:' || p_id, null, null, '{}', now(), 4::smallint, 'user:' || v_uid);
  end if;
  perform marketing.log('user:' || v_uid, 'opportunity_' || p_status, p_id::text);
end $$;

create or replace function public.mkt_integrations() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform marketing.require_admin();
  return (select coalesce(jsonb_agg(to_jsonb(i) order by i.id), '[]') from marketing.integrations i);
end $$;

-- Attach a real media file to a content item (a rendered video or image URL); required before Instagram publishing.
create or replace function public.mkt_attach_asset(p_item uuid, p_url text, p_type text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := marketing.require_admin();
begin
  if p_type not in ('video', 'image') or p_url !~ '^https://' then raise exception 'an https video or image URL is required'; end if;
  update marketing.content_items set assets = assets || jsonb_build_array(jsonb_build_object('type', p_type, 'url', p_url, 'source', 'user')),
         status = case when status = 'needs_asset' then 'package' else status end, updated_at = now() where id = p_item;
  perform marketing.log('user:' || v_uid, 'asset_attached', p_item::text, jsonb_build_object('type', p_type));
  perform marketing.enqueue('social', 'social.prepare', 'Prepare platform versions', jsonb_build_object('content_id', p_item), 'server', 'prepare:' || p_item || ':' || md5(p_url), null, null, '{}', now(), 4::smallint, 'user:' || v_uid);
end $$;

revoke execute on all functions in schema marketing from public, anon, authenticated;
grant execute on all functions in schema marketing to service_role;
do $$ declare f text; begin
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'mkt\_%' loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- AI usage: marketing calls are logged in public.ai_usage like every other AI feature
alter table public.ai_usage drop constraint if exists ai_usage_feature_check;
alter table public.ai_usage add constraint ai_usage_feature_check check (feature in ('verify', 'appeal', 'coach', 'generate', 'selftest', 'marketing'));
