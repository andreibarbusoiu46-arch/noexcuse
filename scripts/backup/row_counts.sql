-- Run in the Supabase SQL editor of the PRODUCTION project right after taking the dump (read-only).
-- Save the result next to the dump as counts.json; verify-backup.mjs compares the dump against it.
select jsonb_object_agg(t.table_schema || '.' || t.table_name, (xpath('/row/c/text()',
         query_to_xml(format('select count(*) as c from %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text::bigint)
  as counts
from information_schema.tables t
where t.table_type = 'BASE TABLE' and t.table_schema in ('public', 'auth', 'storage')
  and t.table_name not like 'pg\_%' and t.table_name not in ('schema_migrations', 'migrations');
