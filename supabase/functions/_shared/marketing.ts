// AI Marketing Department — the server-side agents.
//
// Each task kind has one handler. A handler reads the shared context (brand, strategy, memory, real metrics),
// calls Gemini only when it needs reasoning, writes its result through the engine (public.mkt_worker), and hands
// work to the next agent by enqueueing tasks. Handlers never publish, send, spend or contact anyone: anything
// external becomes an approval request, and the Claude-side workers execute only approved actions.
import { type JsonSchema, type LlmRequest, type LlmResult, llmCall } from "./llm.ts";

export interface Task {
  id: string; agent_id: string; kind: string; title: string; input: Record<string, unknown>;
  workflow_id: string; attempts: number; max_attempts: number;
}
export type Worker = (op: string, args?: Record<string, unknown>) => Promise<unknown>;
export type Llm = (req: LlmRequest) => Promise<LlmResult>;
export interface Result { output: Record<string, unknown>; calls: LlmResult[] }
// deno-lint-ignore no-explicit-any
type Ctx = Record<string, any>;

const s = (type: JsonSchema["type"], description?: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type, ...(description ? { description } : {}), ...extra });
const obj = (properties: Record<string, JsonSchema>, required = Object.keys(properties)): JsonSchema => ({ type: "object", properties, required });
const arr = (items: JsonSchema, maxItems: number): JsonSchema => ({ type: "array", items, maxItems });

export const PLATFORMS = ["instagram", "tiktok", "youtube", "x", "reddit", "multi"];

/** Rules every agent gets, whatever its job. */
export function systemFor(role: string, ctx: Ctx): string {
  const b = ctx.brand ?? {};
  return [
    `You are the ${role} of the NoExcuse AI marketing department. Today is ${ctx.today} (${ctx.timezone}).`,
    `Product: ${b.name} (${b.site}, ${b.handle}). Pricing: ${b.price}.`,
    `Features you may mention, and only these, described only as they work: ${(b.features ?? []).join("; ")}.`,
    `Brand voice: ${b.voice}`,
    "Hard rules: never invent numbers, users, reviews, testimonials, results, awards, partnerships, offers or features.",
    "Never suggest fake followers, bots, engagement pods, follow/unfollow, spam comments, mass DMs, giveaways that require follows, or any deceptive tactic.",
    "Never claim something was published, sent or measured unless the context shows it. When data is missing, say so and plan to collect it.",
    "You cannot spend money. Paid activity is only ever a recommendation for a person to approve.",
    "Write in English. Be specific and brief. Answer only with JSON matching the schema.",
  ].join("\n");
}

const brief = (ctx: Ctx, keys: string[]) => JSON.stringify(Object.fromEntries(keys.map((k) => [k, ctx[k]])));
const today = (ctx: Ctx) => String(ctx.today);
/** Platforms with a Buffer channel that is connected (or being checked); Instagram is the account that exists today. */
export const publishable = (ctx: Ctx): string[] => {
  const p = Object.entries(ctx.integrations ?? {}).filter(([k, v]) => k.startsWith("buffer_") && (v === "connected" || v === "needs_setup")).map(([k]) => k.slice(7));
  return p.length ? p : ["instagram"];
};

async function ask(llm: Llm, calls: LlmResult[], role: string, ctx: Ctx, prompt: string, schema: JsonSchema, maxOutputTokens = 2500) {
  const r = await llm({ feature: "marketing", system: systemFor(role, ctx), parts: [{ text: prompt }], schema, maxOutputTokens, temperature: 0.7 });
  calls.push(r);
  // deno-lint-ignore no-explicit-any
  return r.json as any;
}

// ---------- schemas ----------
const IDEA = obj({
  pillar: s("string", "content pillar, e.g. proof-over-intentions, consequences, arena, coach, founder-build"),
  platform: s("string", "target platform", { enum: PLATFORMS }),
  format: s("string", "reel, carousel, static, short, thread, text-post"),
  audience: s("string", "the specific segment"),
  hook: s("string", "the first line / first 2 seconds, max 90 characters"),
  angle: s("string", "the idea in one sentence"),
  objective: s("string", "awareness, waitlist, signup, premium, community"),
  cta: s("string", "one call to action"),
  success_metric: s("string", "the one metric that says it worked"),
  score: s("integer", "expected strength 0-100", { minimum: 0, maximum: 100 }),
});

// ---------- handlers ----------
type Handler = (t: Task, w: Worker, llm: Llm) => Promise<Result>;

