-- STAGING ONLY — run after migrations and after every staging change. Fails loudly if anything in this
-- database points at the production project. Expected result: one row, "isolated".
do $$
declare prod constant text := 'ibsrtuyrflvprmjuuoqb'; bad text;
begin
  select string_agg(name, ', ') into bad from vault.decrypted_secrets where decrypted_secret like '%' || prod || '%';
  if bad is not null then raise exception 'Vault secrets point at PRODUCTION: %', bad; end if;
  select string_agg(jobname, ', ') into bad from cron.job where command like '%' || prod || '%';
  if bad is not null then raise exception 'Cron jobs reference PRODUCTION: %', bad; end if;
  if not exists (select 1 from vault.decrypted_secrets where name = 'project_url') then
    raise exception 'project_url is missing: cron jobs have nowhere to call.';
  end if;
end $$;
select 'isolated' as status, (select count(*) from auth.users) as staging_users;
