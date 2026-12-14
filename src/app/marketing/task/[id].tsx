import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { BackHeader } from '@/components/BackHeader';
import { SectionHeader } from '@/components/Blocks';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { LoadingPanel, MessagePanel } from '@/components/StatePanel';
import { T } from '@/components/Text';
import { errorText } from '@/lib/errors';
import { useLoad } from '@/lib/hooks';
import { mkt } from '@/marketing/api';
import { Line, List, Pre, StatusBadge, usd, useAction, when } from '@/marketing/ui';

/** One task: input, output, every attempt, follow-up work, and retry / cancel. */
export default function TaskDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useLoad(() => mkt.task(String(id)), [id]);
  const { busy, run } = useAction();
  const t = q.data;

  return (
    <Screen refreshing={q.refreshing} onRefresh={() => q.reload()}>
      <BackHeader overline="Task" title={t?.kind ?? 'Task'} />
      {q.loading && !t ? <LoadingPanel label="Loading task" /> : q.error && !t ? (
        <MessagePanel kind="error" icon="Alert" title="Could not load the task" body={errorText(q.error)} action="Try again" onAction={() => q.reload()} />
      ) : t ? (
        <>
          <Card style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <T variant="bodyStrong" style={{ flex: 1 }}>{t.title}</T>
              <StatusBadge status={t.status} />
            </View>
            <T variant="caption" tone="tertiary">{t.agent_id} · {t.runtime === 'claude' ? 'runs in Claude' : 'runs on the server'} · priority {t.priority} · attempt {t.attempts}/{t.max_attempts}</T>
            <T variant="caption" tone="tertiary">Created {when(t.created_at)} by {t.created_by}{t.finished_at ? ` · finished ${when(t.finished_at)}` : t.status === 'queued' ? ` · runs after ${when(t.run_after)}` : ''}</T>
            {t.error ? <T variant="caption" tone="danger">{t.error}</T> : null}
          </Card>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {['failed', 'blocked'].includes(t.status) ? <Button kind="glass" icon="Retry" label="Retry" style={{ flex: 1 }} loading={busy === 'retry'} onPress={() => run('retry', () => mkt.retryTask(t.id), () => q.reload({ silent: true }))} /> : null}
            {['queued', 'blocked', 'failed'].includes(t.status) ? <Button kind="ghost" label="Cancel" style={{ flex: 1 }} loading={busy === 'cancel'} onPress={() => run('cancel', () => mkt.cancelTask(t.id), () => q.reload({ silent: true }))} /> : null}
          </View>
          <SectionHeader title="Input" />
          <Card><Pre value={t.input ?? {}} /></Card>
          <SectionHeader title="Output" />
          <Card><Pre value={t.output ?? (t.status === 'done' ? {} : 'Not finished yet.')} /></Card>
          <SectionHeader title="Attempts" />
          <List items={t.runs ?? []} keyOf={(r) => r.id} empty="Not run yet."
            render={(r) => <Line left={`${r.status} · ${r.worker}`} right={usd(Number(r.cost_usd))} sub={`${r.model ?? 'no AI call'} · ${r.input_tokens ?? 0}/${r.output_tokens ?? 0} tokens · ${when(r.created_at)}${r.note ? ` · ${r.note}` : ''}`} />} />
          <SectionHeader title="Handed on to" />
          <List items={t.children ?? []} keyOf={(c) => c.id} empty="No follow-up tasks."
            render={(c) => <Line left={c.title} sub={c.agent} badge={c.status} onPress={() => router.push(`/marketing/task/${c.id}`)} />} />
        </>
      ) : null}
    </Screen>
  );
}
