import { router } from 'expo-router';
import { View } from 'react-native';
import { BackHeader } from '@/components/BackHeader';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { LoadingPanel, MessagePanel } from '@/components/StatePanel';
import { T } from '@/components/Text';
import { errorText } from '@/lib/errors';
import { useLoad } from '@/lib/hooks';
import { mkt } from '@/marketing/api';
import { eur, StatusBadge, useAction, when } from '@/marketing/ui';

const RUNTIME = { server: 'Runs on the server (Gemini)', claude: 'Runs in Claude (web, Buffer, renders)', both: 'Server + Claude' } as const;
const LEVEL = { 1: 'Level 1 · works on its own', 2: 'Level 2 · external actions need approval', 3: 'Level 3 · can only request spend / config' } as const;

/** The eight agents: what each is doing now, what it costs today, and a real pause / resume. */
export default function Agents() {
  const q = useLoad(() => mkt.agents(), []);
  const { busy, run } = useAction();

  return (
    <Screen refreshing={q.refreshing} onRefresh={() => q.reload()}>
      <BackHeader overline="Marketing" title="AI agents" />
      {q.loading && !q.data ? <LoadingPanel label="Loading agents" /> : q.error && !q.data ? (
        <MessagePanel kind="error" icon="Alert" title="Could not load agents" body={errorText(q.error)} action="Try again" onAction={() => q.reload()} />
      ) : (q.data ?? []).map((a) => (
        <Card key={a.id} style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <T variant="bodyStrong" style={{ flex: 1 }}>{a.name}</T>
            <StatusBadge status={a.current ? 'running' : a.status} />
          </View>
          <T variant="caption" tone="secondary">{a.role}</T>
          <T variant="caption" tone="tertiary">{RUNTIME[a.runtime]} · {LEVEL[a.max_level]}</T>
          {a.current ? (
            <Card padding={12} tone="ai" style={{ gap: 2 }}>
              <T variant="caption" tone="tertiary">Working on · since {when(a.current.since)}</T>
              <T variant="bodySmall" onPress={() => router.push(`/marketing/task/${a.current!.id}`)}>{a.current.title}</T>
            </Card>
          ) : null}
          <T variant="caption" tone="tertiary">
            {a.queued} queued · {a.done_7d} done / {a.failed_7d} failed in 7 days · last run {when(a.last_run_at)}{a.last_status ? ` (${a.last_status})` : ''}
          </T>
          <T variant="caption" tone="tertiary">AI cost today {eur(a.cost_today_eur)} of {eur(a.cap_eur)} daily cap</T>
          <Button kind={a.status === 'active' ? 'ghost' : 'glass'} icon={a.status === 'active' ? 'Minus' : 'Retry'} label={a.status === 'active' ? 'Pause agent' : 'Resume agent'}
            loading={busy === a.id} onPress={() => run(a.id, () => mkt.setAgent(a.id, a.status === 'active' ? 'paused' : 'active'), () => q.reload({ silent: true }))} />
        </Card>
      ))}
      <T variant="caption" tone="tertiary">A paused agent gets no new work. Its queued tasks wait; nothing is lost.</T>
    </Screen>
  );
}
