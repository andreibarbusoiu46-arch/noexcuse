// Unit tests for the AI layer. These use a fake fetch — they test our request building, error
// handling and validation. Real Gemini calls are exercised by the ai-selftest function.
import nodeAssert from "node:assert/strict";
const assert = (v: unknown, msg = "assertion failed") => nodeAssert.ok(v, msg);
const assertEquals = (a: unknown, b: unknown) => nodeAssert.deepStrictEqual(a, b);
async function assertRejects(fn: () => Promise<unknown>, Cls?: new (...a: never[]) => Error): Promise<Error> {
  try { await fn(); } catch (e) { if (Cls) nodeAssert.ok(e instanceof Cls, "wrong error type"); return e as Error; }
  throw new Error("expected rejection");
}
import { activityOf, detectActivity, requirementsFor } from "../../../src/shared/activity.ts";
import { ANALYSIS_SCHEMA, buildEngineRequest, analyzeEvidence, type EngineInput, finalizeAnalysis } from "../_shared/engine.ts";
import { buildGeminiBody, classifyGeminiError, LlmError, llmCall, type LlmConfig, llmConfig, parseGeminiResponse, validateSchema } from "../_shared/llm.ts";

const cfg: LlmConfig = { provider: "gemini", model: "gemini-test", apiKey: "secret-key" };
const noSleep = () => Promise.resolve();
const gem = (text: string, extra: Record<string, unknown> = {}) => ({
  candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }],
  usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 300, thoughtsTokenCount: 50, totalTokenCount: 1550 },
  ...extra,
});
const respond = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }));

// ---------- configuration ----------

Deno.test("config: Gemini is chosen when its key is set; missing keys are a config error", () => {
  const env = (m: Record<string, string>) => (k: string) => m[k];
  assertEquals(llmConfig("verify", env({ GEMINI_API_KEY: "g", OPENAI_API_KEY: "o" })).provider, "gemini");
  assertEquals(llmConfig("verify", env({ GEMINI_API_KEY: "g" })).model, "gemini-3.1-flash-lite");
  assertEquals(llmConfig("verify", env({ GEMINI_API_KEY: "g", GEMINI_MODEL: "m1", GEMINI_MODEL_VERIFY: "m2" })).model, "m2");
  assertEquals(llmConfig("coach", env({ GEMINI_API_KEY: "g", GEMINI_MODEL: "m1", GEMINI_MODEL_VERIFY: "m2" })).model, "m1");
  // An OpenAI key alone does not enable OpenAI; only an explicit AI_PROVIDER does.
  let err: unknown;
  try { llmConfig("verify", env({ OPENAI_API_KEY: "o" })); } catch (e) { err = e; }
  assert(err instanceof LlmError && err.code === "config");
  assertEquals(llmConfig("verify", env({ AI_PROVIDER: "openai", OPENAI_API_KEY: "o" })).provider, "openai");
  err = undefined;
  try { llmConfig("verify", env({})); } catch (e) { err = e; }
  assert(err instanceof LlmError && err.code === "config" && !err.retryable);
  try { llmConfig("verify", env({ AI_PROVIDER: "gemini", OPENAI_API_KEY: "o" })); } catch (e) { err = e; }
  assert(err instanceof LlmError && err.code === "config");
});

// ---------- request ----------

Deno.test("Gemini request: system instruction, inline images, JSON schema; key only in the header", async () => {
  let url = "", init: RequestInit | undefined;
  const fake: typeof fetch = (u, i) => { url = String(u); init = i; return respond(200, gem(JSON.stringify({ ok: true }))); };
  await llmCall({ feature: "selftest", system: "SYS", parts: [{ text: "hello" }, { image: { mimeType: "image/jpeg", base64: "AAAA" } }],
    schema: { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } } }, { config: cfg, fetchImpl: fake });
  assert(url.endsWith("/models/gemini-test:generateContent") && !url.includes("secret-key"));
  assertEquals((init?.headers as Record<string, string>)["x-goog-api-key"], "secret-key");
  const body = JSON.parse(String(init?.body));
  assertEquals(body.systemInstruction.parts[0].text, "SYS");
  assertEquals(body.contents[0].parts[1].inlineData, { mimeType: "image/jpeg", data: "AAAA" });
  assertEquals(body.generationConfig.responseMimeType, "application/json");
  assertEquals(body.generationConfig.responseJsonSchema.additionalProperties, false);
  assert(!String(init?.body).includes("secret-key"));
});

