// Daily allowance for AI challenge generation.
//
// Product rule (7 Dec 2026): only a SUCCESSFUL generation (a valid plan returned to the user) uses the daily
// quota. A provider outage, timeout or an invalid plan never costs the user a generation.
// Each attempt is still a paid AI call, so attempts are capped separately and more generously, to stop a
// client from retrying in a loop. Both counts come from audit_log over the last 24 hours.

export const DAILY_LIMIT = 10;
export const DAILY_ATTEMPT_LIMIT = 30;

/** audit_log actions. "challenge_generated" keeps its meaning (a plan was delivered). */
export const ACTION_SUCCESS = "challenge_generated";
export const ACTION_ATTEMPT = "challenge_generate_attempt";

export type QuotaDecision =
  | { ok: true }
  | { ok: false; code: "challenge_daily_limit" | "challenge_attempt_limit"; message: string };

export function quotaDecision(successes: number, attempts: number): QuotaDecision {
  if (successes >= DAILY_LIMIT) {
    return { ok: false, code: "challenge_daily_limit", message: `You can generate ${DAILY_LIMIT} challenges a day. Try again tomorrow.` };
  }
  if (attempts >= DAILY_ATTEMPT_LIMIT) {
    return { ok: false, code: "challenge_attempt_limit", message: "Too many attempts today. Try again later." };
  }
  return { ok: true };
}
