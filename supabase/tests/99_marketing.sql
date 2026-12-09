-- AI Marketing Department engine: queue, handoffs, costs, approvals, the external-action gate, kill switch, funnel.
\set QUIET on
\pset tuples_only on

create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', coalesce(p::text, ''), false); execute 'set role authenticated'; end $$;
create or replace function pg_temp.as_anon() returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', '', false); execute 'set role anon'; end $$;
create or replace function pg_temp.as_service() returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', '', false); execute 'set role service_role'; end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', '', false); execute 'reset role'; end $$;
create or replace function pg_temp.expect_error(sql text, needle text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then
    if position(needle in sqlerrm) = 0 then raise exception 'expected error containing "%", got "%"', needle, sqlerrm; end if;
    return;
  end;
  raise exception 'expected error containing "%" but statement succeeded: %', needle, sql;
end $$;
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond, false) then raise exception 'FAIL: %', msg; end if; raise notice 'ok - %', msg; end $$;

select pg_temp.as_admin();
insert into auth.users (id, email, raw_user_meta_data) values
  ('f9000000-0000-0000-0000-000000000001', 'mkt-admin@test', '{"display_name":"Ada","timezone":"Europe/Bucharest"}'),
  ('f9000000-0000-0000-0000-000000000002', 'mkt-user@test', '{"display_name":"Uma","timezone":"Europe/Bucharest"}')
on conflict do nothing;
insert into public.admins (user_id) values ('f9000000-0000-0000-0000-000000000001') on conflict do nothing;
insert into public.ai_pricing (model, input_per_m, output_per_m, source) values ('gemini-3.1-flash-lite', 0.25, 1.50, 'test')
on conflict (model) do nothing;
create temp table mx (k text primary key, v text);
grant all on mx to authenticated, service_role, anon;