Deno.test("Gemini request: falls back to the legacy responseSchema dialect when JSON schema is unknown", async () => {
  const bodies: Record<string, unknown>[] = [];
  const fake: typeof fetch = (_u, i) => {
    const b = JSON.parse(String(i?.body)); bodies.push(b);
    return bodies.length === 1 ? respond(400, { error: { code: 400, status: "INVALID_ARGUMENT", message: "Invalid JSON payload received. Unknown name \"responseJsonSchema\"" } })
      : respond(200, gem(JSON.stringify({ ok: true })));
  };
  const r = await llmCall({ feature: "selftest", system: "s", parts: [{ text: "x" }], schema: { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } } }, { config: cfg, fetchImpl: fake, sleep: noSleep });
  assertEquals(r.json, { ok: true });
  assertEquals((bodies[1].generationConfig as Record<string, unknown>).responseSchema, { type: "OBJECT", properties: { ok: { type: "BOOLEAN" } }, required: ["ok"], propertyOrdering: ["ok"] });
});

// ---------- errors, retries, timeouts ----------

Deno.test("errors: daily quota is not retried; per-minute rate limits are, honouring retryDelay", () => {
  const daily = classifyGeminiError(429, { error: { status: "RESOURCE_EXHAUSTED", message: "You exceeded your current quota", details: [
    { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }] } });
  assertEquals([daily.code, daily.retryable], ["quota", false]);
  const minute = classifyGeminiError(429, { error: { status: "RESOURCE_EXHAUSTED", message: "You exceeded your current quota", details: [
    { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel-FreeTier" }] },
    { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "2s" }] } });
  assertEquals([minute.code, minute.retryable, minute.retryAfterMs], ["rate_limit", true, 2000]);
  assertEquals(classifyGeminiError(400, { error: { message: "API key not valid. Please pass a valid API key." } }).code, "auth");
  assertEquals(classifyGeminiError(403, {}).code, "auth");
  assertEquals(classifyGeminiError(404, { error: { message: "models/x is not found" } }).code, "bad_request");
  assertEquals(classifyGeminiError(503, {}).retryable, true);
});

Deno.test("retries: 503 then success; quota fails fast; attempts are counted", async () => {
  let n = 0;
  const flaky: typeof fetch = () => (++n < 3 ? respond(503, { error: { status: "UNAVAILABLE" } }) : respond(200, gem("hi")));
  const r = await llmCall({ feature: "coach", system: "s", parts: [{ text: "x" }] }, { config: cfg, fetchImpl: flaky, sleep: noSleep });
  assertEquals([r.text, r.attempts, r.usage.total], ["hi", 3, 1550]);
  let calls = 0;
  const quota: typeof fetch = () => { calls++; return respond(429, { error: { message: "billing", details: [{ "@type": "x.QuotaFailure", violations: [{ quotaId: "PerDay" }] }] } }); };
  const e = await assertRejects(() => llmCall({ feature: "coach", system: "s", parts: [{ text: "x" }] }, { config: cfg, fetchImpl: quota, sleep: noSleep }), LlmError);
  assertEquals([(e as LlmError).code, calls], ["quota", 1]);
});

Deno.test("timeouts and network failures become retryable errors", async () => {
  const hang: typeof fetch = (_u, i) => new Promise((_r, rej) => i?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));
  const e = await assertRejects(() => llmCall({ feature: "coach", system: "s", parts: [{ text: "x" }] }, { config: cfg, fetchImpl: hang, timeoutMs: 10, maxAttempts: 2, sleep: noSleep }), LlmError);
  assertEquals([(e as LlmError).code, (e as LlmError).attempts], ["timeout", 2]);
  const down: typeof fetch = () => Promise.reject(new TypeError("connection refused"));
  const e2 = await assertRejects(() => llmCall({ feature: "coach", system: "s", parts: [{ text: "x" }] }, { config: cfg, fetchImpl: down, maxAttempts: 1 }), LlmError);
  assertEquals((e2 as LlmError).code, "network");
});

