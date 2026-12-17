// cron-tick retries never overlap a live verification or another tick (rules.ts).
import nodeAssert from "node:assert/strict";
import { RETRIES_PER_TICK, RETRY_IDLE_MS, staleFilter } from "../_shared/rules.ts";

Deno.test("retries: the idle window is longer than the longest live verification (3 × 45 s + back-off)", () => {
  const longestLive = 3 * 45_000 + 1_000 + 3_000;
  nodeAssert.ok(RETRY_IDLE_MS > longestLive + 30_000, `${RETRY_IDLE_MS} ms is too short`);
  nodeAssert.ok(RETRY_IDLE_MS < 15 * 60_000, "retries must still happen well inside the 24 h excuse limit");
});

Deno.test("retries: few per tick, so one tick fits the Edge Function time limit", () => {
  nodeAssert.ok(RETRIES_PER_TICK >= 1 && RETRIES_PER_TICK <= 3);
});

Deno.test("retries: the stale filter uses the last attempt, or creation time before any attempt", () => {
  nodeAssert.equal(staleFilter("2026-12-07T10:00:00.000Z"),
    'judged_at.lt."2026-12-07T10:00:00.000Z",and(judged_at.is.null,created_at.lt."2026-12-07T10:00:00.000Z")');
  // Anything that isn't a plain ISO timestamp is refused rather than spliced into the filter.
  nodeAssert.throws(() => staleFilter("2026-12-07,id.eq.1"));
});

import { backoffMs, MAX_VERIFY_ATTEMPTS, RETRY_MAX_IDLE_MS, retryDue, retryIdleMs } from "../_shared/rules.ts";

Deno.test("retries back off: 4, 8, 16, 32, 60, 60, 60 min — about 4 h, far inside the 24 h excuse limit", () => {
  const waits = Array.from({ length: MAX_VERIFY_ATTEMPTS - 1 }, (_, i) => retryIdleMs(i + 1) / 60_000);
  nodeAssert.deepEqual(waits, [4, 8, 16, 32, 60, 60, 60]);
  const total = waits.reduce((a, b) => a + b, 0);
  nodeAssert.ok(total >= 3 * 60 && total < 24 * 60, `${total} min`);
  nodeAssert.equal(retryIdleMs(50), RETRY_MAX_IDLE_MS); // never unbounded
  nodeAssert.equal(retryIdleMs(0), RETRY_IDLE_MS); // a proof with no recorded attempt waits the base time
  // The shortest wait is still longer than a live verification can run, so a retry never overlaps it.
  nodeAssert.ok(retryIdleMs(1) > 3 * 45_000 + 8_000 + 30_000);
});

Deno.test("retries back off: a proof is due only after its own wait", () => {
  const last = "2026-12-10T10:00:00.000Z";
  const at = (min: number) => new Date(Date.parse(last) + min * 60_000);
  nodeAssert.equal(retryDue(1, last, at(3.9)), false);
  nodeAssert.equal(retryDue(1, last, at(4)), true);
  nodeAssert.equal(retryDue(3, last, at(15)), false); // after the 3rd attempt: 16 min
  nodeAssert.equal(retryDue(3, last, at(16)), true);
  nodeAssert.equal(retryDue(7, last, at(59)), false);
  nodeAssert.equal(retryDue(7, last, at(60)), true);
});

Deno.test("back-off inside one attempt: exponential, capped at 8 s, with 50–100 % jitter", () => {
  nodeAssert.deepEqual([1, 2, 3, 4].map((a) => backoffMs(a, () => 1)), [1000, 3000, 8000, 8000]);
  nodeAssert.deepEqual([1, 2, 3].map((a) => backoffMs(a, () => 0)), [500, 1500, 4000]);
  for (let i = 0; i < 200; i++) {
    const d = backoffMs(2);
    nodeAssert.ok(d >= 1500 && d <= 3000, String(d));
  }
});

import { APPEAL_IN_FLIGHT_MS, appealClaimable, appealDue, APPEALS_PER_TICK } from "../_shared/rules.ts";

Deno.test("appeals: first try one minute after filing, then the proof back-off (no retry every tick)", () => {
  const created = "2026-12-14T10:00:00.000Z";
  const at = (min: number) => new Date(Date.parse(created) + min * 60_000);
  nodeAssert.equal(appealDue(0, null, created, at(0.5)), false);
  nodeAssert.equal(appealDue(0, null, created, at(1)), true);
  // attempt 1 failed at minute 1 → next no earlier than minute 1 + 4
  const failedAt = at(1).toISOString();
  nodeAssert.equal(appealDue(1, failedAt, created, at(4.9)), false);
  nodeAssert.equal(appealDue(1, failedAt, created, at(5)), true);
  nodeAssert.equal(appealDue(2, failedAt, created, at(8.9)), false);
  nodeAssert.equal(appealDue(2, failedAt, created, at(9)), true);
  // no `at` (rows written before this change): falls back to created_at, never throws
  nodeAssert.equal(appealDue(1, undefined, created, at(5)), true);
  nodeAssert.equal(APPEALS_PER_TICK, 5);
});

Deno.test("appeals: a review in flight is not claimed again; a dead or finished one is", () => {
  const now = Date.parse("2026-12-14T10:10:00.000Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  nodeAssert.equal(appealClaimable(null, undefined, now), true);                       // never tried
  nodeAssert.equal(appealClaimable(ago(30_000), true, now), false);                    // live review running
  nodeAssert.equal(appealClaimable(ago(APPEAL_IN_FLIGHT_MS), true, now), true);        // that run died
  nodeAssert.equal(appealClaimable(ago(1_000), undefined, now), true);                 // last mark = a failed try
  nodeAssert.equal(appealClaimable("garbage", true, now), true);
  // the in-flight window covers the longest live review: 3 model calls × 60 s + back-off ≤ 8 s each
  nodeAssert.ok(APPEAL_IN_FLIGHT_MS >= 3 * 60_000 + 2 * 8_000);
});
