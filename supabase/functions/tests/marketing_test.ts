// AI Marketing Department: agent handoffs, guardrails and cost accounting, with a fake engine and a fake model.
import nodeAssert from "node:assert/strict";
import type { LlmRequest, LlmResult } from "../_shared/llm.ts";
import { Fatal, runTask, SERVER_KINDS, sumUsage, systemFor, type Task } from "../_shared/marketing.ts";

const CTX = {
  today: "2026-12-09", timezone: "Europe/Bucharest",
  brand: { name: "NoExcuse", site: "https://noexcuse.vercel.app", handle: "@noexcuse.app", voice: "Calm.", features: ["Commitments", "Proof submission"], price: "€9.99" },
  strategy: { title: "S" }, objectives: [], insights: [], research: [], metrics: [], content_status: {}, recent_hooks: [], published: [], decisions: [],
  integrations: { buffer_instagram: "connected" }, experiments: [],
};

function engine(items: Record<string, Record<string, unknown>> = {}) {
  const calls: Array<{ op: string; args: Record<string, unknown> }> = [];
  let n = 0;
  const w = (op: string, args: Record<string, unknown> = {}) => {
    calls.push({ op, args });
    switch (op) {
      case "context": return Promise.resolve(CTX);
      case "enqueue": return Promise.resolve(`task-${++n}`);
      case "content_get": return Promise.resolve(items[String(args.id)] ?? null);
      case "content_insert": return Promise.resolve((args.items as Array<{ hook: string; score: number }>).slice(1).map((i, k) => ({ id: `c${k}`, hook: i.hook, score: i.score })));
      case "request_approval": return Promise.resolve("approval-1");
      case "collect_metrics": return Promise.resolve({ web_visits: 3 });
      default: return Promise.resolve({ ok: true });
    }
  };
  return { w, calls, ops: () => calls.map((c) => c.op) };
}

function model(answer: unknown) {
  const seen: LlmRequest[] = [];
  const llm = (req: LlmRequest): Promise<LlmResult> => {
    seen.push(req);
    return Promise.resolve({ text: "", json: answer, provider: "gemini", model: "gemini-3.1-flash-lite", usage: { input: 1000, output: 200, thinking: 50, total: 1250 }, latencyMs: 10, attempts: 1 });
  };
  return { llm, seen };
}

const task = (kind: string, input: Record<string, unknown> = {}): Task => ({ id: "t1", agent_id: "x", kind, title: kind, input, workflow_id: "wf", attempts: 1, max_attempts: 3 });
const noModel = () => Promise.reject(new Error("the model must not be called"));

Deno.test("marketing: every agent prompt carries the honesty and no-spend rules", () => {
  const sys = systemFor("AI CMO", CTX);
  for (const rule of ["never invent numbers", "fake followers", "cannot spend money", "Commitments; Proof submission"]) nodeAssert.ok(sys.includes(rule), rule);
});

Deno.test("marketing: the morning cycle collects real metrics before the CMO plans, without an AI call", async () => {
  const e = engine();
  const r = await runTask(task("cycle.morning"), e.w, noModel);
  const enq = e.calls.filter((c) => c.op === "enqueue").map((c) => c.args);
  nodeAssert.equal(enq[0].kind, "analytics.funnel");
  const plan = enq.find((a) => a.kind === "cmo.plan_day")!;
  nodeAssert.ok((plan.depends as string[]).includes("task-1"), "the plan waits for the funnel");
  nodeAssert.equal(enq.find((a) => a.kind === "research.daily")!.runtime, "claude");
  nodeAssert.equal(r.calls.length, 0);
  for (const a of enq) nodeAssert.ok(String(a.idem).includes("2026-12-09"), "cycle work is idempotent per day");
});

Deno.test("marketing: ideas skip duplicates and only the two strongest go on to scripting", async () => {
  const e = engine();
  const idea = (hook: string, score: number) => ({ pillar: "p", platform: "instagram", format: "reel", audience: "a", hook, angle: "x", objective: "o", cta: "c", success_metric: "m", score });
  const m = model({ ideas: [idea("dupe", 99), idea("a", 10), idea("b", 80), idea("c", 60), idea("d", 20)] });
  const r = await runTask(task("content.ideas", { brief: "x" }), e.w, m.llm);
  nodeAssert.equal(r.output.duplicates_skipped, 1);
  const scripts = e.calls.filter((c) => c.op === "enqueue" && c.args.kind === "content.script").map((c) => (c.args.input as { content_id: string }).content_id);
  nodeAssert.deepEqual(scripts.sort(), ["c1", "c2"]);
});

Deno.test("marketing: a post without a real asset is never sent for approval and costs nothing", async () => {
  const e = engine({ i1: { id: "i1", platform: "instagram", hook: "h", assets: [] } });
  const r = await runTask(task("social.prepare", { content_id: "i1" }), e.w, noModel);
  nodeAssert.ok(!e.ops().includes("request_approval"));
  nodeAssert.equal(e.calls.find((c) => c.op === "content_update")!.args.status, "needs_asset");
  nodeAssert.equal(r.calls.length, 0);
});

Deno.test("marketing: a post with an asset becomes a Level 2 publish approval, never a publish", async () => {
  const e = engine({ i1: { id: "i1", platform: "instagram", hook: "h", caption: "c", cta: "x", assets: [{ type: "video", url: "https://x/v.mp4" }] } });
  const m = model({ caption: "Line one.", hashtags: ["discipline", "#proof"], post_time_local: "2026-12-10 19:00", first_comment: "", checks: [] });
  await runTask(task("social.prepare", { content_id: "i1" }), e.w, m.llm);
  const ap = e.calls.find((c) => c.op === "request_approval")!.args;
  nodeAssert.equal(ap.level, 2);
  nodeAssert.equal(ap.action, "publish");
  nodeAssert.match(String((ap.payload as { caption: string }).caption), /#discipline #proof$/);
  nodeAssert.ok(!e.ops().some((o) => o === "begin_action" || o === "confirm_action"), "the server worker never executes external actions");
});

Deno.test("marketing: a paid recommendation is only ever a Level 3 request", async () => {
  const e = engine();
  const m = model({ ready: true, reasoning: "r", prerequisites: [], test: { platform: "meta", audience: "a", variations: ["v"], daily_budget_eur: 5, days: 7, stop_rule: "s" } });
  await runTask(task("performance.plan"), e.w, m.llm);
  const ap = e.calls.find((c) => c.op === "request_approval")!.args;
  nodeAssert.equal(ap.level, 3);
  nodeAssert.equal(ap.action, "spend");
});

Deno.test("marketing: unknown work fails permanently instead of retrying", async () => {
  await nodeAssert.rejects(() => runTask(task("buy.followers"), engine().w, noModel), Fatal);
  nodeAssert.ok(!SERVER_KINDS.some((k) => /follow|dm|spend|publish$/.test(k)));
});

Deno.test("marketing: cost counts thinking tokens as output", () => {
  const u = sumUsage([{ text: "", json: null, provider: "gemini", model: "m", usage: { input: 100, output: 20, thinking: 5, total: 125 }, latencyMs: 1, attempts: 1 }]);
  nodeAssert.deepEqual(u, { model: "m", in: 100, out: 25, latency: 1 });
});

Deno.test("marketing: ideas are aimed at channels that can actually publish", async () => {
  const e = engine();
  const m = model({ ideas: [] });
  await runTask(task("content.ideas"), e.w, m.llm);
  const prompt = (m.seen[0].parts[0] as { text: string }).text;
  nodeAssert.match(prompt, /can actually publish to: instagram\./);
});