Deno.test("invalid answers are rejected: blocked, truncated, not JSON, wrong schema", async () => {
  assertEquals(await codeOf(gem("x", { promptFeedback: { blockReason: "SAFETY" }, candidates: [] })), "blocked");
  assertEquals(await codeOf({ candidates: [{ content: { parts: [{ text: "{\"ok\":" }] }, finishReason: "MAX_TOKENS" }] }), "invalid_output");
  assertEquals(await codeOf(gem("not json")), "invalid_output");
  assertEquals(await codeOf(gem(JSON.stringify({ ok: "yes" }))), "invalid_output");
  assertEquals(await codeOf(gem(JSON.stringify({ ok: true, extra: 1 }))), "invalid_output");
  // Thought parts are never treated as the answer.
  assertEquals(parseGeminiResponse({ candidates: [{ content: { parts: [{ text: "thinking…", thought: true }, { text: "{}" }] }, finishReason: "STOP" }] }), "{}");
});

async function codeOf(body: unknown): Promise<string> {
  try {
    await llmCall({ feature: "selftest", system: "s", parts: [{ text: "x" }], schema: { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } } },
      { config: cfg, fetchImpl: () => respond(200, body), maxAttempts: 1 });
    return "none";
  } catch (e) {
    return e instanceof LlmError ? e.code : "other";
  }
}

Deno.test("schema validator: types, enums, ranges, required and unknown keys", () => {
  assertEquals(validateSchema(ANALYSIS_SCHEMA, {}), "$.status is missing");
  const ok = { status: "VERIFIED", confidence: 0.9, summary: "s", evidence: [], requirements: [], consistency: "c",
    consistency_check: { verdict: "single_photo", differences: [] }, reject_reason: "none", explanation: "e", next_action: "" };
  assertEquals(validateSchema(ANALYSIS_SCHEMA, ok), null);
  assert(validateSchema(ANALYSIS_SCHEMA, { ...ok, status: "MAYBE" })?.includes("not one of"));
  assert(validateSchema(ANALYSIS_SCHEMA, { ...ok, confidence: 1.4 })?.includes("above"));
  assert(validateSchema(ANALYSIS_SCHEMA, { ...ok, evidence: [{ image: 1.5, shows: "", relation: "shows_activity", concerns: "" }] })?.includes("integer"));
  // Fix 1/2 contract: per-image relation, structured consistency and a rejection reason are required and closed.
  assert(validateSchema(ANALYSIS_SCHEMA, { ...ok, evidence: [{ image: 1, shows: "", relation: "maybe", concerns: "" }] })?.includes("not one of"));
  assert(validateSchema(ANALYSIS_SCHEMA, { ...ok, consistency_check: { verdict: "consistent", differences: ["face"] } })?.includes("not one of"));
  const { reject_reason: _r, ...noReason } = ok;
  assertEquals(validateSchema(ANALYSIS_SCHEMA, noReason), "$.reject_reason is missing");
});

// ---------- activities and requirements ----------

Deno.test("activity detection in English and Romanian, with category fallback and explicit override", () => {
  assertEquals(detectActivity("Morning run — 5 km"), "running");
  assertEquals(detectActivity("Alergare 5 km"), "running");
  assertEquals(detectActivity("Gym — legs"), "gym");
  assertEquals(detectActivity("Antrenament la sală"), "gym");
  assertEquals(detectActivity("Read 20 pages"), "reading");
  assertEquals(detectActivity("Citesc 20 de pagini"), "reading");
  assertEquals(detectActivity("Învăț pentru examen"), "studying");
  assertEquals(detectActivity("Healthy lunch"), "eating");
  assertEquals(detectActivity("Up at 05:00"), "wake_up");
  assertEquals(detectActivity("Trezire la 6"), "wake_up");
  assertEquals(detectActivity("Breadth of focus"), "general"); // "read" inside a word does not count
  assertEquals(detectActivity("Something", "fitness"), "gym");
  assertEquals(activityOf({ activity: "reading", title: "Gym" }), "reading");
});

