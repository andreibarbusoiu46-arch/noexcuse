// Product rules shared by every server function. Pure — unit tested in rules_test.ts.

export const WINDOW_MINUTES = 15;
/** A proof must be submitted within this many seconds of the camera session being issued. */
export const CAPTURE_MAX_AGE_SECONDS = 180;
/** Below this AI confidence a verified/rejected call becomes "insufficient" (retake, no score). */
export const MIN_CONFIDENCE = 0.6;
/**
 * Verification attempts per proof (the live one + cron retries). Each attempt makes at most 3 model requests;
 * requests that fail with 429/5xx are not billed by the provider. After the last attempt (or 24 h) the
 * target is excused: no points either way.
 */
export const MAX_VERIFY_ATTEMPTS = 8;
/**
 * Retries (cron-tick): a proof in processing/error is retried only when its last attempt (judged_at, or
 * created_at before any attempt) is older than this — longer than a live verification can run
 * (3 attempts × 45 s + back-off ≈ 140 s, inside the Edge Function limit of 150 s).
 */
export const RETRY_IDLE_MS = 4 * 60_000;
/** Longest wait between two cron retries of the same proof. */
export const RETRY_MAX_IDLE_MS = 60 * 60_000;
/**
 * Wait after attempt number `attempts` before the next retry: 4, 8, 16, 32, 60, 60, 60 min (≈ 4 h in all),
 * so a provider outage of a few hours still ends in a real verdict instead of an excuse.
 */
export function retryIdleMs(attempts: number): number {
  const n = Math.max(1, Math.floor(attempts));
  return Math.min(RETRY_IDLE_MS * 2 ** (n - 1), RETRY_MAX_IDLE_MS);
}
/**
 * Appeals: the review runs live when the appeal is filed and is retried by cron. A review in flight is claimed by
 * writing ai_raw.at; another run may claim it only once that mark is older than the longest live review
 * (3 model requests of up to 60 s, plus back-off), so the same appeal is never sent to the AI twice at once.
 */
export const APPEAL_IN_FLIGHT_MS = 4 * 60_000;
export const APPEALS_PER_TICK = 5;
/** May a review start now? Free when never claimed, or when the last claim/try (`lastAtIso`) is older than the in-flight window. */
export function appealClaimable(lastAtIso: string | null | undefined, claimed: boolean | undefined, nowMs: number): boolean {
  if (!lastAtIso || !claimed) return true; // never claimed, or the last mark is a finished (failed) try
  const at = Date.parse(lastAtIso);
  return Number.isNaN(at) || nowMs - at >= APPEAL_IN_FLIGHT_MS;
}
/** Is a pending appeal due for a (re)try? First try one minute after filing, then the proof back-off schedule. */
export function appealDue(attempts: number, lastAtIso: string | null | undefined, createdIso: string, now: Date): boolean {
  if (!attempts || attempts < 1) return now.getTime() - new Date(createdIso).getTime() >= 60_000;
  return now.getTime() - new Date(lastAtIso ?? createdIso).getTime() >= retryIdleMs(attempts);
}

/** Is a proof whose last attempt (judged_at, else created_at) was at `lastIso` due for its next retry? */
export function retryDue(attempts: number, lastIso: string, now: Date): boolean {
  return now.getTime() - new Date(lastIso).getTime() >= retryIdleMs(attempts);
}
/** Back-off between model requests inside one attempt: exponential, capped, with jitter (50–100 %). */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(1000 * 3 ** Math.max(0, attempt - 1), 8000);
  return Math.round(base * (0.5 + 0.5 * random()));
}
/** Each retry can take minutes; a tick handles a few and the next tick continues. */
export const RETRIES_PER_TICK = 3;
/**
 * PostgREST `or` filter: last attempt before `iso` (judged_at), or no attempt yet and created before `iso`.
 * The timestamp is double-quoted: it contains "." and ":", which PostgREST reserves inside logic trees.
 */
export const staleFilter = (iso: string) => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(iso)) throw new Error(`staleFilter: not an ISO UTC timestamp: ${iso}`);
  return `judged_at.lt."${iso}",and(judged_at.is.null,created_at.lt."${iso}")`;
};
export const STREAK_MILESTONES = [7, 14, 21, 30, 50, 75, 100, 150, 200, 365];

export type WindowState = "early" | "open" | "closed";

export function windowBounds(dueAt: Date) {
  const ms = WINDOW_MINUTES * 60_000;
  return { opensAt: new Date(dueAt.getTime() - ms), closesAt: new Date(dueAt.getTime() + ms) };
}

/** Inclusive on both edges, matching the SQL check in apply_verdict. */
export function classifyWindow(dueAt: Date, at: Date): WindowState {
  const { opensAt, closesAt } = windowBounds(dueAt);
  if (at.getTime() < opensAt.getTime()) return "early";
  if (at.getTime() > closesAt.getTime()) return "closed";
  return "open";
}

export type CaptureCheck =
  | { ok: true }
  | { ok: false; code: "capture_used" | "capture_expired" | "capture_not_found" };

