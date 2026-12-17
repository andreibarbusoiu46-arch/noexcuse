import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkAuthConfig, summary } from './check-auth-config.mjs';

const APP = 'https://noexcuse.app';
const good = {
  site_url: APP, uri_allow_list: `${APP}/**,noexcuse://`, external_email_enabled: true, mailer_otp_length: 6, mailer_otp_exp: 900,
  smtp_host: 'smtp.resend.com', smtp_port: '465', smtp_user: 'resend', smtp_pass: '********', smtp_admin_email: 'no-reply@mail.noexcuse.app',
  smtp_sender_name: 'NoExcuse', rate_limit_email_sent: 60, password_hibp_enabled: true, password_min_length: 8,
  mailer_templates_magic_link_content: '<p>Your code: {{ .Token }}</p>', mailer_templates_confirmation_content: '<p>{{ .Token }}</p>',
  mailer_templates_recovery_content: '<a href="{{ .ConfirmationURL }}">Reset</a>', mailer_secure_email_change_enabled: true, security_captcha_enabled: false,
};
let n = 0; const check = (name, cond) => { assert.ok(cond, name); n++; };

check('a complete production config is ready', summary(checkAuthConfig(good, APP)).ready);
check('…with no warnings', summary(checkAuthConfig(good, APP)).warnings === 0);
// Today's production state (Supabase defaults): no SMTP, 2 e-mails/hour, leaked-password check off.
const today = { ...good, smtp_host: null, smtp_port: null, smtp_user: null, smtp_pass: null, smtp_admin_email: null, smtp_sender_name: null,
  rate_limit_email_sent: 2, password_hibp_enabled: false, mailer_templates_magic_link_content: '<a href="{{ .ConfirmationURL }}">Log in</a>' };
const f = checkAuthConfig(today, APP);
const failed = f.filter((x) => !x.ok && x.level === 'blocker').map((x) => x.id).sort();
assert.deepEqual(failed, ['email_rate', 'leaked_pw', 'smtp_custom', 'smtp_sender', 'tpl_magic']); n++;
check('a template without the code is caught (app asks for a 6-digit code)', failed.includes('tpl_magic'));
check('wrong site url is a blocker', checkAuthConfig({ ...good, site_url: 'http://localhost:3000' }, APP).some((x) => x.id === 'site_url' && !x.ok));
check('missing web redirect is a blocker', checkAuthConfig({ ...good, uri_allow_list: 'noexcuse://' }, APP).some((x) => x.id === 'redirect_web' && !x.ok));
check('preview redirect in production is a warning', checkAuthConfig({ ...good, uri_allow_list: `${APP}/**,https://x-git-main.vercel.app/**` }, APP).some((x) => x.id === 'redirect_no_preview' && !x.ok));
check('sender on a free mailbox is a blocker', checkAuthConfig({ ...good, smtp_admin_email: 'me@gmail.com' }, APP).some((x) => x.id === 'smtp_sender' && !x.ok));
check('e-mail text says 15 min: expiry must match', checkAuthConfig({ ...good, mailer_otp_exp: 3600 }, APP).some((x) => x.id === 'otp_expiry' && !x.ok));
check('otp length must match the app', checkAuthConfig({ ...good, mailer_otp_length: 8 }, APP).some((x) => x.id === 'otp_length' && !x.ok));
// Never echoes the SMTP password.
check('no secret in any message', !JSON.stringify(checkAuthConfig({ ...good, smtp_pass: 'SuperSecret123' }, APP)).includes('SuperSecret123'));
// The templates shipped in supabase/templates pass the template checks.
const tpl = (f) => readFileSync(new URL(`../../supabase/templates/${f}`, import.meta.url), 'utf8');
const shipped = checkAuthConfig({ ...good, mailer_templates_magic_link_content: tpl('magic_link.html'),
  mailer_templates_confirmation_content: tpl('confirmation.html'), mailer_templates_recovery_content: tpl('recovery.html') }, APP);
check('shipped templates satisfy every template check', shipped.filter((x) => x.id.startsWith('tpl')).every((x) => x.ok));
check('shipped templates load nothing remote (no images, no tracking)', ['magic_link.html', 'confirmation.html', 'recovery.html', 'email_change.html'].every((f) => !/<img|src=|<link|<script/i.test(tpl(f))));
console.log(`check-auth-config: ${n} checks passed`);