Deno.test("activity detection: the title decides; proof hints and short stems can't mislead it", () => {
  // A cold shower whose hint mentions "the running shower" is not a run (it asked for running evidence before).
  assertEquals(detectActivity("Cold shower — 3 min", "health", "Me under the running shower, timer visible on my phone."), "general");
  assertEquals(detectActivity("Meditation", null, "Timer running in the app"), "general");
  assertEquals(detectActivity("Deep work — 2 hours", "productivity", "Desk with the focus timer readable on screen."), "general");
  assertEquals(detectActivity("Daily", null, "Ready by 6 with my kit"), "general");
  // "sala" (gym, Romanian) must not catch "salad".
  assertEquals(detectActivity("Salad for lunch"), "eating");
  assertEquals(detectActivity("Daily", null, "Eating a healthy salad"), "eating");
  assertEquals(detectActivity("Sala de forță"), "gym");
  // The title wins over the hint; the hint still helps when the title is generic.
  assertEquals(detectActivity("Morning run — 5 km", "fitness", "Outdoor track or road, with my watch showing the distance."), "running");
  assertEquals(detectActivity("Daily habit", null, "Me running on the track"), "running");
  assertEquals(detectActivity("Daily habit", null, "Photo of the book I read"), "reading");
  assertEquals(detectActivity("Zilnic", null, "Fotografie cu cartea deschisă"), "reading");
  for (const t of ["Running", "Runs 3x", "Jogging"]) assertEquals(detectActivity(t), "running");
  assertEquals(detectActivity("Waking up at 6"), "wake_up");
});

Deno.test("requirements per level: Standard one live photo; Strict two live + optional screenshot; Elite screenshot required", () => {
  assertEquals(requirementsFor("gym", "standard").map((r) => [r.id, r.kind, r.required]), [["training", "live", true]]);
  assertEquals(requirementsFor("gym", "strict").map((r) => [r.id, r.kind, r.required]), [["training", "live", true], ["environment", "live", true], ["tracker", "screenshot", false]]);
  assertEquals(requirementsFor("running", "elite").map((r) => r.required), [true, true, true]);
  for (const a of ["gym", "running", "reading", "studying", "eating", "wake_up", "general"] as const) {
    for (const r of requirementsFor(a, "elite")) assert(r.label.en && r.label.ro && r.check);
  }
});

// ---------- engine ----------

const baseInput = (over: Partial<EngineInput> = {}): EngineInput => ({
  commitment: { title: "Gym workout", description: null, proofHint: "Me at the gym" },
  activity: "gym", level: "strict", localTargetTime: "18:00", localReceivedTime: "18:04", language: "en",
  images: [{ kind: "live", base64: "AAAA" }, { kind: "live", base64: "BBBB" }],
  ...over,
});
const answer = (over: Record<string, unknown> = {}) => ({
  status: "VERIFIED", confidence: 0.92, summary: "Gym session.", consistency: "Same gym.", explanation: "You are training at a gym.", next_action: "",
  evidence: [{ image: 1, shows: "person squatting", relation: "shows_activity", concerns: "" }, { image: 2, shows: "racks", relation: "related_incomplete", concerns: "" }],
  requirements: [{ id: "training", satisfied: true, image: 1, note: "" }, { id: "environment", satisfied: true, image: 2, note: "" }, { id: "tracker", satisfied: false, image: 0, note: "" }],
  consistency_check: { verdict: "consistent", differences: [] }, reject_reason: "none",
  ...over,
});

Deno.test("engine prompt: activity guide, requirement ids, server time, evidence labels, language", () => {
  const req = buildEngineRequest(baseInput({ language: "ro", notes: ["Image 2 is nearly identical to evidence from 3 Nov."] }), requirementsFor("gym", "strict"));
  const text = JSON.stringify(req.parts);
  assert(text.includes("GYM:") && text.includes("training (live photo, REQUIRED)") && text.includes("tracker (screenshot, optional)"));
  assert(text.includes("Server received the evidence at 18:04") && text.includes("nearly identical") && text.includes("in Romanian"));
  assert(text.includes("Image 1: LIVE photo") && req.parts.filter((p) => "image" in p).length === 2);
  assertEquals(req.feature, "verify");
  assertEquals(buildEngineRequest(baseInput({ appeal: { firstExplanation: "Desk only", note: "look at the mirror" } }), []).feature, "appeal");
});

Deno.test("engine: a confident VERIFIED with every requirement met stays VERIFIED", () => {
  const a = finalizeAnalysis(answer(), baseInput(), requirementsFor("gym", "strict"));
  assertEquals([a.status, a.missing.length, a.next_action], ["VERIFIED", 0, ""]);
  assertEquals(a.requirements.map((r) => r.satisfied), [true, true, false]);
});

