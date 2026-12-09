-- AI Marketing Department, part 2: the worker's single entry point, the operating-cycle clock and its cron job.
--
-- The marketing schema is not exposed through the REST API. The marketing-tick Edge Function (service role) reaches it
-- through public.mkt_worker(op, args), which only service_role may execute. Claude scheduled agents use the same
-- operations through SQL. Every write goes through the engine's own functions (queue, approvals, gate).

create or replace function public.mkt_worker(p_op text, p_args jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a jsonb := coalesce(p_args, '{}');
  v_id uuid;
  v_ids jsonb := '[]';
  r jsonb;
  item jsonb;
begin
  case p_op
  when 'claim' then
    return (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from marketing.claim(a ->> 'runtime', a ->> 'worker', coalesce((a ->> 'limit')::int, 2)) t);

  when 'complete' then
    perform marketing.complete((a ->> 'task')::uuid, a ->> 'worker', coalesce(a -> 'output', '{}'), a ->> 'model',
      (a ->> 'in')::int, (a ->> 'out')::int, (a ->> 'latency')::int, a ->> 'note');
    return '{"ok":true}';

  when 'fail' then
    return to_jsonb(marketing.fail((a ->> 'task')::uuid, a ->> 'worker', a ->> 'error', coalesce((a ->> 'retryable')::boolean, true),
      a ->> 'model', (a ->> 'in')::int, (a ->> 'out')::int));

  when 'enqueue' then
    if (a ->> 'agent') not in (select id from marketing.agents) then raise exception 'unknown agent %', a ->> 'agent'; end if;
    return to_jsonb(marketing.enqueue(a ->> 'agent', a ->> 'kind', a ->> 'title', coalesce(a -> 'input', '{}'),
      coalesce(a ->> 'runtime', 'server'), a ->> 'idem', (a ->> 'parent')::uuid, (a ->> 'workflow')::uuid,
      coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(a -> 'depends') x), '{}'),
      coalesce((a ->> 'run_after')::timestamptz, now()), coalesce((a ->> 'priority')::smallint, 5::smallint),
      coalesce(a ->> 'created_by', 'system')));

  when 'context' then
    return jsonb_build_object(
      'today', marketing.today(),
      'brand', marketing.setting('brand'),
      'cycle', marketing.setting('cycle'),
      'timezone', marketing.setting('timezone') #>> '{}',
      'strategy', (select jsonb_build_object('title', title, 'body', body, 'data', data, 'at', created_at) from marketing.memory where kind = 'strategy' and active order by created_at desc limit 1),
      'objectives', (select coalesce(jsonb_agg(jsonb_build_object('title', title, 'body', body, 'data', data)), '[]') from (select * from marketing.memory where kind = 'objective' and active order by created_at desc limit 5) o),
      'insights', (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'title', title, 'body', left(body, 600), 'at', created_at)), '[]') from (select * from marketing.memory where kind in ('insight', 'learning', 'decision') and active order by created_at desc limit 12) m),
      'research', (select coalesce(jsonb_agg(jsonb_build_object('title', title, 'body', left(body, 1200), 'at', created_at)), '[]') from (select * from marketing.memory where kind = 'research' and active order by created_at desc limit 4) m),
      'metrics', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'metric', source || ':' || metric, 'value', value) order by day), '[]') from marketing.metrics_daily where day > marketing.today() - 14),
      'content_status', (select coalesce(jsonb_object_agg(status, n), '{}') from (select status, count(*) n from marketing.content_items group by status) s),
      'recent_hooks', (select coalesce(jsonb_agg(hook), '[]') from (select hook from marketing.content_items order by created_at desc limit 40) h),
      'published', (select coalesce(jsonb_agg(jsonb_build_object('hook', hook, 'platform', platform, 'format', format, 'metrics', metrics, 'at', published_at)), '[]') from (select * from marketing.content_items where status = 'published' order by published_at desc limit 10) p),
      'decisions', (select coalesce(jsonb_agg(jsonb_build_object('action', action, 'summary', left(summary, 160), 'status', status, 'note', note)), '[]') from (select * from marketing.approvals where decided_at > now() - interval '14 days' order by decided_at desc limit 15) d),
      'integrations', (select coalesce(jsonb_object_agg(id, status), '{}') from marketing.integrations),
      'experiments', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'hypothesis', hypothesis, 'status', status)), '[]') from (select * from marketing.experiments where status in ('planned', 'running') order by created_at desc limit 5) e)
    );

  when 'memory' then
    if coalesce((a ->> 'replace')::boolean, false) then
      update marketing.memory set active = false where kind = a ->> 'kind' and active;
    end if;
    insert into marketing.memory (kind, agent_id, title, body, data, source_task)
    values (a ->> 'kind', a ->> 'agent', left(a ->> 'title', 200), a ->> 'body', coalesce(a -> 'data', '{}'), (a ->> 'source_task')::uuid)
    returning jsonb_build_object('id', id) into r;
    return r;

  when 'content_insert' then
    for item in select * from jsonb_array_elements(coalesce(a -> 'items', '[]')) loop
      -- duplicate protection: the same hook is never produced twice
      if exists (select 1 from marketing.content_items where lower(trim(hook)) = lower(trim(item ->> 'hook'))) then continue; end if;
      insert into marketing.content_items (workflow_id, pillar, platform, format, audience, hook, objective, cta, success_metric, concept, source_task)
      values ((a ->> 'workflow')::uuid, item ->> 'pillar', item ->> 'platform', item ->> 'format', item ->> 'audience', item ->> 'hook',
              item ->> 'objective', item ->> 'cta', item ->> 'success_metric', item ->> 'angle', (a ->> 'source_task')::uuid)
      returning id into v_id;
      v_ids := v_ids || jsonb_build_object('id', v_id, 'hook', item ->> 'hook', 'score', item -> 'score');
    end loop;
    return v_ids;

  when 'content_get' then
    return (select to_jsonb(c) from marketing.content_items c where id = (a ->> 'id')::uuid);

  when 'content_update' then
    update marketing.content_items set
      concept = coalesce(a ->> 'concept', concept),
      script  = coalesce(a -> 'script', script),
      caption = coalesce(a ->> 'caption', caption),
      package = coalesce(a -> 'package', package),
      assets  = case when a ? 'add_asset' then assets || jsonb_build_array(a -> 'add_asset') else assets end,
      status  = coalesce(a ->> 'status', status),
      updated_at = now()
     where id = (a ->> 'id')::uuid
       and status not in ('approved', 'scheduled', 'published')   -- never rewrite what a person approved
    returning to_jsonb(content_items.*) into r;
    if r is null then raise exception 'content item % cannot be changed now', a ->> 'id'; end if;
    return r;

  when 'request_approval' then
    v_id := marketing.request_approval((a ->> 'level')::smallint, a ->> 'action', a ->> 'summary', a ->> 'target_type',
      (a ->> 'target')::uuid, a -> 'payload', a ->> 'agent');
    if a ->> 'target_type' = 'content_item' then
      update marketing.content_items set approval_id = v_id,
             status = case when (select status from marketing.approvals where id = v_id) = 'approved' then 'approved' else 'pending_approval' end,
             updated_at = now() where id = (a ->> 'target')::uuid;
    elsif a ->> 'target_type' = 'opportunity' then
      update marketing.opportunities set approval_id = v_id, status = 'pending_approval', updated_at = now() where id = (a ->> 'target')::uuid;
    end if;
    return to_jsonb(v_id);

  when 'collect_metrics' then
    return marketing.collect_db_metrics(coalesce((a ->> 'day')::date, marketing.today()));

  when 'opportunity_get' then
    return (select to_jsonb(o) from marketing.opportunities o where id = (a ->> 'id')::uuid);

  when 'opportunity_update' then
    update marketing.opportunities set draft = coalesce(a -> 'draft', draft), status = coalesce(a ->> 'status', status), updated_at = now()
     where id = (a ->> 'id')::uuid;
    return '{"ok":true}';

  when 'opportunity_upsert' then
    insert into marketing.opportunities (kind, name, platform, url, audience, size_hint, fit_score, why, source_task)
    values (a ->> 'kind', a ->> 'name', a ->> 'platform', a ->> 'url', a ->> 'audience', a ->> 'size_hint', (a ->> 'fit_score')::smallint, a ->> 'why', (a ->> 'source_task')::uuid)
    on conflict (kind, url) do update set fit_score = excluded.fit_score, why = excluded.why, updated_at = now()
    returning jsonb_build_object('id', id) into r;
    return r;

  when 'experiment_insert' then
    if exists (select 1 from marketing.experiments where lower(name) = lower(a ->> 'name') and status in ('planned', 'running')) then return '{"skipped":true}'; end if;
    insert into marketing.experiments (name, hypothesis, metric, variants, min_sample)
    values (a ->> 'name', a ->> 'hypothesis', a ->> 'metric', coalesce(a -> 'variants', '[]'), a ->> 'min_sample')
    returning jsonb_build_object('id', id) into r;
    return r;

  when 'integration' then
    update marketing.integrations set status = a ->> 'status', detail = left(a ->> 'detail', 300), checked_at = now(), checked_by = a ->> 'by'
     where id = a ->> 'id';
    return '{"ok":true}';

  when 'begin_action' then
    return to_jsonb(marketing.begin_action((a ->> 'approval')::uuid, a ->> 'idem', a ->> 'worker', a ->> 'platform'));
  when 'confirm_action' then
    perform marketing.confirm_action((a ->> 'action')::bigint, a ->> 'ref', a ->> 'url');
    return '{"ok":true}';
  when 'fail_action' then
    perform marketing.fail_action((a ->> 'action')::bigint, a ->> 'error');
    return '{"ok":true}';

  when 'cycle_due' then
    -- Called every tick: enqueues each operating-cycle run once per local day, once its time has passed.
    declare
      c jsonb := marketing.setting('cycle');
      tz text := coalesce(marketing.setting('timezone') #>> '{}', 'Europe/Bucharest');
      local_now time := (now() at time zone tz)::time;
      d date := marketing.today();
      slot text;
    begin
      if not coalesce((c ->> 'enabled')::boolean, true) then return '[]'; end if;
      foreach slot in array array['morning', 'midday', 'evening'] loop
        if c ? slot and local_now >= (c ->> slot)::time and local_now < (c ->> slot)::time + interval '3 hours' then
          v_id := marketing.enqueue(case slot when 'midday' then 'social' else 'cmo' end, 'cycle.' || slot,
                    initcap(slot) || ' cycle ' || d, jsonb_build_object('day', d), 'server', 'cycle:' || slot || ':' || d,
                    null, null, '{}', now(), 2::smallint, 'clock');
          v_ids := v_ids || to_jsonb(v_id);
        end if;
      end loop;
      return v_ids;
    end;

  else
    raise exception 'unknown worker operation %', p_op;
  end case;
end $$;
revoke execute on function public.mkt_worker(text, jsonb) from public, anon, authenticated;
grant execute on function public.mkt_worker(text, jsonb) to service_role;

-- Opportunities approved for contact stay visible as "approved, not yet sent" until a worker confirms the send.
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
  elsif a.target_type = 'opportunity' and p_decision = 'rejected' then
    update marketing.opportunities set status = 'draft_ready', updated_at = now() where id = a.target_id;
  end if;
  perform marketing.log('user:' || v_uid, 'approval_' || p_decision, a.id::text, jsonb_build_object('action', a.action, 'level', a.level));
  perform marketing.enqueue('cmo', 'cmo.note_decision', 'Learn from the decision on: ' || left(a.summary, 80),
    jsonb_build_object('approval_id', a.id, 'decision', p_decision, 'note', p_note, 'action', a.action, 'summary', a.summary),
    'server', 'decision:' || a.id, null, null, '{}', now(), 8::smallint, 'user:' || v_uid);
end $$;
revoke execute on function public.mkt_decide(uuid, text, text) from public, anon;
grant execute on function public.mkt_decide(uuid, text, text) to authenticated;

-- The marketing worker runs every 10 minutes. A tick that finds no work costs nothing (no AI call).
-- Guarded: pg_cron/pg_net/Vault exist on Supabase, not in the local test database.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from pg_extension where extname = 'pg_net') then
    if exists (select 1 from cron.job where jobname = 'noexcuse-marketing-tick') then perform cron.unschedule('noexcuse-marketing-tick'); end if;
    perform cron.schedule('noexcuse-marketing-tick', '*/10 * * * *', $job$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/marketing-tick',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
        body := '{}'::jsonb, timeout_milliseconds := 145000)
    $job$);
  end if;
end $$;
