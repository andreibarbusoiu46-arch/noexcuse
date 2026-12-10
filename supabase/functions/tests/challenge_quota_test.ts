import nodeAssert from "node:assert/strict";
const assertEquals = (a: unknown, b: unknown) => nodeAssert.deepEqual(a, b);
import { DAILY_ATTEMPT_LIMIT, DAILY_LIMIT, quotaDecision } from "../_shared/challengeQuota.ts";

Deno.test("challenge quota: failed attempts never use the daily allowance", () => {
  // 25 failed attempts (provider outages), 0 delivered plans: the user can still generate.
  assertEquals(quotaDecision(0, 25), { ok: true });
  assertEquals(quotaDecision(DAILY_LIMIT - 1, DAILY_ATTEMPT_LIMIT - 1), { ok: true });
});

Deno.test("challenge quota: the daily allowance counts delivered plans only", () => {
  const d = quotaDecision(DAILY_LIMIT, DAILY_LIMIT);
  assertEquals(d.ok, false);
  if (!d.ok) assertEquals(d.code, "challenge_daily_limit");
});

Deno.test("challenge quota: a retry loop is capped by the separate attempt limit", () => {
  const d = quotaDecision(0, DAILY_ATTEMPT_LIMIT);
  assertEquals(d.ok, false);
  if (!d.ok) assertEquals(d.code, "challenge_attempt_limit");
  assertEquals(DAILY_ATTEMPT_LIMIT > DAILY_LIMIT, true);
});