Deno.test("engine: VERIFIED with a required item missing becomes NEEDS_MORE_EVIDENCE", () => {
  const a = finalizeAnalysis(answer({ requirements: [{ id: "training", satisfied: true, image: 1, note: "" }, { id: "environment", satisfied: false, image: 0, note: "not visible" }] }),
    baseInput(), requirementsFor("gym", "strict"));
  assertEquals(a.status, "NEEDS_MORE_EVIDENCE");
  assertEquals(a.missing, ["The gym or the equipment you used"]);
  assert(a.next_action.length > 0 && a.explanation.includes("no penalty"));
});

Deno.test("engine: a requirement can't be met by a missing image or an image of the wrong kind", () => {
  const a = finalizeAnalysis(answer({ requirements: [{ id: "training", satisfied: true, image: 5, note: "" }, { id: "environment", satisfied: true, image: 2, note: "" }] }),
    baseInput(), requirementsFor("gym", "strict"));
  assertEquals([a.status, a.requirements[0].satisfied], ["NEEDS_MORE_EVIDENCE", false]);
  const elite = finalizeAnalysis(answer({ requirements: [{ id: "training", satisfied: true, image: 1, note: "" }, { id: "environment", satisfied: true, image: 2, note: "" }, { id: "tracker", satisfied: true, image: 2, note: "" }] }),
    baseInput({ level: "elite" }), requirementsFor("gym", "elite"));
  assertEquals([elite.status, elite.requirements[2].satisfied], ["NEEDS_MORE_EVIDENCE", false]); // image 2 is a live photo, not a screenshot
});

Deno.test("engine: one photo can't satisfy two requirements (seen live with Gemini on a strict 1-photo submission)", () => {
  const a = finalizeAnalysis(answer({
    evidence: [{ image: 1, shows: "overhead press in a gym", relation: "shows_activity", concerns: "" }],
    requirements: [{ id: "training", satisfied: true, image: 1, note: "" }, { id: "environment", satisfied: true, image: 1, note: "gym visible" }, { id: "tracker", satisfied: false, image: 0, note: "" }],
  }), baseInput({ images: [{ kind: "live", base64: "AAAA" }] }), requirementsFor("gym", "strict"));
  assertEquals(a.status, "NEEDS_MORE_EVIDENCE");
  assertEquals(a.requirements.map((r) => r.satisfied), [true, false, false]);
  assertEquals([a.missing, a.requirements[1].note], [["The gym or the equipment you used"], "Needs a separate photo."]);
});

Deno.test("engine: uncertainty never penalizes — low-confidence REJECTED or VERIFIED become NEEDS_MORE_EVIDENCE", () => {
  assertEquals(finalizeAnalysis(answer({ status: "REJECTED", confidence: 0.6 }), baseInput(), requirementsFor("gym", "strict")).status, "NEEDS_MORE_EVIDENCE");
  // A confident rejection stands only when every image is unrelated and a reason is given (fix 2).
  const unrelated = { evidence: [{ image: 1, shows: "a parked car", relation: "unrelated", concerns: "" }, { image: 2, shows: "a street", relation: "unrelated", concerns: "" }],
    requirements: [], reject_reason: "unrelated" };
  assertEquals(finalizeAnalysis(answer({ status: "REJECTED", confidence: 0.95, ...unrelated }), baseInput(), requirementsFor("gym", "strict")).status, "REJECTED");
  assertEquals(finalizeAnalysis(answer({ status: "REJECTED", confidence: 0.95 }), baseInput(), requirementsFor("gym", "strict")).status, "NEEDS_MORE_EVIDENCE");
  assertEquals(finalizeAnalysis(answer({ confidence: 0.7 }), baseInput(), requirementsFor("gym", "strict")).status, "NEEDS_MORE_EVIDENCE");
  assertEquals(finalizeAnalysis(answer({ confidence: 0.78 }), baseInput({ level: "elite" }), requirementsFor("gym", "elite")).status, "NEEDS_MORE_EVIDENCE");
});

Deno.test("engine end to end with a fake provider: usage and validated analysis come back", async () => {
  const fake: typeof fetch = () => respond(200, gem(JSON.stringify(answer())));
  const { analysis, result } = await analyzeEvidence(baseInput(), { config: cfg, fetchImpl: fake });
  assertEquals([analysis.status, result.usage.input, result.model], ["VERIFIED", 1200, "gemini-test"]);
});

