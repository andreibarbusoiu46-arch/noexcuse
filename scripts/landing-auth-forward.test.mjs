// node scripts/landing-auth-forward.test.mjs — the landing page forwards auth links to /auth/callback.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync('web/landing.html', 'utf8');
const src = /<script id="auth-forward">([\s\S]*?)<\/script>/.exec(html)?.[1];
assert.ok(src, 'auth-forward script missing from web/landing.html');
assert.ok(html.indexOf('id="auth-forward"') < html.indexOf('l/landing.js'), 'must run before the landing scripts');

function run(search, hash) {
  let to = null;
  const location = { search, hash, replace: (u) => { to = u; } };
  new Function('window', src)({ location });
  return to;
}
// Implicit-flow links (#access_token…), PKCE (?code=…), token_hash links and errors are forwarded intact.
assert.equal(run('', '#access_token=a&refresh_token=b&type=signup'), '/auth/callback#access_token=a&refresh_token=b&type=signup');
assert.equal(run('', '#access_token=a&type=recovery'), '/auth/callback#access_token=a&type=recovery');
assert.equal(run('?code=123', ''), '/auth/callback?code=123');
assert.equal(run('?token_hash=x&type=email', ''), '/auth/callback?token_hash=x&type=email');
assert.equal(run('', '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid'), '/auth/callback#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid');
// Ordinary visits and in-page anchors are left alone.
assert.equal(run('', ''), null);
assert.equal(run('', '#pricing'), null);
assert.equal(run('?utm_source=x', '#how'), null);
console.log('landing auth-forward: 8 checks passed');
