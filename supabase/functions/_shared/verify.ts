// One verification pipeline, used by verify-proof (live) and cron-tick (retries).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.118.0";
import { activityOf } from "../../../src/shared/activity.ts";
import { type Analysis, analyzeEvidence, type EngineImage, OUTCOME, type Verdict } from "./engine.ts";
import { type CallOptions, LlmError, llmConfig, recordUsage } from "./llm.ts";
import { formatLocalTime, isLevel, isMilestone, type Level } from "./rules.ts";
import { copy, notifyOnce } from "./push.ts";

export interface VerdictResult {
  proof_id: string;
  outcome: "verified" | "rejected" | "insufficient" | "expired" | "error";
  /** VERIFIED | NEEDS_MORE_EVIDENCE | REJECTED | PROVIDER_ERROR (only REJECTED costs points). */
  verdict: Verdict;
  verified: boolean;
  critique: string;
  points_delta: number;
  streak: number;
  total_points: number;
  target_status: string;
  already_settled: boolean;
  level: Level;
  /** When more evidence is needed: exactly what to capture next. */
  requested_evidence: string | null;
  /** The validated AI analysis (null when the AI could not run). */
  analysis: Analysis | null;
  /** Why the AI could not run (no penalty in every case). */
  error_code?: string;
}

/** Messages when the AI could not give an answer. Each one says what is true: nothing is deducted. */
function unavailableText(code: string, ro: boolean): string {
  // Users see why nothing was deducted, never provider or configuration details.
  return code === "blocked"
    ? (ro ? "Imaginile nu au putut fi analizate automat. Nu se scade nimic. Reîncercăm; dacă tot nu pot fi verificate, obiectivul e scuzat."
      : "These images couldn’t be analysed automatically. Nothing is deducted. We’ll retry; if they still can’t be checked, this target is excused.")
    : (ro ? "Verificarea întârzie. Dovada ta e salvată cu ora capturii și nu se scade nimic. Reîncercăm curând; dacă tot nu poate fi verificată, obiectivul e scuzat."
      : "Verification is delayed. Your proof is saved with its capture time and nothing is deducted. We’ll retry shortly; if it still can’t be checked, this target is excused.");
}

/** `llm` lets tests substitute the provider (fake fetch, no sleeping); production passes nothing. */
export async function judgeAndApply(db: SupabaseClient, proofId: string, images: EngineImage[], notes: string[] = [], llm: CallOptions = {}): Promise<VerdictResult> {
  const { data: proof, error } = await db
    .from("proofs")
    .select("id, user_id, received_at, level, target:targets!inner(id, due_at, habit:habits!inner(id, title, proof_hint, description, category, activity, longest_streak, challenge:challenges!habits_challenge_id_fkey(title, rules))), profile:profiles!inner(timezone, language)")
    .eq("id", proofId)
    .single();
  if (error || !proof) throw new Error(`proof ${proofId} not found`);
  // deno-lint-ignore no-explicit-any
  const p = proof as any;
  const tz: string = p.profile.timezone;
  const ro = p.profile.language === "ro";
  const level: Level = isLevel(p.level) ? p.level : "standard";
  const habit = p.target.habit;

  let outcome: VerdictResult["outcome"];
  let verdict: Verdict;
  let critique: string;
  let confidence: number | null = null;
  let raw: unknown = null;
  let analysis: Analysis | null = null;
  let requested: string | null = null;
  let errorCode: string | undefined;
  let model: string | null = null;
  try {
    model = llm.config?.model ?? llmConfig("verify").model;
  } catch { /* reported below */ }
  try {
    const { analysis: a, result } = await analyzeEvidence({
      commitment: { title: habit.title, description: habit.description, proofHint: habit.proof_hint },
      challenge: habit.challenge ? { title: habit.challenge.title, rules: habit.challenge.rules } : null,
      activity: activityOf(habit),
      level,
      images,
      localTargetTime: formatLocalTime(new Date(p.target.due_at), tz),
      localReceivedTime: formatLocalTime(new Date(p.received_at), tz),
      notes,
      language: ro ? "ro" : "en",
    }, llm);
    await recordUsage(db, { userId: p.user_id, feature: "verify", result, refId: proofId });
    analysis = { ...a, provider: result.provider, model: result.model } as Analysis;
    model = result.model;
    verdict = a.status;
    outcome = OUTCOME[verdict];
    confidence = a.confidence;
    critique = a.explanation;
    if (outcome === "insufficient") requested = a.next_action.slice(0, 300) || null;
    raw = { provider: result.provider, model: result.model, usage: result.usage, attempts: result.attempts, model_status: a.model_status, guards: a.guards, notes };
  } catch (e) {
    await recordUsage(db, { userId: p.user_id, feature: "verify", error: e, refId: proofId });
    // Any failure to get a valid answer is the provider's, never the user's: no points either way.
    verdict = "PROVIDER_ERROR";
    outcome = OUTCOME[verdict];
    errorCode = e instanceof LlmError ? e.code : "error";
    critique = unavailableText(errorCode, ro);
    // Only codes and status — never the evidence or the model's text.
    // Stored on the user's own (readable) proof row: the error class only. Details stay in ai_usage.
    // retryable: a temporary provider failure (429/5xx/timeout/network); false = configuration (key, model, request).
    raw = { error: errorCode, retryable: e instanceof LlmError ? e.retryable : true };
  }

  const before = outcome === "verified" ? await myRank(db, p.user_id) : null;
  const { data: applied, error: applyErr } = await db.rpc("apply_verdict", {
    p_proof_id: proofId, p_outcome: outcome, p_critique: critique, p_confidence: confidence, p_model: model, p_raw: raw,
  });
  if (applyErr) throw new Error(`apply_verdict: ${applyErr.message}`);
  await db.from("proofs").update({ requested_evidence: requested, analysis }).eq("id", proofId);
  const a = applied as { points_delta: number; streak: number; total_points: number; target_status: string; already_settled: boolean };

  if (outcome === "verified" && !a.already_settled) {
    await notifyOnce(db, p.user_id, "verified", p.target.id, copy.verified(habit.title, a.streak));
    if (isMilestone(a.streak, habit.longest_streak)) {
      await notifyOnce(db, p.user_id, "milestone", p.target.id, copy.milestone(a.streak));
    }
    const after = await myRank(db, p.user_id);
    if (after !== null && after <= 10 && (before === null || after < before)) {
      await notifyOnce(db, p.user_id, "arena_up", p.target.id, copy.arena_up(after));
    }
  }

  return {
    proof_id: proofId,
    outcome,
    verdict,
    verified: outcome === "verified" && !a.already_settled,
    critique,
    points_delta: a.points_delta,
    streak: a.streak,
    total_points: a.total_points,
    target_status: a.target_status,
    already_settled: a.already_settled,
    level,
    requested_evidence: requested,
    analysis,
    error_code: errorCode,
  };
}

async function myRank(db: SupabaseClient, userId: string): Promise<number | null> {
  const { data } = await db.rpc("get_arena", { p_day: null, p_limit: 100 });
  const row = (data as Array<{ user_id: string; rank: number }> | null)?.find((r) => r.user_id === userId);
  return row?.rank ?? null;
}
