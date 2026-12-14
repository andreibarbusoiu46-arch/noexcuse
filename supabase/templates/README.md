# Auth e-mail templates

Paste each file into Supabase Dashboard → Authentication → Emails → Templates (production, after SMTP is set up):

| File | Template | Must contain |
|---|---|---|
| `magic_link.html` | Magic Link | `{{ .Token }}` — the app signs in with a 6-digit code |
| `confirmation.html` | Confirm signup | `{{ .Token }}` |
| `recovery.html` | Reset Password | `{{ .ConfirmationURL }}` (opens `/reset-password`) |
| `email_change.html` | Change Email Address | `{{ .ConfirmationURL }}` |

Then run the read-only check: `SUPABASE_ACCESS_TOKEN=… node scripts/auth/check-auth-config.mjs <project-ref> https://<domain>`.
Black and white, no images or tracking, inline styles only (e-mail clients drop stylesheets).
