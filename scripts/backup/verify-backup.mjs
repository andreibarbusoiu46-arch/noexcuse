// node scripts/backup/verify-backup.mjs <dir>   — checks a production dump WITHOUT touching production.
// <dir> holds roles.sql, schema.sql, data.sql (from `supabase db dump`) and counts.json (from row_counts.sql,
// taken right after the dump). Checks: files present and non-empty; every public table of the app is in the
// schema; for each table, the rows in data.sql equal the live count at dump time (COPY or INSERT dumps); sessions,
// tokens and logs may differ by a few rows (they change on their own), user data must match exactly.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';

const dir = process.argv[2];
if (!dir) { console.error('usage: node scripts/backup/verify-backup.mjs <dump folder>'); process.exit(2); }
const fail = []; const out = [];
for (const f of ['roles.sql', 'schema.sql', 'data.sql']) {
  const p = `${dir}/${f}`;
  if (!existsSync(p) || statSync(p).size === 0) fail.push(`${f} missing or empty`);
  else out.push(`${f}: ${statSync(p).size} bytes, sha256 ${createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16)}…`);
}
if (fail.length) { console.error(fail.join('\n')); process.exit(1); }

const schema = readFileSync(`${dir}/schema.sql`, 'utf8');
const data = readFileSync(`${dir}/data.sql`, 'utf8');
const APP_TABLES = ['profiles', 'habits', 'targets', 'proofs', 'proof_items', 'score_events', 'capture_sessions', 'challenges',
  'appeals', 'coach_messages', 'entitlements', 'stripe_subscriptions', 'billing_customers', 'ai_usage', 'audit_log'];
for (const t of APP_TABLES) if (!new RegExp(`CREATE TABLE (IF NOT EXISTS )?"?public"?\\."?${t}"?`, 'i').test(schema)) fail.push(`schema: public.${t} missing`);

// Operational tables that change by themselves between the dump and the live count.
const VOLATILE = new Set(['auth.sessions', 'auth.refresh_tokens', 'auth.mfa_amr_claims', 'auth.one_time_tokens', 'auth.flow_state',
  'auth.audit_log_entries', 'public.notification_log', 'public.audit_log', 'public.ai_usage']);
const VOLATILE_SLACK = 50;

// Rows per table in the data dump.
const rows = {};
const copyRe = /^COPY "?(\w+)"?\."?(\w+)"? \([^)]*\) FROM stdin;\n([\s\S]*?)^\\\.$/gm;
for (const m of data.matchAll(copyRe)) rows[`${m[1]}.${m[2]}`] = (rows[`${m[1]}.${m[2]}`] ?? 0) + (m[3] ? m[3].split('\n').filter(Boolean).length : 0);
const insRe = /^INSERT INTO "?(\w+)"?\."?(\w+)"? .*?VALUES\s*([\s\S]*?);$/gm;
for (const m of data.matchAll(insRe)) {
  const n = (m[3].match(/\)\s*,\s*\(/g) ?? []).length + 1;
  rows[`${m[1]}.${m[2]}`] = (rows[`${m[1]}.${m[2]}`] ?? 0) + n;
}

// Without the live row counts nothing proves the dump holds all the data (a dump cut short still parses), so a
// missing, unreadable or empty counts.json makes the backup NOT VALID instead of passing with a note.
let counts = null;
if (existsSync(`${dir}/counts.json`)) {
  try {
    counts = JSON.parse(readFileSync(`${dir}/counts.json`, 'utf8'));
    if (Array.isArray(counts)) counts = counts[0]?.counts ?? counts[0];
    if (counts?.counts) counts = counts.counts;
    if (!counts || typeof counts !== 'object' || !Object.keys(counts).length) counts = null;
  } catch { counts = null; }
  if (!counts) fail.push('counts.json is unreadable or empty: run row_counts.sql right after the dump and save its result');
} else fail.push('counts.json not found: row counts cannot be compared (run row_counts.sql right after the dump)');
if (counts) {
  let compared = 0;
  for (const [t, n] of Object.entries(counts)) {
    if (Number(n) === 0 && !rows[t]) continue;
    compared++;
    const diff = Number(n) - (rows[t] ?? 0);
    if (diff === 0) continue;
    // Sessions, tokens and logs change on their own every minute (logins, cron), so the count taken a moment after
    // the dump can differ a little. User data (profiles, habits, targets, proofs, scores, payments…) must match exactly.
    if (VOLATILE.has(t) && Math.abs(diff) <= VOLATILE_SLACK && (rows[t] ?? 0) > 0 === Number(n) > 0) {
      out.push(`note: ${t} changed by ${diff > 0 ? '+' : ''}${diff} rows since the dump (operational table, accepted)`);
    } else fail.push(`rows: ${t} live ${n}, in dump ${rows[t] ?? 0}`);
  }
  out.push(`row counts compared for ${compared} non-empty tables`);
}

console.log(out.join('\n'));
if (fail.length) { console.error('BACKUP NOT VALID:\n' + fail.join('\n')); process.exit(1); }
console.log('BACKUP VALID');