Deno.test("Gemini body never contains anything but the request (no key, no stray fields)", () => {
  const b = buildGeminiBody({ feature: "verify", system: "s", parts: [{ text: "t" }] });
  assertEquals(Object.keys(b).sort(), ["contents", "generationConfig", "systemInstruction"]);
});

// ---------- data minimisation ----------

Deno.test("privacy: the coach model never receives the display name", async () => {
  const { coachSnapshot, buildCoachRequest } = await import("../_shared/coach.ts");
  const snap = coachSnapshot({ name: "Ana Popescu", total_points: 120, commitments: [{ title: "Run" }] }, "Romanian");
  assert(!("name" in snap));
  assertEquals(snap.total_points, 120);
  assertEquals(snap.reply_language, "Romanian");
  const body = JSON.stringify(buildCoachRequest(snap, [], "salut"));
  assert(!body.includes("Ana Popescu"));
});

Deno.test("privacy: an evidence request carries only the commitment, times, rules and images", () => {
  const req = buildEngineRequest(baseInput({ language: "en" }), requirementsFor("gym", "standard"));
  const text = req.parts.filter((p) => "text" in p).map((p) => (p as { text: string }).text).join("\n");
  // No account identifiers: no e-mail address, no UUID, no user/name fields.
  assert(!/[\w.+-]+@[\w-]+\.[\w.]+/.test(text));
  assert(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(text));
  assert(!/display.?name|username|user_id/i.test(text));
});

Deno.test("fallback model: after an overload of the main model the next attempt goes to the fallback", async () => {
  const seen: string[] = [];
  const overloaded: typeof fetch = (url) => {
    const m = /models\/([^:]+):/.exec(String(url))![1];
    seen.push(m);
    return m === "gemini-backup" ? respond(200, gem("ok")) : respond(503, { error: { status: "UNAVAILABLE", message: "The model is overloaded." } });
  };
  const fb: LlmConfig = { ...cfg, fallbackModel: "gemini-backup" };
  const r = await llmCall({ feature: "coach", system: "s", parts: [{ text: "x" }] }, { config: fb, fetchImpl: overloaded, sleep: noSleep });
  assertEquals([r.text, r.model, r.attempts], ["ok", "gemini-backup", 2]);
  assertEquals(seen, ["gemini-test", "gemini-backup"]);

  // A quota (billing) error is not transient: no fallback, fail fast.
  const models: string[] = [];
  const quota: typeof fetch = (url) => { models.push(String(url)); return respond(429, { error: { message: "billing", details: [{ "@type": "x.QuotaFailure", violations: [{ quotaId: "PerDay" }] }] } }); };
  await assertRejects(() => llmCall({ feature: "coach", system: "s", parts: [{ text: "x" }] }, { config: fb, fetchImpl: quota, sleep: noSleep }), LlmError);
  assertEquals(models.length, 1);

  // Without a fallback configured, behaviour is unchanged.
  assertEquals(llmConfig("coach", (k) => ({ GEMINI_API_KEY: "k" } as Record<string, string>)[k]).fallbackModel, undefined);
  assertEquals(llmConfig("coach", (k) => ({ GEMINI_API_KEY: "k", GEMINI_FALLBACK_MODEL: "gemini-backup" } as Record<string, string>)[k]).fallbackModel, "gemini-backup");
});

Deno.test("retry back-off between model requests is jittered and bounded (no thundering herd, no long stalls)", async () => {
  const waits: number[] = [];
  const busy = { error: { status: "UNAVAILABLE", message: "overloaded" } };
  const r = await llmCall({ feature: "verify", system: "s", parts: [{ text: "x" }] }, {
    config: cfg, fetchImpl: () => respond(503, busy), sleep: (ms) => { waits.push(ms); return Promise.resolve(); },
  }).catch((e) => e as LlmError);
  assertEquals((r as LlmError).code, "server");
  assertEquals(waits.length, 2); // 3 requests, 2 waits, then it stops: never an endless loop
  if (!(waits[0] >= 500 && waits[0] <= 1000 && waits[1] >= 1500 && waits[1] <= 3000)) throw new Error(`waits ${waits}`);
});

