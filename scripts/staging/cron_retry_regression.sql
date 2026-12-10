-- STAGING ONLY. Real-backend regression test for cron-tick's retry filter (rules.ts staleFilter, PostgREST
-- `or` with quoted timestamps) and its atomic claim. It needs the deployed cron-tick function and pg_cron.
--
-- Run PART 1, wait 2–3 minutes (cron-tick runs every minute), then run PART 2. PART 3 cleans up.
-- Refuses to run on the production project.

-- ===================== PART 1: setup =====================
do $$
begin
  if exists (select 1 from vault.decrypted_secrets where name = 'project_url' and decrypted_secret like '%ibsrtuyrflvprmjuuoqb%') then
    raise exception 'This is the PRODUCTION project. The regression test runs on staging only.';
  end if;
end $$;

insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at) values
  ('5a000000-0000-4000-8000-000000000001', 'cron-regression@staging.invalid', '{"display_name":"Cron Test","timezone":"UTC"}', now())
on conflict (id) do nothing;

-- Three commitments, each with a target whose window is open now (so the "missed window" rule doesn't settle it).
insert into public.habits (id, user_id, title, target_time, weekdays) values
  ('5a000000-0000-4000-8000-0000000000a1', '5a000000-0000-4000-8000-000000000001', 'Retry A', '07:00', '{1,2,3,4,5,6,7}'),
  ('5a000000-0000-4000-8000-0000000000a2', '5a000000-0000-4000-8000-000000000001', 'Excuse B', '07:00', '{1,2,3,4,5,6,7}'),
  ('5a000000-0000-4000-8000-0000000000a3', '5a000000-0000-4000-8000-000000000001', 'Live C', '07:00', '{1,2,3,4,5,6,7}')
on conflict (id) do nothing;
insert into public.targets (id, habit_id, user_id, local_date, due_at)
select ('5a000000-0000-4000-8000-0000000000b' || n)::uuid, ('5a000000-0000-4000-8000-0000000000a' || n)::uuid,
       '5a000000-0000-4000-8000-000000000001', current_date + 1000, now() + interval '10 minutes'
  from generate_series(1, 3) n
on conflict do nothing;
insert into public.capture_sessions (id, user_id, target_id, issued_at, expires_at, used_at)
select ('5a000000-0000-4000-8000-0000000000c' || n)::uuid, '5a000000-0000-4000-8000-000000000001',
       ('5a000000-0000-4000-8000-0000000000b' || n)::uuid, now() - interval '20 minutes', now() - interval '17 minutes', now() - interval '18 minutes'
  from generate_series(1, 3) n
on conflict do nothing;
-- A: provider error, idle 10 minutes → must be CLAIMED (judged_at moves to now). No photo is stored, so the
--    retry stops right after the claim, before any AI call (no cost).
-- B: provider error, attempts used up → its target must be EXCUSED, without points.
-- C: still processing, created 1 minute ago (a live verification may be running) → must NOT be touched.
insert into public.proofs (id, user_id, target_id, capture_session_id, storage_path, received_at, created_at, outcome, judged_at, attempts) values
  ('5a000000-0000-4000-8000-0000000000d1', '5a000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-0000000000b1', '5a000000-0000-4000-8000-0000000000c1',
   'missing/a.jpg', now() - interval '20 minutes', now() - interval '20 minutes', 'error', now() - interval '10 minutes', 1),
  ('5a000000-0000-4000-8000-0000000000d2', '5a000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-0000000000b2', '5a000000-0000-4000-8000-0000000000c2',
   'missing/b.jpg', now() - interval '20 minutes', now() - interval '20 minutes', 'error', now() - interval '10 minutes', 5),
  ('5a000000-0000-4000-8000-0000000000d3', '5a000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-0000000000b3', '5a000000-0000-4000-8000-0000000000c3',
   'missing/c.jpg', now() - interval '1 minute', now() - interval '1 minute', 'processing', null, 0)
on conflict do nothing;
select 'setup done at ' || now() as status;

-- ===================== PART 2: check (after 2–3 minutes) =====================
select
  (select judged_at > now() - interval '4 minutes' from public.proofs where id = '5a000000-0000-4000-8000-0000000000d1') as a_claimed_by_retry,
  (select status = 'excused' from public.targets where id = '5a000000-0000-4000-8000-0000000000b2')                    as b_excused,
  (select count(*) = 0 from public.score_events where target_id = '5a000000-0000-4000-8000-0000000000b2')               as b_no_points,
  (select judged_at is null from public.proofs where id = '5a000000-0000-4000-8000-0000000000d3')                       as c_untouched,
  (select d.status || ' at ' || d.start_time from cron.job_run_details d join cron.job j using (jobid)
    where j.jobname like '%tick%' order by d.start_time desc limit 1)                                                    as last_cron_run;
-- PASS = the first four columns are all true. If a_claimed_by_retry and b_excused are false, check the
-- cron-tick logs (Edge Functions › cron-tick › Logs) for a PostgREST "failed to parse" error.

-- ===================== PART 3: cleanup =====================
-- delete from auth.users where id = '5a000000-0000-4000-8000-000000000001';  -- cascades to everything above
