// node scripts/backup/verify-backup.test.mjs — regression tests for the backup verifier (no network, temp folders only).
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const APP = ['profiles', 'habits', 'targets', 'proofs', 'proof_items', 'score_events', 'capture_sessions', 'challenges',
  'appeals', 'coach_messages', 'entitlements', 'stripe_subscriptions', 'billing_customers', 'ai_usage', 'audit_log'];
const schema = APP.map((t) => `CREATE TABLE IF NOT EXISTS "public"."${t}" (id uuid);`).join('\n');
const copy = (t, n) => `COPY "${t.split('.')[0]}"."${t.split('.')[1]}" ("id") FROM stdin;\n${Array.from({ length: n }, (_, i) => `row${i}`).join('\n')}${n ? '\n' : ''}\\.\n`;

function run(dumpRows, live, countsText) {
  const dir = mkdtempSync(join(tmpdir(), 'nx-backup-'));
  writeFileSync(join(dir, 'roles.sql'), '-- roles\n');
  writeFileSync(join(dir, 'schema.sql'), schema);
  writeFileSync(join(dir, 'data.sql'), Object.entries(dumpRows).map(([t, n]) => copy(t, n)).join('\n'));
  if (countsText !== null) writeFileSync(join(dir, 'counts.json'), countsText ?? JSON.stringify([{ counts: live }]));
  const r = spawnSync(process.execPath, ['scripts/backup/verify-backup.mjs', dir], { encoding: 'utf8' });
  rmSync(dir, { recursive: true, force: true });
  return { valid: r.status === 0 && /BACKUP VALID/.test(r.stdout), out: r.stdout + r.stderr };
}

let failed = 0;
const check = (name, cond, out) => { if (cond) console.log(`ok   ${name}`); else { failed++; console.log(`FAIL ${name}\n${out}`); } };
const base = { 'public.profiles': 5, 'public.proofs': 9, 'auth.refresh_tokens': 27, 'public.notification_log': 368 };

let r = run(base, base);
check('identical counts → VALID', r.valid, r.out);
r = run(base, { ...base, 'auth.refresh_tokens': 29, 'public.notification_log': 370 });
check('sessions/logs changed a little after the dump → VALID with a note', r.valid && /operational table, accepted/.test(r.out), r.out);
r = run(base, { ...base, 'public.proofs': 10 });
check('user data (proofs) differs by one row → NOT VALID', !r.valid && /public\.proofs live 10, in dump 9/.test(r.out), r.out);
r = run(base, { ...base, 'public.profiles': 4 });
check('a missing profile row → NOT VALID', !r.valid, r.out);
r = run(base, { ...base, 'public.notification_log': 500 });
check('an operational table far off (+132) → NOT VALID', !r.valid, r.out);
r = run({ ...base, 'auth.refresh_tokens': 0 }, base);
check('operational table empty in the dump but not live → NOT VALID', !r.valid, r.out);
r = run(base, base, null);
check('counts.json missing → NOT VALID (a cut-short dump would otherwise pass)', !r.valid && /counts\.json not found/.test(r.out), r.out);
r = run(base, base, '{not json');
check('counts.json unreadable → NOT VALID', !r.valid && /unreadable or empty/.test(r.out), r.out);
r = run(base, base, '[]');
check('counts.json empty → NOT VALID', !r.valid && /unreadable or empty/.test(r.out), r.out);
process.exit(failed ? 1 : 0);
