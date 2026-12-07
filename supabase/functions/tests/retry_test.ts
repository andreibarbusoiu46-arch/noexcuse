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
