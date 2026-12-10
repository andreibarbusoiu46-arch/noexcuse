-- ROLLBACK for migration 20261123100000_evidence_similarity (M1). Normally NOT needed: M1 only adds objects that the
-- previous Edge Functions never use, so it can stay in place after a rollback. Run only if the objects themselves
-- cause a problem, and only after verify-proof was rolled back (the new verify-proof needs them).
-- Removes: trigger, 3 functions, table (its rows are derived photo signatures; nothing else depends on them).
drop trigger if exists proofs_evidence_deleted_signatures on public.proofs;
drop function if exists public.evidence_signatures_on_evidence_deleted();
drop function if exists public.find_duplicate_evidence_v2(uuid, uuid, text[], text[], integer, uuid);
drop function if exists public.recent_evidence_signatures(uuid, uuid, uuid, integer);
drop table if exists public.evidence_signatures;
select (to_regclass('public.evidence_signatures') is null) as table_removed,
       not exists (select 1 from pg_trigger where tgname = 'proofs_evidence_deleted_signatures') as trigger_removed;
