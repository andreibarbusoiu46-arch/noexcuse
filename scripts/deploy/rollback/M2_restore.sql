-- ROLLBACK for migration 20261125100000_launch_readiness (M2). Restores the two functions EXACTLY as they are in
-- production before M2 (read with pg_get_functiondef on 8 Dec 2026; md5 export_my_data 6eaf8d489b2274ff5565d0a230e041c7,
-- get_entitlement 40240210d252097d6ec7cadaacef457e), with the same grants. evidence_for_user_deletion_page is left in
-- place: harmless and unused by the previous functions. Run only after the Edge Functions were rolled back too.
-- Tested on staging: rollback, then the forward migration again (see scripts/deploy/rollback/README.md).
CREATE OR REPLACE FUNCTION public.export_my_data()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  return jsonb_build_object(
    'exported_at', now(),
    'profile', (select to_jsonb(p) from public.profiles p where id = v_uid),
    'commitments', (select coalesce(jsonb_agg(to_jsonb(h)), '[]') from public.habits h where user_id = v_uid),
    'targets', (select coalesce(jsonb_agg(to_jsonb(t)), '[]') from public.targets t where user_id = v_uid),
    'proofs', (select coalesce(jsonb_agg(to_jsonb(p) - 'ai_raw'), '[]') from public.proofs p where user_id = v_uid),
    'points_ledger', (select coalesce(jsonb_agg(to_jsonb(s)), '[]') from public.score_events s where user_id = v_uid),
    'challenges', (select coalesce(jsonb_agg(to_jsonb(c)), '[]') from public.challenges c where user_id = v_uid),
    'appeals', (select coalesce(jsonb_agg(to_jsonb(a) - 'ai_raw'), '[]') from public.appeals a where user_id = v_uid),
    'coach_messages', (select coalesce(jsonb_agg(to_jsonb(m)), '[]') from public.coach_messages m where user_id = v_uid),
    'weekly_reports', (select coalesce(jsonb_agg(to_jsonb(r)), '[]') from public.weekly_reports r where user_id = v_uid),
    'achievements', (select coalesce(jsonb_agg(to_jsonb(a)), '[]') from public.achievements a where user_id = v_uid),
    'entitlement', (select to_jsonb(e) from public.entitlements e where user_id = v_uid)
  );
end $function$;

CREATE OR REPLACE FUNCTION public.get_entitlement()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_uid uuid := auth.uid(); s public.stripe_subscriptions; e public.entitlements;
begin
  if v_uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select * into s from public.stripe_subscriptions where user_id = v_uid
   order by (status in ('trialing', 'active')) desc, updated_at desc limit 1;
  select * into e from public.entitlements where user_id = v_uid;
  if s.subscription_id is not null and (s.status in ('trialing', 'active') or not coalesce(e.is_active, false)) then
    return jsonb_build_object(
      'source', 'stripe', 'is_active', public.has_premium(v_uid), 'status', s.status,
      'period_type', case when s.status = 'trialing' then 'trial' else 'normal' end,
      'expires_at', coalesce(case when s.status = 'trialing' then s.trial_end end, s.current_period_end),
      'will_renew', s.status in ('trialing', 'active') and not s.cancel_at_period_end,
      'trial_end', s.trial_end, 'current_period_start', s.current_period_start, 'current_period_end', s.current_period_end,
      'cancel_at_period_end', s.cancel_at_period_end, 'canceled_at', s.canceled_at,
      'payment_failed', s.status in ('past_due', 'unpaid') or s.latest_invoice_status = 'open' and s.status <> 'trialing');
  end if;
  if e.user_id is not null then
    return jsonb_build_object('source', coalesce(e.store, 'app_store'), 'is_active', public.has_premium(v_uid),
      'status', case when e.is_active then 'active' else 'inactive' end, 'period_type', e.period_type,
      'expires_at', e.expires_at, 'will_renew', e.will_renew);
  end if;
  return null;
end $function$;

revoke execute on function public.get_entitlement() from public, anon;
grant execute on function public.get_entitlement() to authenticated, service_role;
revoke execute on function public.export_my_data() from public, anon;
grant execute on function public.export_my_data() to authenticated, service_role;

-- Check: both md5 values must match the ones above (whitespace-normalised definitions may differ only in formatting).
select proname, md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and proname in ('get_entitlement', 'export_my_data');
