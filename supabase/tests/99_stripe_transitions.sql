-- Stripe subscription state transitions beyond the main path (95_stripe.sql): every status Stripe can send,
-- recovery after a failed payment, an expired period, two subscriptions on one account, and no second trial.
\set QUIET on
\pset tuples_only on

create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', coalesce(p::text, ''), false); execute 'set role authenticated'; end $$;
create or replace function pg_temp.as_service() returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', '', false); execute 'set role service_role'; end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', '', false); execute 'reset role'; end $$;
create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(cond, false) then raise exception 'FAIL: %', msg; end if; raise notice 'ok - %', msg; end $$;
create or replace function pg_temp.sub(p_id text, p_status text, p_created bigint, p_end interval default interval '30 days',
  p_trial boolean default false, p_invoice text default null) returns jsonb language sql as $$
  select jsonb_build_object('id', p_id, 'customer', 'cus_t1', 'status', p_status, 'price_id', 'price_x',
    'trial_start', case when p_trial then extract(epoch from now())::bigint end,
    'trial_end', case when p_trial then extract(epoch from now() + interval '3 days')::bigint end,
    'current_period_start', extract(epoch from now() - interval '1 day')::bigint,
    'current_period_end', extract(epoch from now() + p_end)::bigint,
    'cancel_at_period_end', false, 'latest_invoice_status', p_invoice, 'event_created', p_created)
$$;

select pg_temp.as_admin();
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at) values
  ('a9900000-0000-0000-0000-000000000001', 'trans1@test', '{"display_name":"Trans One"}', now());
insert into public.billing_customers (user_id, stripe_customer_id) values ('a9900000-0000-0000-0000-000000000001', 'cus_t1');

-- Statuses that never grant Premium.
do $$ declare st text; begin
  foreach st in array array['incomplete', 'incomplete_expired', 'unpaid', 'paused', 'past_due', 'canceled'] loop
    perform set_config('role', 'service_role', true);
    perform public.stripe_upsert_subscription(pg_temp.sub('sub_t1', st, (extract(epoch from clock_timestamp()) * 1000)::bigint));
    perform pg_temp.ok(not public.has_premium('a9900000-0000-0000-0000-000000000001'), st || ' → no premium');
  end loop;
end $$;

-- Recovery: a failed payment that is later paid restores Premium (newer snapshot wins).
select pg_temp.as_service();
select public.stripe_upsert_subscription(pg_temp.sub('sub_t2', 'past_due', 10000000000000, p_invoice => 'open'));
select pg_temp.as_admin();
select pg_temp.ok(not public.has_premium('a9900000-0000-0000-0000-000000000001'), 'past_due → no premium');
select pg_temp.as_service();
select public.stripe_upsert_subscription(pg_temp.sub('sub_t2', 'active', 10000000000001, p_invoice => 'paid'));
select pg_temp.as_admin();
select pg_temp.ok(public.has_premium('a9900000-0000-0000-0000-000000000001'), 'paid after past_due → premium again');
select pg_temp.as_user('a9900000-0000-0000-0000-000000000001');
select pg_temp.ok(not (public.get_entitlement() ->> 'payment_failed')::boolean, 'paid invoice clears the payment warning');
select pg_temp.ok((public.get_entitlement() ->> 'status') = 'active', 'entitlement shows the active subscription, not the canceled one');

-- A late, older "past_due" event after the recovery is ignored.
select pg_temp.as_service();
select public.stripe_upsert_subscription(pg_temp.sub('sub_t2', 'past_due', 10000000000000, p_invoice => 'open'));
select pg_temp.as_admin();
select pg_temp.ok(public.has_premium('a9900000-0000-0000-0000-000000000001'), 'stale past_due after recovery is ignored');

-- An "active" row whose period ended more than an hour ago (missed renewal events) does not grant Premium forever.
select pg_temp.as_service();
select public.stripe_upsert_subscription(pg_temp.sub('sub_t2', 'active', 10000000000002, p_end => interval '-2 hours'));
select pg_temp.as_admin();
select pg_temp.ok(not public.has_premium('a9900000-0000-0000-0000-000000000001'), 'active but period ended 2 h ago → no premium');
select pg_temp.as_service();
select public.stripe_upsert_subscription(pg_temp.sub('sub_t2', 'active', 10000000000003, p_end => interval '-30 minutes'));
select pg_temp.as_admin();
select pg_temp.ok(public.has_premium('a9900000-0000-0000-0000-000000000001'), 'renewal running late by 30 min → still premium (1 h tolerance)');

-- Trial is recorded once: a later subscription without trial keeps trial_used.
select pg_temp.as_service();
select public.stripe_upsert_subscription(pg_temp.sub('sub_t3', 'trialing', 10000000000004, p_trial => true));
select public.stripe_upsert_subscription(pg_temp.sub('sub_t3', 'canceled', 10000000000005));
select pg_temp.as_admin();
select pg_temp.ok((select trial_used from public.billing_customers where user_id = 'a9900000-0000-0000-0000-000000000001'), 'trial stays used after cancellation');

-- Clients still cannot change any of it.
select pg_temp.as_user('a9900000-0000-0000-0000-000000000001');
do $$ begin
  begin perform public.stripe_upsert_subscription(pg_temp.sub('sub_t9', 'active', 99999999999999)); raise exception 'FAIL: client could upsert';
  exception when insufficient_privilege then raise notice 'ok - a signed-in user cannot write a subscription'; end;
end $$;
select pg_temp.as_admin();
