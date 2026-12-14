// Read-only check of a Supabase project's Auth + e-mail (SMTP) settings against what NoExcuse needs.
//
//   SUPABASE_ACCESS_TOKEN=… node scripts/auth/check-auth-config.mjs <project-ref> https://<your-domain>
//   node scripts/auth/check-auth-config.mjs --file auth.json https://<your-domain>     (a saved GET response)
//
// It only GETs /v1/projects/<ref>/config/auth. It changes nothing and never prints passwords or keys
// (the SMTP password is only checked for presence). The token stays in your terminal: never paste it in a chat.
// Exit code: 0 = no blocker, 1 = at least one blocker, 2 = could not read the settings.
import { readFileSync } from 'node:fs';

const has = (s) => typeof s === 'string' && s.trim().length > 0;
const tokenIn = (tpl) => has(tpl) && /\{\{\s*\.Token\s*\}\}/.test(tpl);

/** Pure: the settings (Management API field names) → findings. `appUrl` is the production web address. */
export function checkAuthConfig(c, appUrl) {
  const out = [];
  const add = (id, ok, level, msg) => out.push({ id, ok: !!ok, level, msg });
  const app = (appUrl ?? '').replace(/\/$/, '');
  const allow = String(c.uri_allow_list ?? '').split(',').map((s) => s.trim()).filter(Boolean);

  add('site_url', app && (c.site_url ?? '').replace(/\/$/, '') === app, 'blocker', `Site URL is the production address (${app || 'give it as 2nd argument'})`);
  add('site_url_https', /^https:\/\//.test(c.site_url ?? ''), 'blocker', 'Site URL uses https');
  add('redirect_web', allow.some((u) => u === `${app}/**` || u === `${app}/*` || u.startsWith(`${app}/auth/callback`)), 'blocker', `Redirect URLs allow ${app}/** (sign-in links, password reset)`);
  add('redirect_native', allow.some((u) => u.startsWith('noexcuse://')), 'warning', 'Redirect URLs allow noexcuse:// (native app)');
  add('redirect_no_preview', !allow.some((u) => /vercel\.app|localhost|127\.0\.0\.1/.test(u) && !u.startsWith(app)), 'warning', 'No preview/localhost redirect URLs in production');
  add('email_enabled', c.external_email_enabled !== false, 'blocker', 'E-mail sign-in is enabled');
  add('otp_length', Number(c.mailer_otp_length ?? 6) === 6, 'blocker', 'E-mail code has 6 digits (the app asks for 6)');
  add('otp_expiry', Number(c.mailer_otp_exp ?? 900) === 900, 'warning', `Code/link expiry is 15 min, as the e-mails say (now ${c.mailer_otp_exp ?? 'unknown'} s)`);
  add('smtp_custom', has(c.smtp_host) && has(c.smtp_port) && has(c.smtp_user) && c.smtp_pass !== null && c.smtp_pass !== '', 'blocker', 'Custom SMTP is configured (host, port, user, password)');
  add('smtp_sender', has(c.smtp_admin_email) && !/supabase|example\.com|gmail\.com/i.test(c.smtp_admin_email), 'blocker', 'Sender address is on your own domain');
  add('smtp_name', has(c.smtp_sender_name), 'warning', 'Sender name is set (e.g. "NoExcuse")');
  add('email_rate', Number(c.rate_limit_email_sent ?? 0) >= 30, 'blocker', `E-mail rate limit ≥ 30/hour (now ${c.rate_limit_email_sent ?? 'unknown'})`);
  add('tpl_magic', tokenIn(c.mailer_templates_magic_link_content), 'blocker', 'Magic link / sign-in e-mail shows the code {{ .Token }}');
  add('tpl_confirm', tokenIn(c.mailer_templates_confirmation_content) || /ConfirmationURL/.test(c.mailer_templates_confirmation_content ?? ''), 'blocker', 'Sign-up confirmation e-mail has the code or the link');
  add('tpl_recovery', has(c.mailer_templates_recovery_content) && /ConfirmationURL|Token/.test(c.mailer_templates_recovery_content), 'blocker', 'Password reset e-mail has the link');
  add('leaked_pw', c.password_hibp_enabled === true, 'blocker', 'Leaked password protection is ON (security advisor)');
  add('pw_length', Number(c.password_min_length ?? 6) >= 8, 'warning', `Minimum password length ≥ 8 (now ${c.password_min_length ?? 'unknown'})`);
  add('secure_email_change', c.mailer_secure_email_change_enabled !== false, 'warning', 'E-mail change is confirmed on both addresses');
  add('captcha', c.security_captcha_enabled === true, 'info', 'CAPTCHA on sign-up/sign-in (optional, recommended against bots)');
  return out;
}

export function summary(findings) {
  const blockers = findings.filter((f) => !f.ok && f.level === 'blocker');
  return { blockers: blockers.length, warnings: findings.filter((f) => !f.ok && f.level === 'warning').length, ready: blockers.length === 0 };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  let cfg;
  try {
    if (args[0] === '--file') cfg = JSON.parse(readFileSync(args[1], 'utf8'));
    else {
      const ref = args[0];
      const token = process.env.SUPABASE_ACCESS_TOKEN;
      if (!/^[a-z0-9]{20}$/.test(ref ?? '') || !token) throw new Error('usage: SUPABASE_ACCESS_TOKEN=… node scripts/auth/check-auth-config.mjs <project-ref> https://<domain>');
      const r = await fetch(`https://api.supabase.com/v1/projects/${ref}/config/auth`, { headers: { authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error(`Management API answered HTTP ${r.status}`);
      cfg = await r.json();
    }
  } catch (e) { console.error(`check-auth-config: ${e.message}`); process.exit(2); }
  const appUrl = args[0] === '--file' ? args[2] : args[1];
  const f = checkAuthConfig(cfg, appUrl);
  for (const x of f) console.log(`${x.ok ? 'OK  ' : x.level === 'blocker' ? 'FAIL' : x.level === 'warning' ? 'WARN' : 'INFO'}  ${x.msg}`);
  const s = summary(f);
  console.log(s.ready ? `\nAUTH READY (${s.warnings} warnings)` : `\nAUTH NOT READY: ${s.blockers} blockers, ${s.warnings} warnings`);
  process.exit(s.ready ? 0 : 1);
}
