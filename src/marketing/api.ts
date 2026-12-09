// Marketing Command Center data layer. Every call is an admin-only RPC (the server refuses anyone else),
// so nothing here can reach the engine's tables directly. Demo mode has no engine: calls fail with a clear message.
import { config } from '@/lib/config';
import { ApiError, supabase } from '@/lib/supabase';

export type TaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'blocked';

export interface MktAgent {
  id: string; name: string; role: string; runtime: 'server' | 'claude' | 'both'; max_level: 1 | 2 | 3;
  status: 'active' | 'paused'; cap_eur: number; cost_today_eur: number; last_run_at: string | null; last_status: string | null;
  current: { id: string; title: string; kind: string; since: string } | null; queued: number; done_7d: number; failed_7d: number;
}
export interface MktTask {
  id: string; agent_id: string; kind: string; runtime: 'server' | 'claude'; title: string; status: TaskStatus;
  priority: number; attempts: number; max_attempts: number; error: string | null; output: unknown; created_at: string;
  started_at: string | null; finished_at: string | null; run_after: string; created_by: string; input_keys?: string[] | null;
  runs?: MktRun[]; children?: { id: string; title: string; agent: string; status: TaskStatus }[]; input?: unknown;
}
export interface MktRun { id: number; task_id: string; agent_id: string; worker: string; status: 'ok' | 'error' | 'skipped'; model: string | null; input_tokens: number | null; output_tokens: number | null; cost_usd: number; latency_ms: number | null; note: string | null; created_at: string }
export interface MktMemory { id: number; kind: string; agent_id: string | null; title: string; body: string; data: Record<string, unknown>; active: boolean; created_at: string }
export interface MktContent {
  id: string; pillar: string; platform: string; format: string; audience: string; hook: string; objective: string; cta: string;
  success_metric: string; concept: string | null; caption: string | null; status: string; scheduled_for: string | null;
  published_at: string | null; platform_post_id: string | null; platform_url: string | null; metrics: Record<string, number>;
  script: { beats: { t: string; visual: string; on_screen: string; voice: string; feature: string }[]; length_seconds: number } | null;
  package: { format: string; shots: { n: number; seconds: number; framing: string; content: string; source: string }[]; voiceover: string; subtitles_srt: string; edit_notes: string; assets_needed: string[]; music: string } | null;
  assets: { type: string; url: string; source?: string }[]; approval_id: string | null; created_at: string; updated_at: string;
}
export interface MktApproval {
  id: string; level: 2 | 3; action: string; summary: string; target_type: string; target_id: string | null;
  payload: Record<string, unknown>; requested_by: string; status: string; note: string | null; created_at: string;
  decided_at: string | null; expires_at: string; executed_at: string | null; execution_ref: string | null;
}
export interface MktOpportunity { id: string; kind: string; name: string; platform: string | null; url: string | null; audience: string | null; size_hint: string | null; fit_score: number | null; why: string | null; status: string; draft: { channel?: string; subject?: string; message?: string; blocked?: string } | null; updated_at: string }
export interface MktIntegration { id: string; name: string; purpose: string; status: 'connected' | 'not_connected' | 'needs_setup' | 'error'; detail: string | null; checked_at: string | null; checked_by: string | null }
export interface MktMetricPoint { day: string; source: string; metric: string; value: number }
export interface MktOverview {
  emergency_stop: boolean; cost_today_eur: number; cost_cap_eur: number;
  tasks: Partial<Record<TaskStatus, number>> | null; approvals_pending: number; content: Record<string, number> | null;
  published_total: number; opportunities_open: number; metrics_today: Record<string, number> | null; metrics_14d: MktMetricPoint[] | null;
  strategy: { title: string; body: string; data: Record<string, unknown>; at: string } | null;
  objectives: { title: string; body: string; data: Record<string, unknown>; at: string }[];
  last_report: { title: string; body: string; at: string } | null;
  experiments: { id: string; name: string; hypothesis: string; metric: string; status: string; variants: string[]; min_sample: string }[];
}
export interface MktActivity {
  audit: { id: number; actor: string; action: string; ref: string | null; detail: Record<string, unknown>; at: string }[];
  runs: MktRun[]; cost_7d: { day: string; agent: string; usd: number }[];
}
export type MktSettings = Record<string, { value: unknown; description: string }>;

/** Workflows a person can start by hand (the server keeps the same list). */
export const STARTABLE = ['cycle.morning', 'cycle.evening', 'content.ideas', 'report.daily', 'analytics.collect', 'cmo.plan_week', 'performance.plan', 'research.topic', 'community.scan'] as const;
export type Startable = (typeof STARTABLE)[number];

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  if (config.demo) throw new ApiError('demo', 'Demo mode: the marketing engine needs a signed-in admin account.', 403);
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new ApiError(error.code ?? 'rpc', error.message, error.code === '42501' ? 403 : 400);
  return data as T;
}

export const mkt = {
  overview: () => rpc<MktOverview>('mkt_overview'),
  agents: () => rpc<MktAgent[]>('mkt_agents'),
  tasks: (status?: TaskStatus) => rpc<MktTask[]>('mkt_tasks', { p_limit: 120, p_status: status ?? null }),
  task: (id: string) => rpc<MktTask>('mkt_task', { p_id: id }),
  activity: () => rpc<MktActivity>('mkt_activity', { p_limit: 120 }),
  content: (status?: string) => rpc<MktContent[]>('mkt_content', { p_status: status ?? null }),
  approvals: (status: string | null = 'pending') => rpc<MktApproval[]>('mkt_approvals', { p_status: status }),
  decide: (id: string, decision: 'approved' | 'rejected', note?: string) => rpc<void>('mkt_decide', { p_approval: id, p_decision: decision, p_note: note ?? null }),
  setAgent: (id: string, status: 'active' | 'paused') => rpc<void>('mkt_set_agent', { p_agent: id, p_status: status }),
  emergencyStop: (on: boolean) => rpc<void>('mkt_emergency_stop', { p_on: on }),
  settings: () => rpc<MktSettings>('mkt_settings'),
  setSetting: (key: string, value: unknown) => rpc<void>('mkt_set_setting', { p_key: key, p_value: value }),
  start: (kind: Startable, input: Record<string, unknown> = {}) => rpc<string>('mkt_start', { p_kind: kind, p_input: input }),
  cancelTask: (id: string) => rpc<void>('mkt_cancel_task', { p_task: id }),
  retryTask: (id: string) => rpc<void>('mkt_retry_task', { p_task: id }),
  memory: (kind?: string) => rpc<MktMemory[]>('mkt_memory', { p_kind: kind ?? null, p_limit: 80 }),
  growth: () => rpc<MktOpportunity[]>('mkt_growth'),
  setOpportunity: (id: string, status: 'shortlisted' | 'dismissed' | 'replied' | 'partner' | 'declined') => rpc<void>('mkt_set_opportunity', { p_id: id, p_status: status }),
  integrations: () => rpc<MktIntegration[]>('mkt_integrations'),
  attachAsset: (item: string, url: string, type: 'video' | 'image') => rpc<void>('mkt_attach_asset', { p_item: item, p_url: url, p_type: type }),
};
