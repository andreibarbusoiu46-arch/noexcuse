-- STAGING ONLY. Regression: proofs left in "error" on targets that are already excused/settled must not
-- starve the retry of a proof whose target is still pending (cron-tick filters target.status in the query).
-- Before the fix, cron-tick read the oldest 3 error/processing proofs and only then skipped non-pending
-- targets, so 3+ stale proofs blocked every retry. No photo is stored: the retry stops right after the claim,
-- before any AI call (no cost). Run PART 1, wait 2–3 minutes, run PART 2, then PART 3.

-- ===================== PART 1: setup =====================
do $$
begin
  if exists (select 1 from vault.decrypted_secrets where name = 'project_url' and decrypted_secret like '%ibsrtuyrflvprmjuuoqb%') then
    raise exception 'This is the PRODUCTION project. The regression test runs on staging only.';
  end if;
end $$;
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at) values
  ('5b000000-0000-4000-8000-000000000001', 'cron-starvation@staging.invalid', '{"display_name":"Cron Starvation","timezone":"UTC"}', now())
on conflict (id) do nothing;
insert into public.habits (id, user_id, title, target_time, weekdays)
select ('5b000000-0000-4000-8000-0000000000a' || n)::uuid, '5b000000-0000-4000-8000-000000000001', 'Stale ' || n, '07:00', '{1,2,3,4,5,6,7}'
  from generate_series(1, 5) n on conflict (id) do nothing;
-- Targets 1–4: already excused (their proofs stay "error" forever). Target 5: pending, window open.
insert into public.targets (id, habit_id, user_id, local_date, due_at, status)
select ('5b000000-0000-4000-8000-0000000000b' || n)::uuid, ('5b000000-0000-4000-8000-0000000000a' || n)::uuid,
       '5b000000-0000-4000-8000-000000000001', current_date + 2000 + n,
       case when n < 5 then now() - interval '3 days' else now() + interval '10 minutes' end,
       case when n < 5 then 'excused' else 'pending' end::public.target_status
  from generate_series(1, 5) n on conflict do nothing;
insert into public.capture_sessions (id, user_id, target_id, issued_at, expires_at, used_at)
select ('5b000000-0000-4000-8000-0000000000c' || n)::uuid, '5b000000-0000-4000-8000-000000000001',
       ('5b000000-0000-4000-8000-0000000000b' || n)::uuid, now() - interval '20 minutes', now() - interval '17 minutes', now() - interval '18 minutes'
  from generate_series(1, 5) n on conflict do nothing;
-- Stale proofs are OLDER (created first), exactly the case that filled the batch.
insert into public.proofs (id, user_id, target_id, capture_session_id, storage_path, received_at, created_at, outcome, judged_at, attempts)
select ('5b000000-0000-4000-8000-0000000000d' || n)::uuid, '5b000000-0000-4000-8000-000000000001', ('5b000000-0000-4000-8000-0000000000b' || n)::uuid,
       ('5b000000-0000-4000-8000-0000000000c' || n)::uuid, 'missing/s' || n || '.jpg',
       now() - interval '20 minutes', now() - interval '3 days' + n * interval '1 minute', 'error', now() - interval '2 days', 5
  from generate_series(1, 4) n on conflict do nothing;
insert into public.proofs (id, user_id, target_id, capture_session_id, storage_path, received_at, created_at, outcome, judged_at, attempts) values
  ('5b000000-0000-4000-8000-0000000000d5', '5b000000-0000-4000-8000-000000000001', '5b000000-0000-4000-8000-0000000000b5', '5b000000-0000-4000-8000-0000000000c5',
   'missing/p.jpg', now() - interval '20 minutes', now() - interval '20 minutes', 'error', now() - interval '10 minutes', 1)
on conflict do nothing;
select 'setup done at ' || now() as status;

-- ===================== PART 2: check (after 2–3 minutes) =====================
select
  (select judged_at > now() - interval '4 minutes' from public.proofs where id = '5b000000-0000-4000-8000-0000000000d5') as pending_proof_claimed,
  (select count(*) = 4 from public.proofs where user_id = '5b000000-0000-4000-8000-000000000001' and outcome = 'error' and judged_at < now() - interval '1 day') as stale_untouched,
  (select count(*) = 0 from public.score_events where user_id = '5b000000-0000-4000-8000-000000000001') as no_points,
  (select count(*) = 0 from public.ai_usage where user_id = '5b000000-0000-4000-8000-000000000001') as no_ai_calls;
-- PASS = all four true.

-- ===================== PART 3: cleanup =====================
-- delete from auth.users where id = '5b000000-0000-4000-8000-000000000001';  -- cascades
