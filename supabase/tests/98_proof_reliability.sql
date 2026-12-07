-- Photo Proof reliability: the SQL behind verify-proof's rollback (_shared/proofRollback.ts) and cron-tick's
-- retry claim (rules.ts staleFilter), run as the service role exactly as the Edge Functions issue them.
\set QUIET on
\pset tuples_only on

create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond, false) then raise exception 'FAIL: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.as_service() returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', '', false); execute 'set role service_role'; end $$;

reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('98000000-0000-0000-0000-000000000001', 'rel@test', '{"display_name":"Rel","timezone":"Europe/Bucharest"}');
insert into public.habits (id, user_id, title, target_time, weekdays) values
  ('98000000-0000-0000-0000-0000000000a1', '98000000-0000-0000-0000-000000000001', 'Read 20 pages', '07:00', '{1,2,3,4,5,6,7}');
insert into public.targets (id, habit_id, user_id, local_date, due_at) values
  ('98000000-0000-0000-0000-0000000000b1', '98000000-0000-0000-0000-0000000000a1', '98000000-0000-0000-0000-000000000001',
   current_date, now() - interval '5 minutes')
  on conflict (habit_id, local_date) do update set status = 'pending', id = excluded.id;
insert into public.capture_sessions (id, user_id, target_id, issued_at, expires_at) values
  ('98000000-0000-0000-0000-0000000000c1', '98000000-0000-0000-0000-000000000001', '98000000-0000-0000-0000-0000000000b1',
   now() - interval '1 minute', now() + interval '2 minutes');

select pg_temp.as_service();

-- ---------- verify-proof: claim, partial store, rollback ----------
-- Claim (verify-proof): update ... where used_at is null.
update public.capture_sessions set used_at = '2026-12-07T10:00:00Z' where id = '98000000-0000-0000-0000-0000000000c1' and used_at is null;
select pg_temp.ok((select used_at is not null from public.capture_sessions where id = '98000000-0000-0000-0000-0000000000c1'), 'the session is claimed');
-- A second concurrent claim gets nothing.
with c as (update public.capture_sessions set used_at = now() where id = '98000000-0000-0000-0000-0000000000c1' and used_at is null returning id)
select pg_temp.ok((select count(*) = 0 from c), 'a second claim of the same session gets nothing');

-- The proof row and its items were stored, then a later step failed.
insert into public.proofs (id, user_id, target_id, capture_session_id, storage_path, received_at) values
  ('98000000-0000-0000-0000-0000000000d1', '98000000-0000-0000-0000-000000000001', '98000000-0000-0000-0000-0000000000b1',
   '98000000-0000-0000-0000-0000000000c1', 'u/p.jpg', now());
insert into public.proof_items (proof_id, user_id, kind, position, storage_path, sha256, dhash) values
  ('98000000-0000-0000-0000-0000000000d1', '98000000-0000-0000-0000-000000000001', 'live', 0, 'u/p.jpg', repeat('a', 64), null);
insert into public.evidence_signatures (proof_item_id, user_id, signature)
  select id, user_id, repeat('0', 32) from public.proof_items where proof_id = '98000000-0000-0000-0000-0000000000d1';

-- Rollback step 1 (deleteProof): the row goes, and its items and signatures with it.
delete from public.proofs where id = '98000000-0000-0000-0000-0000000000d1';
select pg_temp.ok((select count(*) = 0 from public.proof_items where proof_id = '98000000-0000-0000-0000-0000000000d1'), 'rollback: proof items are removed with the proof');
select pg_temp.ok((select count(*) = 0 from public.evidence_signatures where user_id = '98000000-0000-0000-0000-000000000001'), 'rollback: similarity signatures are removed with the proof');
select pg_temp.ok((select count(*) = 0 from public.score_events where target_id = '98000000-0000-0000-0000-0000000000b1'), 'rollback: no points changed');
-- Rollback step 2 (releaseSession) only clears the value this request set.
update public.capture_sessions set used_at = null where id = '98000000-0000-0000-0000-0000000000c1' and used_at = '2026-12-07T10:00:01Z';
select pg_temp.ok((select used_at is not null from public.capture_sessions where id = '98000000-0000-0000-0000-0000000000c1'), 'release: another request''s claim is never cleared');
update public.capture_sessions set used_at = null where id = '98000000-0000-0000-0000-0000000000c1' and used_at = '2026-12-07T10:00:00Z';
select pg_temp.ok((select used_at is null from public.capture_sessions where id = '98000000-0000-0000-0000-0000000000c1'), 'release: the session can be used again with the same photos');
select pg_temp.ok((select status = 'pending' from public.targets where id = '98000000-0000-0000-0000-0000000000b1'), 'the target is still pending after a technical failure');
-- The failed attempt does not use one of the target's submissions (ai_limits_check counts proofs).
select pg_temp.ok((select count(*) = 0 from public.proofs where target_id = '98000000-0000-0000-0000-0000000000b1'), 'a failed attempt leaves no proof to count against the target');

-- ---------- cron-tick: retry claim ----------
-- A proof still "processing" that a live request may still be judging (created 1 minute ago).
insert into public.proofs (id, user_id, target_id, capture_session_id, storage_path, received_at, created_at) values
  ('98000000-0000-0000-0000-0000000000d2', '98000000-0000-0000-0000-000000000001', '98000000-0000-0000-0000-0000000000b1',
   '98000000-0000-0000-0000-0000000000c1', 'u/p2.jpg', now() - interval '1 minute', now() - interval '1 minute');
-- staleFilter(now - 4 min): judged_at < X or (judged_at is null and created_at < X)
create or replace function pg_temp.claim(p uuid) returns integer language plpgsql as $$
declare n integer; x timestamptz := now() - interval '4 minutes';
begin
  with c as (update public.proofs set judged_at = now()
              where id = p and outcome in ('processing', 'error')
                and (judged_at < x or (judged_at is null and created_at < x)) returning id)
  select count(*) into n from c;
  return n;
end $$;
select pg_temp.ok(pg_temp.claim('98000000-0000-0000-0000-0000000000d2') = 0, 'retry: a proof a live request may still be judging is not claimed');
update public.proofs set created_at = now() - interval '10 minutes' where id = '98000000-0000-0000-0000-0000000000d2';
select pg_temp.ok(pg_temp.claim('98000000-0000-0000-0000-0000000000d2') = 1, 'retry: an idle proof is claimed');
select pg_temp.ok(pg_temp.claim('98000000-0000-0000-0000-0000000000d2') = 0, 'retry: an overlapping tick cannot claim it again');
update public.proofs set judged_at = now() - interval '5 minutes', outcome = 'error' where id = '98000000-0000-0000-0000-0000000000d2';
select pg_temp.ok(pg_temp.claim('98000000-0000-0000-0000-0000000000d2') = 1, 'retry: a provider error is retried once it has been idle');
update public.proofs set judged_at = now() - interval '5 minutes', outcome = 'verified' where id = '98000000-0000-0000-0000-0000000000d2';
select pg_temp.ok(pg_temp.claim('98000000-0000-0000-0000-0000000000d2') = 0, 'retry: a judged proof is never claimed');
reset role;