Deno.test("fallback model: rotation never adds a call — at most maxAttempts requests in total", async () => {
  const fb: LlmConfig = { ...cfg, fallbackModel: "gemini-backup" };
  const req = { feature: "verify" as const, system: "s", parts: [{ text: "x" }] };
  const run = async (answer: (model: string, n: number) => [number, unknown], maxAttempts?: number) => {
    const seen: string[] = [];
    const f: typeof fetch = (url) => {
      const m = /models\/([^:]+):/.exec(String(url))![1];
      seen.push(m);
      const [st, body] = answer(m, seen.length);
      return respond(st, body);
    };
    const r = await llmCall(req, { config: fb, fetchImpl: f, sleep: noSleep, ...(maxAttempts ? { maxAttempts } : {}) }).catch((e) => e as LlmError);
    return { r, seen };
  };
  const busy = { error: { status: "UNAVAILABLE", message: "overloaded" } };
  let d0 = 0;

  // One overload of the main model: the 2nd request goes to the fallback, which answers.
  const a = await run((_m, n) => (n === 1 ? [503, busy] : [200, gem("ok")]));
  assertEquals(a.seen, ["gemini-test", "gemini-backup"]);
  assertEquals((a.r as { model: string }).model, "gemini-backup");

  // Fallback busy too, main back by the 3rd request (seen in staging on 8 Dec): main answers.
  const c3 = await run((m, n) => (n < 3 ? [503, busy] : [200, gem("ok")]));
  assertEquals([c3.seen, (c3.r as { model: string }).model], [["gemini-test", "gemini-backup", "gemini-test"], "gemini-test"]);

  // Main model answers at once: exactly one request.
  assertEquals((await run(() => [200, gem("ok")])).seen, ["gemini-test"]);

  // Both down: still exactly 3 requests (no 4th), and the error names the fallback that was tried last.
  const b = await run(() => [503, busy]);
  assertEquals(b.seen, ["gemini-test", "gemini-backup", "gemini-test"]);
  assertEquals([(b.r as LlmError).code, (b.r as LlmError).model], ["server", "gemini-test"]);

  // A retired fallback (404, seen on staging with gemini-2.5-flash-lite) does not end the call: main model continues.
  const d = await run((m) => (m === "gemini-backup" ? [404, { error: { code: 404, message: "models/gemini-backup is not found" } }] : (d0++ === 0 ? [503, busy] : [200, gem("ok")])));
  assertEquals([d.seen, (d.r as { model: string }).model], [["gemini-test", "gemini-backup", "gemini-test"], "gemini-test"]);

  // A 404 of the MAIN model is a configuration error: stop at once, no rotation, one request.
  const e = await run((m) => (m === "gemini-test" ? [404, { error: { code: 404, message: "not found" } }] : [200, gem("ok")]));
  assertEquals([e.seen, (e.r as LlmError).code], [["gemini-test"], "bad_request"]);

  // maxAttempts 2 (Coach): main, then fallback — never a third.
  assertEquals((await run(() => [503, busy], 2)).seen, ["gemini-test", "gemini-backup"]);

  // A bad answer (invalid JSON for the schema) is not an outage: retries stay on the main model.
  const calls2: string[] = [];
  const bad = await llmCall({ ...req, schema: { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } } }, {
    config: fb, sleep: noSleep, fetchImpl: (url) => { calls2.push(/models\/([^:]+):/.exec(String(url))![1]); return respond(200, gem("not json")); },
  }).catch((e) => e as LlmError);
  assertEquals([(bad as LlmError).code, calls2], ["invalid_output", ["gemini-test", "gemini-test", "gemini-test"]]);

  // A wrong request (404/400) is not retried and never falls back: one request.
  assertEquals((await run(() => [404, { error: { message: "not found" } }])).seen, ["gemini-test"]);

  // Coach / challenges use 2 attempts: the fallback is the 2nd request, never a 3rd.
  const c = await run((m) => (m === "gemini-backup" ? [200, gem("ok")] : [503, busy]), 2);
  assertEquals(c.seen, ["gemini-test", "gemini-backup"]);
});

Deno.test("quota errors say when the key is on Google's free tier (owner check for paid billing)", () => {
  const free = classifyGeminiError(429, { error: { status: "RESOURCE_EXHAUSTED", details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure",
    violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier", quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests" }] }] } });
  assertEquals([free.code, /free_tier$/.test(free.message)], ["quota", true]);
  const paid = classifyGeminiError(429, { error: { details: [{ "@type": "x.QuotaFailure", violations: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel" }] }] } });
  assertEquals([paid.code, /free_tier/.test(paid.message)], ["rate_limit", false]);
});
