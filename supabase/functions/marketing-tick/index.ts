// AI Marketing Department worker. Runs every 10 minutes (pg_cron + pg_net with the Vault cron secret).
//  1. Enqueue the morning / midday / evening cycle once per local day when its time has come.
//  2. Claim server-side tasks (the engine enforces the emergency stop, paused agents, dependencies, cost caps).
//  3. Run each agent, record cost and output, hand work on. Failures retry with backoff, then fail visibly.
// A tick that finds nothing to do makes no AI call.
import { adminClient, fail, json } from "../_shared/http.ts";
import { isInternal } from "../_shared/internal.ts";
import { LlmError, recordUsage } from "../_shared/llm.ts";
import { Fatal, runTask, sumUsage, type Task, type Worker } from "../_shared/marketing.ts";

const BUDGET_MS = 110_000; // stay well inside the Edge Function wall-clock limit

Deno.serve(async (req) => {
  const db = adminClient();
  if (!(await isInternal(req, db))) return fail(401, "unauthorized", "");
  const started = Date.now();
  const worker = `edge:${crypto.randomUUID().slice(0, 8)}`;
  const w: Worker = async (op, args = {}) => {
    const { data, error } = await db.rpc("mkt_worker", { p_op: op, p_args: args });
    if (error) throw new Error(`${op}: ${error.message}`);
    return data;
  };
  const report = { cycles: [] as unknown[], done: 0, retried: 0, failed: 0, tasks: [] as unknown[] };

  try {
    report.cycles = (await w("cycle_due")) as unknown[];
  } catch (e) {
    return fail(500, "engine_unavailable", String(e));
  }

  while (Date.now() - started < BUDGET_MS) {
    const batch = (await w("claim", { runtime: "server", worker, limit: 1 })) as Task[];
    if (!batch.length) break;
    for (const t of batch) {
      try {
        const { output, calls } = await runTask(t, w);
        const u = sumUsage(calls);
        for (const c of calls) await recordUsage(db, { userId: null, feature: "marketing", result: c, refId: t.id });
        await w("complete", { task: t.id, worker, output, model: u.model, in: u.in, out: u.out, latency: u.latency });
        if (calls.length) await w("integration", { id: "gemini", status: "connected", detail: `Last call ok (${u.model})`, by: worker });
        report.done++;
        report.tasks.push({ id: t.id, kind: t.kind, ok: true });
      } catch (e) {
        const llm = e instanceof LlmError ? e : null;
        if (llm) {
          await recordUsage(db, { userId: null, feature: "marketing", error: llm, refId: t.id });
          if (["config", "auth", "quota"].includes(llm.code)) {
            await w("integration", { id: "gemini", status: llm.code === "config" ? "not_connected" : "error", detail: `${llm.code}: ${llm.message}`.slice(0, 280), by: worker });
          }
        }
        const retryable = !(e instanceof Fatal) && (llm ? llm.retryable || llm.code === "invalid_output" : true);
        const status = (await w("fail", {
          task: t.id, worker, error: String((e as Error)?.message ?? e), retryable,
          model: llm?.model ?? null, in: llm?.usage?.input ?? null, out: (llm?.usage?.output ?? 0) + (llm?.usage?.thinking ?? 0) || null,
        })) as string;
        if (status === "failed") report.failed++; else report.retried++;
        report.tasks.push({ id: t.id, kind: t.kind, ok: false, status, error: String((e as Error)?.message ?? e).slice(0, 200) });
      }
      if (Date.now() - started >= BUDGET_MS) break;
    }
  }
  return json(200, { ok: true, worker, ms: Date.now() - started, ...report });
});
