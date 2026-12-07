-- STAGING ONLY — run in the NEW staging project BEFORE any migration.
-- Migration 20261103100000_cron_tick.sql stores the PRODUCTION URL as Vault secret "project_url" when that
-- secret does not exist yet; the cron job then calls whatever URL is stored there. Creating it first, with
-- the staging URL, keeps staging's cron jobs pointed at staging. Replace STAGING_REF (20 characters).
do $$
declare ref text := 'STAGING_REF';
begin
  if ref = 'STAGING_REF' or ref !~ '^[a-z]{20}$' then raise exception 'Set STAGING_REF to the staging project ref first.'; end if;
  if ref = 'ibsrtuyrflvprmjuuoqb' then raise exception 'That is the PRODUCTION project.'; end if;
  if exists (select 1 from vault.secrets where name = 'project_url') then
    raise exception 'project_url already exists here — check which project this is before continuing.';
  end if;
  perform vault.create_secret('https://' || ref || '.supabase.co', 'project_url', 'Base URL for scheduled function calls (staging)');
end $$;
select name, decrypted_secret as project_url from vault.decrypted_secrets where name = 'project_url';