export function checkCaptureSession(
  session: { issued_at: string; expires_at: string; used_at: string | null } | null,
  at: Date,
): CaptureCheck {
  if (!session) return { ok: false, code: "capture_not_found" };
  if (session.used_at) return { ok: false, code: "capture_used" };
  const issued = new Date(session.issued_at).getTime();
  const expires = new Date(session.expires_at).getTime();
  if (at.getTime() > expires || at.getTime() - issued > CAPTURE_MAX_AGE_SECONDS * 1000) {
    return { ok: false, code: "capture_expired" };
  }
  return { ok: true };
}

export type AiVerdict = "verified" | "rejected" | "insufficient";
export type FinalOutcome = "verified" | "rejected" | "insufficient";

// ---------------- verification levels ----------------
export type Level = "standard" | "strict" | "elite";
export type EvidenceKind = "live" | "screenshot";

/**
 * What each level asks for. Live photos come only from the in-app camera inside the window;
 * screenshots come from the gallery and are treated as lower-trust, supporting evidence.
 */
export const LEVELS: Record<Level, { live: number; screenshotsRequired: number; screenshotsMax: number; minConfidence: number; label: string }> = {
  standard: { live: 1, screenshotsRequired: 0, screenshotsMax: 0, minConfidence: MIN_CONFIDENCE, label: "Standard" },
  strict: { live: 2, screenshotsRequired: 0, screenshotsMax: 1, minConfidence: 0.7, label: "Strict" },
  elite: { live: 2, screenshotsRequired: 1, screenshotsMax: 2, minConfidence: 0.8, label: "Elite" },
};

export const isLevel = (v: unknown): v is Level => v === "standard" || v === "strict" || v === "elite";

/** Strict and Elite are Premium; without it every proof is judged at Standard. */
export function effectiveLevel(level: unknown, premium: boolean): Level {
  return premium && isLevel(level) ? level : "standard";
}

export function checkEvidence(level: Level, kinds: EvidenceKind[]): { ok: true } | { ok: false; message: string } {
  const r = LEVELS[level];
  const live = kinds.filter((k) => k === "live").length;
  const shots = kinds.filter((k) => k === "screenshot").length;
  if (live !== r.live) {
    return { ok: false, message: `${r.label} verification needs ${r.live} live photo${r.live === 1 ? "" : "s"} (got ${live}).` };
  }
  if (shots < r.screenshotsRequired) {
    return { ok: false, message: `${r.label} verification needs a screenshot from your tracking app or timer.` };
  }
  if (shots > r.screenshotsMax) {
    return { ok: false, message: r.screenshotsMax === 0
      ? `${r.label} verification takes live photos only.`
      : `${r.label} verification takes at most ${r.screenshotsMax} screenshot${r.screenshotsMax === 1 ? "" : "s"}.` };
  }
  return { ok: true };
}

/** Low-confidence calls never cost or earn points: the user is asked for more evidence instead. */
export function finalOutcome(verdict: AiVerdict, confidence: number, level: Level = "standard"): FinalOutcome {
  const c = Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0;
  if (verdict === "insufficient") return "insufficient";
  if (c < LEVELS[level].minConfidence) return "insufficient";
  return verdict;
}

/** An appeal overturns a rejection only on a confident "verified" from the second review. */
export const APPEAL_MIN_CONFIDENCE = 0.75;
export function appealOverturns(verdict: AiVerdict, confidence: number, level: Level = "standard"): boolean {
  const c = Number.isFinite(confidence) ? confidence : 0;
  return verdict === "verified" && c >= Math.max(APPEAL_MIN_CONFIDENCE, LEVELS[level].minConfidence);
}

// ---------------- duplicate evidence ----------------
/** Same bytes as earlier evidence → refused. Screenshots this close to an earlier one → refused. */
export const SCREENSHOT_DUP_DISTANCE = 4;
/** Live photos this close to an earlier proof are flagged to the AI (same place every day is normal). */
export const LIVE_FLAG_DISTANCE = 3;
/**
 * Two-stage similarity (similarity.ts), calibrated on 227 copies and 227 genuinely different photos
 * (including re-shots of the same scene seconds apart): stage 1 (stored 48-px signatures, crop-tolerant)
 * at or above SIMILAR_MIN makes a look-alike; stage 2 (fine detail of the two full photos) at or above
 * COPY_DETAIL_MIN confirms a copy. Re-shots of the same scene scored ≤ 0.47 in stage 2; copies ≥ 0.52.
 */
export const SIMILAR_MIN = 0.85;
export const COPY_DETAIL_MIN = 0.6;

export function isMilestone(streak: number, longest: number): boolean {
  return STREAK_MILESTONES.includes(streak) && streak >= longest;
}

/** JPEG magic number check on base64 input (no decoding of the whole payload). */
export function looksLikeJpegBase64(b64: string): boolean {
  return b64.startsWith("/9j/");
}

export function formatLocalTime(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(at);
  } catch {
    return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" })
      .format(at);
  }
}