-- ---------- access ----------
select pg_temp.as_anon();
select pg_temp.expect_error($$select public.mkt_overview()$$, 'permission denied');
select pg_temp.expect_error($$select * from marketing.tasks$$, 'permission denied');
select pg_temp.ok(true, 'anonymous visitors cannot reach the marketing engine');
select pg_temp.as_user('f9000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($$select public.mkt_overview()$$, 'admin only');
select pg_temp.expect_error($$select public.mkt_emergency_stop(true)$$, 'admin only');
select pg_temp.expect_error($$select marketing.claim('server', 'x', 1)$$, 'permission denied');
select pg_temp.ok(true, 'signed-in non-admins cannot read or control the engine');
select pg_temp.as_user('f9000000-0000-0000-0000-000000000001');
select pg_temp.ok(jsonb_typeof(public.mkt_overview()) = 'object', 'an admin gets the overview');
select pg_temp.ok(jsonb_array_length(public.mkt_agents()) = 8, 'eight agents are registered');

-- ---------- queue: idempotency, dependencies, handoff, cost ----------
select pg_temp.as_service();
insert into mx values ('t1', marketing.enqueue('content', 'test.kind', 'first', '{}', 'server', 'mx-1')::text);
select pg_temp.ok(marketing.enqueue('content', 'test.kind', 'dupe', '{}', 'server', 'mx-1')::text = (select v from mx where k = 't1'), 'the same idempotency key returns the existing task');
insert into mx values ('t2', marketing.enqueue('content', 'test.kind', 'second', '{}', 'server', 'mx-2', null, null, array[(select v::uuid from mx where k = 't1')])::text);
select pg_temp.ok((select count(*) from marketing.claim('server', 'w', 10) c where c.idempotency_key like 'mx-%') = 1, 'a task waits for its dependency');
select marketing.complete((select v::uuid from mx where k = 't1'), 'w', '{"ok":true}', 'gemini-3.1-flash-lite', 2000, 800, 900);
select pg_temp.ok((select count(*) from marketing.claim('server', 'w', 10) c where c.idempotency_key = 'mx-2') = 1, 'finishing a task releases the next agent''s task');
select pg_temp.ok(marketing.cost_today_eur('content') > 0, 'AI cost is recorded per agent');
select pg_temp.ok(marketing.fail((select v::uuid from mx where k = 't2'), 'w', 'boom', true) = 'queued', 'a retryable failure goes back to the queue with backoff');
select pg_temp.ok((select run_after > now() from marketing.tasks where idempotency_key = 'mx-2'), 'the retry waits');
update marketing.tasks set attempts = max_attempts, status = 'running' where idempotency_key = 'mx-2';
select pg_temp.ok(marketing.fail((select v::uuid from mx where k = 't2'), 'w', 'boom', true) = 'failed', 'after the retry limit the task fails');

-- per-agent cap
update marketing.agents set daily_cost_cap_eur = 0 where id = 'research';
select marketing.enqueue('research', 'test.kind', 'capped', '{}', 'server', 'mx-cap');
select pg_temp.ok((select count(*) from marketing.claim('server', 'w', 10) c where c.idempotency_key = 'mx-cap') = 0, 'an agent at its daily cap is not given work');
update marketing.agents set daily_cost_cap_eur = 0.15 where id = 'research';

-- ---------- approvals and the external-action gate ----------
insert into marketing.content_items (id, pillar, platform, format, audience, hook, objective, cta, success_metric)
values ('f9100000-0000-0000-0000-000000000001', 'discipline', 'instagram', 'reel', 'students', 'h', 'o', 'c', 'saves');
insert into mx values ('ap', marketing.request_approval(2::smallint, 'publish', 'post', 'content_item', 'f9100000-0000-0000-0000-000000000001', '{"caption":"x"}', 'social')::text);
select pg_temp.expect_error($$select marketing.begin_action((select v::uuid from mx where k = 'ap'), 'mx-act', 'w', 'instagram')$$, 'not approved');
select pg_temp.as_user('f9000000-0000-0000-0000-000000000001');
select public.mkt_decide((select v::uuid from mx where k = 'ap'), 'approved', 'fine');
select pg_temp.as_service();
select pg_temp.ok((select status from marketing.content_items where id = 'f9100000-0000-0000-0000-000000000001') = 'approved', 'approving moves the content item to approved');
insert into mx values ('act', marketing.begin_action((select v::uuid from mx where k = 'ap'), 'mx-act', 'w', 'instagram')::text);
select pg_temp.expect_error($$select marketing.begin_action((select v::uuid from mx where k = 'ap'), 'mx-act', 'w', 'instagram')$$, 'duplicate key');
select pg_temp.expect_error($$select marketing.confirm_action((select v::bigint from mx where k = 'act'), '')$$, 'platform reference is required');
select marketing.confirm_action((select v::bigint from mx where k = 'act'), 'buffer-123', 'https://instagram.com/p/x');
select pg_temp.ok((select status = 'published' and platform_post_id = 'buffer-123' from marketing.content_items where id = 'f9100000-0000-0000-0000-000000000001'), 'published only with the platform''s own reference');

-- Level 3: never automatic, never executed by an agent
insert into mx values ('l3', marketing.request_approval(3::smallint, 'spend', 'ads', 'campaign', null, '{"eur":10}', 'performance')::text);
select pg_temp.expect_error($$update marketing.approvals set status = 'approved' where id = (select v::uuid from mx where k = 'l3')$$, 'Level 3');
select pg_temp.expect_error($$update marketing.approvals set payload = '{"eur":1000}' where id = (select v::uuid from mx where k = 'l3')$$, 'payload changed');
select pg_temp.as_user('f9000000-0000-0000-0000-000000000001');
select public.mkt_decide((select v::uuid from mx where k = 'l3'), 'approved', 'test');
select pg_temp.as_service();
select pg_temp.expect_error($$select marketing.begin_action((select v::uuid from mx where k = 'l3'), 'mx-l3', 'w')$$, 'executed by a person');
select pg_temp.ok(true, 'Level 3 needs a person and is never executed by an agent');
select pg_temp.as_user('f9000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($$select public.mkt_set_setting('safe_permissions', '["spend"]')$$, 'always need approval');
select pg_temp.expect_error($$select public.mkt_set_setting('safe_permissions', '["dm"]')$$, 'always need approval');
select pg_temp.ok(true, 'spending, outreach and DMs cannot be made automatic');

-- ---------- emergency stop ----------
select public.mkt_emergency_stop(true);
select pg_temp.as_service();
select marketing.enqueue('content', 'test.kind', 'stopped', '{}', 'server', 'mx-stop');
select pg_temp.ok((select count(*) from marketing.claim('server', 'w', 10)) = 0, 'nothing is claimed during the emergency stop');
select pg_temp.expect_error($$select marketing.begin_action((select v::uuid from mx where k = 'ap'), 'mx-act-2', 'w', 'instagram')$$, 'emergency stop');
select pg_temp.as_user('f9000000-0000-0000-0000-000000000001');
select public.mkt_emergency_stop(false);

-- ---------- funnel ----------
select pg_temp.as_anon();
select pg_temp.ok(public.join_waitlist('a@b.co', false) = 'consent_required', 'the waitlist needs consent');
select pg_temp.ok(public.join_waitlist('nope', true) = 'invalid_email', 'the waitlist rejects invalid e-mails');
select pg_temp.ok(public.join_waitlist('Mx@Test.io', true) = 'ok' and public.join_waitlist('mx@test.io', true) = 'ok', 'joining twice answers the same (no enumeration)');
select public.track_visit('/?utm_source=x', 'https://www.tiktok.com/@a', 'TikTok');
select pg_temp.expect_error($$select * from public.waitlist$$, 'permission denied');
select pg_temp.as_service();
select pg_temp.ok((select count(*) from public.waitlist where lower(email) = 'mx@test.io') = 1, 'one row per e-mail');
select pg_temp.ok((select visits from public.web_visits_daily where path = '/' and referrer = 'www.tiktok.com' and utm_source = 'tiktok') = 1, 'visits are counted by page, referrer host and source only');
select pg_temp.ok((marketing.collect_db_metrics() ->> 'waitlist_total')::int >= 1, 'funnel metrics come from real tables');
\echo 'PASSED 99_marketing'
