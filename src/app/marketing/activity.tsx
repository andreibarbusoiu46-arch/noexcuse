import { router } from 'expo-router';
import { useState } from 'react';
import { BackHeader } from '@/components/BackHeader';
import { SectionHeader, Segmented } from '@/components/Blocks';
import { Screen } from '@/components/Screen';
import { LoadingPanel, MessagePanel } from '@/components/StatePanel';
import { T } from '@/components/Text';
import { errorText } from '@/lib/errors';
import { useLoad } from '@/lib/hooks';
import { mkt, type TaskStatus } from '@/marketing/api';
import { Line, List, usd, when } from '@/marketing/ui';

type Tab = 'tasks' | 'log' | 'cost';
type Filter = 'all' | TaskStatus;

/** Everything the agents did: tasks, the audit log, every model run and what it cost. */
export default function Activity() {
  const [tab, setTab] = useState<Tab>('tasks');
  const [filter, setFilter] = useState<Filter>('all');
  const tasks = useLoad(() => mkt.tasks(filter === 'all' ? undefined : filter), [filter]);
  const act = useLoad(() => mkt.activity(), []);

  const byDay = new Map<string, number>();
  for (const c of act.data?.cost_7d ?? []) byDay.set(c.day, (byDay.get(c.day) ?? 0) + Number(c.usd));

  return (
    <Screen refreshing={tasks.refreshing || act.refreshing} onRefresh={() => { tasks.reload(); act.reload(); }}>
      <BackHeader overline="Marketing" title="Agent activity" />
      <Segmented<Tab> value={tab} onChange={setTab} options={[{ key: 'tasks', label: 'Tasks' }, { key: 'log', label: 'Audit log' }, { key: 'cost', label: 'AI cost' }]} />
      {tab === 'tasks' ? (
        <>
          <Segmented<Filter> value={filter} onChange={setFilter} options={[{ key: 'all', label: 'All' }, { key: 'queued', label: 'Queued' }, { key: 'running', label: 'Running' }, { key: 'failed', label: 'Failed' }, { key: 'done', label: 'Done' }]} />
          {tasks.loading && !tasks.data ? <LoadingPanel label="Loading tasks" /> : tasks.error && !tasks.data ? (
            <MessagePanel kind="error" icon="Alert" title="Could not load tasks" body={errorText(tasks.error)} action="Try again" onAction={() => tasks.reload()} />
          ) : (
            <List items={tasks.data ?? []} keyOf={(t) => t.id} empty="No tasks here."
              render={(t) => (
                <Line left={t.title} badge={t.status} onPress={() => router.push(`/marketing/task/${t.id}`)}
                  sub={`${t.agent_id} · ${t.kind}${t.runtime === 'claude' ? ' · Claude' : ''} · ${when(t.created_at)}${t.attempts > 1 ? ` · attempt ${t.attempts}/${t.max_attempts}` : ''}${t.error ? ` · ${t.error}` : ''}`} />
              )} />
          )}
        </>
      ) : tab === 'log' ? (
        act.loading && !act.data ? <LoadingPanel label="Loading the log" /> : (
          <List items={act.data?.audit ?? []} keyOf={(a) => a.id} empty="Nothing logged yet."
            render={(a) => <Line left={a.action.replace(/_/g, ' ')} sub={`${a.actor} · ${when(a.at)}${Object.keys(a.detail ?? {}).length ? ` · ${JSON.stringify(a.detail)}` : ''}`} />} />
        )
      ) : (
        act.loading && !act.data ? <LoadingPanel label="Loading costs" /> : (
          <>
            <SectionHeader title="Per day (7 days)" />
            <List items={[...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0]))} keyOf={([d]) => d} empty="No AI spend yet."
              render={([d, v]) => <Line left={d} right={usd(v)} />} />
            <SectionHeader title="Per agent per day" />
            <List items={act.data?.cost_7d ?? []} keyOf={(c) => `${c.day}-${c.agent}`} render={(c) => <Line left={c.agent} sub={c.day} right={usd(Number(c.usd))} />} />
            <SectionHeader title="Recent model runs" />
            <List items={act.data?.runs ?? []} keyOf={(r) => r.id}
              render={(r) => <Line left={`${r.agent_id} · ${r.status}`} badge={r.status === 'ok' ? undefined : 'error'} right={usd(Number(r.cost_usd))}
                sub={`${r.model ?? 'no AI call'} · ${r.input_tokens ?? 0} in / ${r.output_tokens ?? 0} out · ${r.latency_ms ?? 0} ms · ${when(r.created_at)}${r.note ? ` · ${r.note}` : ''}`} />} />
            <T variant="caption" tone="tertiary">Costs use the model prices in ai_pricing (USD). The daily cap is enforced in EUR before any task starts.</T>
          </>
        )
      )}
    </Screen>
  );
}
