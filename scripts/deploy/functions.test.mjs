// node scripts/deploy/functions.test.mjs — every Edge Function is in the deployment manifest, and every
// function deployed without JWT verification authenticates the caller in its own code.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync('scripts/deploy/functions.json', 'utf8')).functions;
const dirs = readdirSync('supabase/functions', { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith('_') && d.name !== 'tests').map((d) => d.name).sort();

assert.deepEqual(Object.keys(manifest).sort(), dirs, 'manifest and supabase/functions differ');
const CHECKS = {
  user: /requireUser\(/,
  'user-in-code': /requireUser\(/,
  internal: /isInternal\(|cronSecret\([\s\S]*safeEqual\(/,
  'stripe-signature': /verifyStripeSignature\(/,
  'revenuecat-header': /safeEqual\(/,
};
let n = 0;
for (const [name, f] of Object.entries(manifest)) {
  const src = readFileSync(`supabase/functions/${name}/index.ts`, 'utf8');
  assert.ok(CHECKS[f.auth], `${name}: unknown auth kind ${f.auth}`);
  assert.ok(CHECKS[f.auth].test(src), `${name}: declared auth "${f.auth}" not found in its code`);
  if (f.auth === 'user') assert.equal(f.verify_jwt, true, `${name}: user functions keep verify_jwt = true`);
  if (f.auth !== 'user') assert.equal(f.verify_jwt, false, `${name}: ${f.auth} callers have no user JWT; verify_jwt must be false`);
  n++;
}
console.log(`functions manifest: ${n} functions checked`);
