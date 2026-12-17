// Unit tests for the auth messages the user sees (src/lib/auth.ts). Run:
//   deno test --no-lock --unstable-sloppy-imports --import-map=tests/app/import_map.json --allow-env tests/app
import assert from "node:assert/strict";
import { authError, resetSendFailed } from "@/lib/auth";
import { t } from "@/i18n";

const a = t.auth.err;
Deno.test("auth: Leaked Password Protection (pwned) gets its own message, not the generic 'weak'", () => {
  assert.equal(authError({ code: "weak_password", message: "Password is known to be weak and easy to guess, please choose a different one.", reasons: ["pwned"] }), a.pwned);
  assert.equal(authError({ code: "weak_password", message: "x", reasons: ["pwned", "length"] }), a.pwned);
  assert.equal(authError({ code: "weak_password", message: "Password should be at least 8 characters.", reasons: ["length"] }), a.weak);
});
Deno.test("auth: an SMTP failure says the e-mail did not go out", () => {
  assert.equal(authError({ status: 500, code: "unexpected_failure", message: "Error sending recovery email" }), a.mailFail);
  assert.equal(authError({ status: 500, message: "Error sending confirmation email" }), a.mailFail);
  assert.equal(authError({ code: "email_provider_disabled", message: "Email logins are disabled" }), a.emailOff);
});
Deno.test("auth: reset link — a failed send is never reported as 'link sent'; unknown accounts stay hidden", () => {
  assert.equal(resetSendFailed(null), false); // Supabase answers 200 for unknown addresses too
  assert.equal(resetSendFailed({ status: 500, code: "unexpected_failure" }), true);
  assert.equal(resetSendFailed({ status: 429, code: "over_email_send_rate_limit" }), true);
  assert.equal(resetSendFailed({ status: 400, code: "email_address_invalid" }), true);
  assert.equal(resetSendFailed({ status: 400, code: "user_not_found" }), false); // never reveal account existence
});
Deno.test("auth: messages exist in both languages", async () => {
  const { dictRo } = await import("@/i18n/dict.ro");
  for (const k of ["pwned", "mailFail", "emailOff", "weak"] as const) {
    assert.ok((a as Record<string, unknown>)[k], `en ${k}`);
    assert.ok((dictRo.auth.err as Record<string, unknown>)[k], `ro ${k}`);
  }
});