const handlers: Record<string, Handler> = {
  // Morning: collect the real funnel, refresh the weekly strategy when needed, then plan the day.
  async "cycle.morning"(t, w) {
    const ctx = await w("context") as Ctx;
    const funnel = await w("enqueue", { agent: "analytics", kind: "analytics.funnel", title: "Collect funnel metrics", idem: `funnel:am:${today(ctx)}`, workflow: t.workflow_id, parent: t.id, priority: 2 }) as string;
    const deps = [funnel];
    const monday = new Date(`${today(ctx)}T12:00:00Z`).getUTCDay() === 1;
    if (!ctx.strategy || monday) {
      deps.push(await w("enqueue", { agent: "cmo", kind: "cmo.plan_week", title: "Weekly strategy and objectives", idem: `week:${today(ctx)}`, workflow: t.workflow_id, parent: t.id, depends: [funnel], priority: 2 }) as string);
    }
    const plan = await w("enqueue", { agent: "cmo", kind: "cmo.plan_day", title: `Plan for ${today(ctx)}`, idem: `day:${today(ctx)}`, workflow: t.workflow_id, parent: t.id, depends: deps, priority: 3 });
    const research = await w("enqueue", { agent: "research", kind: "research.daily", runtime: "claude", title: `Daily market scan ${today(ctx)}`, idem: `research:${today(ctx)}`, workflow: t.workflow_id, parent: t.id, input: { focus: "trends, competitor posts, formats working this week" } });
    return { output: { enqueued: { funnel, plan, research }, weekly: deps.length > 1 }, calls: [] };
  },

  // Midday: hand approved posts and metric collection to the Claude-side worker (it has Buffer).
  async "cycle.midday"(t, w) {
    const ctx = await w("context") as Ctx;
    const publish = await w("enqueue", { agent: "social", kind: "social.publish_approved", runtime: "claude", title: `Publish approved posts ${today(ctx)}`, idem: `publish:${today(ctx)}`, workflow: t.workflow_id, parent: t.id });
    const metrics = await w("enqueue", { agent: "analytics", kind: "analytics.social", runtime: "claude", title: `Collect post metrics ${today(ctx)}`, idem: `social-metrics:${today(ctx)}`, workflow: t.workflow_id, parent: t.id });
    return { output: { enqueued: { publish, metrics } }, calls: [] };
  },

  // Evening: fresh numbers, a review that turns them into learnings, then the daily report.
  async "cycle.evening"(t, w) {
    const ctx = await w("context") as Ctx;
    const funnel = await w("enqueue", { agent: "analytics", kind: "analytics.funnel", title: "Collect funnel metrics", idem: `funnel:pm:${today(ctx)}`, workflow: t.workflow_id, parent: t.id, priority: 2 }) as string;
    const review = await w("enqueue", { agent: "cmo", kind: "cmo.review", title: `Review ${today(ctx)}`, idem: `review:${today(ctx)}`, workflow: t.workflow_id, parent: t.id, depends: [funnel] }) as string;
    const report = await w("enqueue", { agent: "cmo", kind: "report.daily", title: `Daily report ${today(ctx)}`, idem: `report:${today(ctx)}`, workflow: t.workflow_id, parent: t.id, depends: [review] });
    return { output: { enqueued: { funnel, review, report } }, calls: [] };
  },

  // Real numbers only: computed from the app's own tables. No AI call.
  async "analytics.funnel"(_t, w) {
    const m = await w("collect_metrics") as Record<string, number>;
    return { output: { metrics: m }, calls: [] };
  },
  async "analytics.collect"(t, w, llm) { return handlers["analytics.funnel"](t, w, llm); },

  async "cmo.plan_week"(t, w, llm) {
    const ctx = await w("context") as Ctx;
    const calls: LlmResult[] = [];
    const out = await ask(llm, calls, "AI CMO", ctx,
      `Set this week's marketing strategy for NoExcuse. It is pre-launch or early launch: grow a real audience and a waitlist through organic content, with honest measurement.\n` +
      `Context (real data; empty means not collected yet): ${brief(ctx, ["strategy", "metrics", "insights", "research", "published", "decisions", "integrations", "experiments"])}\n` +
      "Give: a strategy (positioning, audience, 3-4 content pillars, channel priorities limited to channels that are connected or can be worked manually), 3 measurable weekly objectives tied to metrics that exist, and up to 2 experiments with one variable each.",
      obj({
        title: s("string"), positioning: s("string"), audience: s("string"),
        pillars: arr(s("string"), 4), channels: arr(obj({ channel: s("string"), role: s("string"), cadence: s("string") }), 5),
        objectives: arr(obj({ title: s("string"), metric: s("string"), target: s("string"), why: s("string") }), 3),
        experiments: arr(obj({ name: s("string"), hypothesis: s("string"), metric: s("string"), variants: arr(s("string"), 3), min_sample: s("string") }), 2),
      }), 3000);
    const body = `${out.positioning}\n\nAudience: ${out.audience}\nPillars: ${out.pillars.join(" · ")}\nChannels: ${out.channels.map((c: Ctx) => `${c.channel} (${c.role}, ${c.cadence})`).join("; ")}`;
    await w("memory", { kind: "strategy", agent: "cmo", title: out.title, body, data: out, source_task: t.id, replace: true });
    for (const [i, o] of out.objectives.entries()) {
      await w("memory", { kind: "objective", agent: "cmo", title: o.title, body: `${o.metric}: ${o.target}. ${o.why}`, data: o, source_task: t.id, replace: i === 0 });
    }
    for (const e of out.experiments) await w("experiment_insert", e);
    return { output: { strategy: out.title, objectives: out.objectives.length, experiments: out.experiments.length }, calls };
  },

  async "cmo.plan_day"(t, w, llm) {
    const ctx = await w("context") as Ctx;
    const calls: LlmResult[] = [];
    const out = await ask(llm, calls, "AI CMO", ctx,
      `Plan today's work for the department. Context: ${brief(ctx, ["strategy", "objectives", "metrics", "insights", "research", "content_status", "decisions", "integrations"])}\n` +
      "Assign at most 4 tasks. Allowed kinds: content.ideas (Content Creation; give the brief), performance.plan (only once a week at most), community.scan (Community; Claude searches the web for creators/communities), research.topic (Research; a specific question for Claude to research on the web).\n" +
      "Do not assign content.ideas if there are already 3 or more items waiting in idea/script/package/needs_asset/pending_approval. Explain each assignment in one line.",
      obj({
        focus: s("string", "today's single focus"),
        assignments: arr(obj({ kind: s("string", "", { enum: ["content.ideas", "performance.plan", "community.scan", "research.topic"] }), brief: s("string"), why: s("string") }), 4),
      }), 1500);
    const agentOf: Record<string, [string, "server" | "claude"]> = {
      "content.ideas": ["content", "server"], "performance.plan": ["performance", "server"],
      "community.scan": ["community", "claude"], "research.topic": ["research", "claude"],
    };
    const ids: string[] = [];
    for (const [i, a] of out.assignments.entries()) {
      const [agent, runtime] = agentOf[a.kind];
      ids.push(await w("enqueue", { agent, kind: a.kind, runtime, title: a.brief.slice(0, 120), input: { brief: a.brief, why: a.why },
        idem: `plan:${today(ctx)}:${a.kind}:${i}`, workflow: t.workflow_id, parent: t.id }) as string);
    }
    await w("memory", { kind: "decision", agent: "cmo", title: `Focus ${today(ctx)}: ${out.focus}`.slice(0, 200), body: out.assignments.map((a: Ctx) => `• ${a.kind}: ${a.brief} — ${a.why}`).join("\n"), data: out, source_task: t.id });
    return { output: { focus: out.focus, tasks: ids }, calls };
  },

  async "content.ideas"(t, w, llm) {
    const ctx = await w("context") as Ctx;
    const calls: LlmResult[] = [];
    const out = await ask(llm, calls, "Content Creation lead", ctx,
      `Brief: ${JSON.stringify(t.input.brief ?? "Ideas for this week's pillars")}\nContext: ${brief(ctx, ["strategy", "objectives", "insights", "research", "published", "recent_hooks", "integrations"])}\n` +
      `Platforms we can actually publish to: ${publishable(ctx).join(", ")}. Use those for at least 4 of the 5 ideas; reddit only as a manual, value-first post.\n` +
      "Give 5 distinct content ideas. Never repeat or lightly reword a hook in recent_hooks. Each idea must be makeable with real app screens, typography or filmed real-life moments; no fake UI, no fake testimonials.",
      obj({ ideas: arr(IDEA, 5) }), 2500);
    const inserted = await w("content_insert", { items: out.ideas, workflow: t.workflow_id, source_task: t.id }) as Array<{ id: string; hook: string; score: number }>;
    // Take the strongest two forward; the rest stay in the backlog as ideas.
    const picks = [...inserted].sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, 2);
    for (const p of picks) {
      await w("content_update", { id: p.id, status: "selected" });
      await w("enqueue", { agent: "content", kind: "content.script", title: `Script: ${p.hook}`.slice(0, 120), input: { content_id: p.id }, idem: `script:${p.id}`, workflow: t.workflow_id, parent: t.id });
    }
    return { output: { created: inserted.length, duplicates_skipped: out.ideas.length - inserted.length, selected: picks.map((p) => p.id) }, calls };
  },

  async "content.script"(t, w, llm) {
    const ctx = await w("context") as Ctx;
    const item = await w("content_get", { id: t.input.content_id }) as Ctx;
    if (!item) throw new Fatal("content item not found");
    const calls: LlmResult[] = [];
    const out = await ask(llm, calls, "Content Creation lead (scriptwriter)", ctx,
      `Write the script for this content item: ${JSON.stringify(item)}\nRules: hook in the first 2 seconds; the on-ramp continues the hook; show a real feature; end on one CTA. On-screen text readable on a phone. Caption: line 1 carries the post; max 3 short paragraphs; up to 4 specific hashtags.`,
      obj({
        concept: s("string"),
        beats: arr(obj({ t: s("string", "time range, e.g. 0-2s"), visual: s("string"), on_screen: s("string"), voice: s("string"), feature: s("string") }), 10),
        caption: s("string"), length_seconds: s("integer", "", { minimum: 5, maximum: 90 }),
      }), 2500);
    await w("content_update", { id: item.id, concept: out.concept, script: { beats: out.beats, length_seconds: out.length_seconds }, caption: out.caption, status: "script" });
    await w("enqueue", { agent: "creative", kind: "creative.package", title: `Production package: ${item.hook}`.slice(0, 120), input: { content_id: item.id }, idem: `package:${item.id}`, workflow: t.workflow_id, parent: t.id });
    return { output: { content_id: item.id, beats: out.beats.length }, calls };
  },

  async "creative.package"(t, w, llm) {
    const ctx = await w("context") as Ctx;
    const item = await w("content_get", { id: t.input.content_id }) as Ctx;
    if (!item) throw new Fatal("content item not found");
    const calls: LlmResult[] = [];
    const out = await ask(llm, calls, "Video & Creative director", ctx,
      `Turn this scripted item into a production package an editor can execute: ${JSON.stringify(item)}\n` +
      "Look: black and white, minimalist, cinematic typography. Use only real NoExcuse app screens (name the screen) or filmed real-life shots; no AI-generated people. Give storyboard shots, the voice-over script, subtitles as SRT text, edit notes, and the exact assets needed.",
      obj({
        format: s("string", "aspect and length, e.g. 9:16 · 20s"),
        shots: arr(obj({ n: s("integer"), seconds: s("number"), framing: s("string"), content: s("string"), source: s("string", "app screen name, typography, or filmed shot") }), 12),
        voiceover: s("string"), subtitles_srt: s("string"), edit_notes: s("string"),
        assets_needed: arr(s("string"), 10), music: s("string", "licence-safe direction, no copyrighted songs"),
      }), 3500);
    const hasAsset = Array.isArray(item.assets) && item.assets.length > 0;
    await w("content_update", { id: item.id, package: out, status: hasAsset ? "package" : "needs_asset" });
    // The render runs where the renderer is: the Claude-side creative worker (Lemo Opuscar, real app screens).
    const render = hasAsset ? null : await w("enqueue", { agent: "creative", kind: "creative.render", runtime: "claude", title: `Render: ${item.hook}`.slice(0, 120), input: { content_id: item.id }, idem: `render:${item.id}`, workflow: t.workflow_id, parent: t.id });
    const prepare = hasAsset ? await w("enqueue", { agent: "social", kind: "social.prepare", title: `Prepare post: ${item.hook}`.slice(0, 120), input: { content_id: item.id }, idem: `prepare:${item.id}`, workflow: t.workflow_id, parent: t.id }) : null;
    return { output: { content_id: item.id, shots: out.shots.length, next: render ? "render (Claude)" : "prepare" }, calls };
  },

  async "social.prepare"(t, w, llm) {
    const ctx = await w("context") as Ctx;
    const item = await w("content_get", { id: t.input.content_id }) as Ctx;
    if (!item) throw new Fatal("content item not found");
    const asset = (item.assets ?? []).at(-1);
    if (!asset?.url) {
      await w("content_update", { id: item.id, status: "needs_asset" });
      return { output: { content_id: item.id, waiting_for: "a real video or image asset" }, calls: [] };
    }
    const connected = Object.entries(ctx.integrations ?? {}).filter(([k, v]) => k.startsWith("buffer_") && v === "connected").map(([k]) => k.slice(7));
    const platform = item.platform === "multi" ? (connected[0] ?? "instagram") : item.platform;
    const calls: LlmResult[] = [];
    const out = await ask(llm, calls, "Social Media Manager", ctx,
      `Prepare the final ${platform} post for: ${JSON.stringify({ hook: item.hook, caption: item.caption, cta: item.cta, format: item.format, audience: item.audience })}\n` +
      `Respect ${platform}'s norms and limits (Instagram caption ≤ 2200 chars, ≤ 5 hashtags; TikTok ≤ 2200; X ≤ 280). Suggest a posting time in ${ctx.timezone} on the next 3 days, and one first comment if useful (no engagement bait).`,
      obj({ caption: s("string"), hashtags: arr(s("string"), 5), post_time_local: s("string", "YYYY-MM-DD HH:MM"), first_comment: s("string"), checks: arr(s("string", "what you verified against the brand rules"), 5) }), 1500);
    const caption = [out.caption.trim(), out.hashtags.length ? out.hashtags.map((h: string) => (h.startsWith("#") ? h : `#${h}`)).join(" ") : ""].filter(Boolean).join("\n\n");
    await w("content_update", { id: item.id, caption });
    const payload = { content_id: item.id, platform, channel: `buffer_${platform}`, caption, asset, first_comment: out.first_comment || null, suggested_time_local: out.post_time_local };
    const approval = await w("request_approval", { level: 2, action: "publish", summary: `Publish on ${platform}: ${item.hook}`.slice(0, 200), target_type: "content_item", target: item.id, payload, agent: "social" });
    return { output: { content_id: item.id, approval, platform }, calls };
  },

  async "community.draft"(t, w, llm) {
    const ctx = await w("context") as Ctx;
    const o = await w("opportunity_get", { id: t.input.opportunity_id }) as Ctx;
    if (!o) throw new Fatal("opportunity not found");
    const calls: LlmResult[] = [];
    const out = await ask(llm, calls, "Community & Growth lead", ctx,
      `Draft ONE personal, specific note to this ${o.kind}: ${JSON.stringify(o)}\nReference something real about them from the data given (do not invent). Offer something useful, ask one clear question, no pressure, under 90 words. If the data is too thin for a personal note, say so in "blocked".`,
      obj({ channel: s("string", "where to send: email, DM, comment, form"), subject: s("string"), message: s("string"), blocked: s("string", "empty if fine") }), 1000);
    if (out.blocked) {
      await w("opportunity_update", { id: o.id, draft: out, status: "shortlisted" });
      return { output: { opportunity: o.id, blocked: out.blocked }, calls };
    }
    await w("opportunity_update", { id: o.id, draft: out, status: "draft_ready" });
    const approval = await w("request_approval", { level: 2, action: o.kind === "creator" || o.kind === "partnership" ? "contact_creator" : "reply",
      summary: `Contact ${o.name} via ${out.channel}`.slice(0, 200), target_type: "opportunity", target: o.id,
      payload: { opportunity_id: o.id, name: o.name, url: o.url, platform: o.platform, channel: out.channel, subject: out.subject, message: out.message }, agent: "community" });
    return { output: { opportunity: o.id, approval }, calls };
  },

  async "performance.plan"(t, w, llm) {
    const ctx = await w("context") as Ctx;
    const calls: LlmResult[] = [];
    const out = await ask(llm, calls, "Performance Marketing lead", ctx,
      `Brief: ${JSON.stringify(t.input.brief ?? "Paid readiness review")}\nContext: ${brief(ctx, ["strategy", "objectives", "metrics", "published", "insights"])}\n` +
      "Recommend whether paid acquisition makes sense yet, based only on the real data. If yes, give a small test: platform, audience, 3 ad variations built from published organic winners, daily budget in EUR, duration, stop rule. If data is insufficient, say what must be true first. You never launch or spend.",
      obj({
        ready: s("boolean"), reasoning: s("string"), prerequisites: arr(s("string"), 5),
        test: obj({ platform: s("string"), audience: s("string"), variations: arr(s("string"), 3), daily_budget_eur: s("number"), days: s("integer"), stop_rule: s("string") }, []),
      }), 2000);
    await w("memory", { kind: "insight", agent: "performance", title: `Paid readiness ${today(ctx)}: ${out.ready ? "test recommended" : "not yet"}`, body: `${out.reasoning}\n\nFirst: ${out.prerequisites.join("; ")}`, data: out, source_task: t.id });
    let approval = null;
    if (out.ready && out.test?.daily_budget_eur > 0 && out.test?.days > 0) {
      // Level 3: a person decides and a person executes. Agents can only ask.
      approval = await w("request_approval", { level: 3, action: "spend", summary: `Paid test on ${out.test.platform}: €${out.test.daily_budget_eur}/day × ${out.test.days} days`, target_type: "campaign", target: null, payload: out.test, agent: "performance" });
    }
    return { output: { ready: out.ready, approval }, calls };
  },

  async "cmo.review"(t, w, llm) {
    const ctx = await w("context") as Ctx;
    const calls: LlmResult[] = [];
    const out = await ask(llm, calls, "AI CMO", ctx,
      `Evening review. Compare today's real numbers with the objectives and earlier days. Context: ${brief(ctx, ["objectives", "metrics", "content_status", "published", "decisions", "experiments", "insights"])}\n` +
      "Give up to 3 insights (each grounded in a number or a decision in the context, or say the data is missing) and up to 3 learnings that should change future work.",
      obj({ insights: arr(obj({ title: s("string"), evidence: s("string") }), 3), learnings: arr(obj({ title: s("string"), change: s("string") }), 3) }), 1500);
    for (const i of out.insights) await w("memory", { kind: "insight", agent: "cmo", title: i.title, body: i.evidence, source_task: t.id });
    for (const l of out.learnings) await w("memory", { kind: "learning", agent: "cmo", title: l.title, body: l.change, source_task: t.id });
    return { output: { insights: out.insights.length, learnings: out.learnings.length }, calls };
  },

  async "report.daily"(t, w, llm) {
    const ctx = await w("context") as Ctx;
    const calls: LlmResult[] = [];
    const out = await ask(llm, calls, "AI CMO", ctx,
      `Write today's report for the founder. Context: ${brief(ctx, ["objectives", "metrics", "content_status", "published", "decisions", "insights", "experiments", "integrations"])}\n` +
      "Sections: What happened (only things in the context), Numbers (real metrics; say 'not collected' where missing), Waiting for you (approvals, assets), Tomorrow. Markdown, under 250 words.",
      obj({ title: s("string"), markdown: s("string") }), 1500);
    await w("memory", { kind: "report", agent: "cmo", title: out.title, body: out.markdown, source_task: t.id });
    return { output: { title: out.title }, calls };
  },

  // A person's decision becomes memory. No AI call needed.
  async "cmo.note_decision"(t, w) {
    const i = t.input as Record<string, string | null>;
    if (i.decision === "rejected" || i.note) {
      await w("memory", { kind: "learning", agent: "cmo", title: `${i.decision === "rejected" ? "Rejected" : "Approved with note"}: ${i.summary}`.slice(0, 200), body: i.note || "No reason given.", data: i, source_task: t.id });
    }
    return { output: { recorded: i.decision === "rejected" || !!i.note }, calls: [] };
  },
};

/** An error that retrying cannot fix. */
export class Fatal extends Error {}

export function handlerFor(kind: string): Handler | undefined { return handlers[kind]; }
export const SERVER_KINDS = Object.keys(handlers);

/** Cost accounting across several model calls in one task. Thinking tokens are billed as output. */
export function sumUsage(calls: LlmResult[]) {
  return calls.reduce((acc, c) => ({
    model: c.model, in: acc.in + (c.usage.input ?? 0), out: acc.out + (c.usage.output ?? 0) + (c.usage.thinking ?? 0), latency: acc.latency + c.latencyMs,
  }), { model: null as string | null, in: 0, out: 0, latency: 0 });
}

export async function runTask(t: Task, w: Worker, llm: Llm = (r) => llmCall(r, { maxAttempts: 2, timeoutMs: 35_000 })) {
  const h = handlerFor(t.kind);
  if (!h) throw new Fatal(`no server handler for ${t.kind}`);
  return await h(t, w, llm);
}
