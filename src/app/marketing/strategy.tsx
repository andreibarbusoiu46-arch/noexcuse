import { useState } from 'react';
import { View } from 'react-native';
import { BackHeader } from '@/components/BackHeader';
import { SectionHeader, Segmented } from '@/components/Blocks';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { LoadingPanel, MessagePanel } from '@/components/StatePanel';
import { T } from '@/components/Text';
import { errorText } from '@/lib/errors';
import { useLoad } from '@/lib/hooks';
import { mkt } from '@/marketing/api';
import { Body, StatusBadge, useAction, when } from '@/marketing/ui';

type Kind = 'insight' | 'learning' | 'decision' | 'research' | 'report';
const KINDS: { key: Kind; label: string }[] = [
  { key: 'insight', label: 'Insights' }, { key: 'learning', label: 'Learnings' }, { key: 'decision', label: 'Plans' },
  { key: 'research', label: 'Research' }, { key: 'report', label: 'Reports' },
];

/** The CMO's strategy, objectives and experiments, and the department's memory. */
export default function Strategy() {
  const o = useLoad(() => mkt.overview(), []);
  const [kind, setKind] = useState<Kind>('insight');
  const mem = useLoad(() => mkt.memory(kind), [kind]);
  const { busy, run } = useAction();
  const d = o.data;

  return (
    <Screen refreshing={o.refreshing || mem.refreshing} onRefresh={() => { o.reload(); mem.reload(); }}>
      <BackHeader overline="Marketing" title="Strategy" />
      {o.loading && !d ? <LoadingPanel label="Loading strategy" /> : o.error && !d ? (
        <MessagePanel kind="error" icon="Alert" title="Could not load the strategy" body={errorText(o.error)} action="Try again" onAction={() => o.reload()} />
      ) : d ? (
        <>
          {d.strategy ? (
            <Card style={{ gap: 8 }}>
              <T variant="overline" tone="tertiary">This week · {when(d.strategy.at)}</T>
              <T variant="h3">{d.strategy.title}</T>
              <Body text={d.strategy.body} lines={12} />
            </Card>
          ) : (
            <MessagePanel kind="empty" icon="Target" title="No strategy yet" body="The CMO writes one on the first morning cycle and refreshes it every Monday." />
          )}
          <Button kind="glass" icon="Retry" label="Rewrite the strategy now" loading={busy === 'week'}
            onPress={() => run('week', () => mkt.start('cmo.plan_week'), () => o.reload({ silent: true }))} />

          <SectionHeader title="Objectives" />
          {d.objectives.length ? d.objectives.map((x) => (
            <Card key={x.title + x.at} style={{ gap: 4 }}>
              <T variant="bodyStrong">{x.title}</T>
              <T variant="bodySmall" tone="secondary">{x.body}</T>
            </Card>
          )) : <Card><T variant="bodySmall" tone="tertiary">No objectives yet.</T></Card>}

          <SectionHeader title="Experiments" />
          {d.experiments.length ? d.experiments.map((e) => (
            <Card key={e.id} style={{ gap: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <T variant="bodyStrong" style={{ flex: 1 }}>{e.name}</T>
                <StatusBadge status={e.status} />
              </View>
              <T variant="bodySmall" tone="secondary">{e.hypothesis}</T>
              <T variant="caption" tone="tertiary">Metric: {e.metric} · variants: {(e.variants ?? []).join(' / ')} · minimum: {e.min_sample}</T>
            </Card>
          )) : <Card><T variant="bodySmall" tone="tertiary">No experiments planned.</T></Card>}

          <SectionHeader title="Memory" />
          <Segmented<Kind> value={kind} options={KINDS} onChange={setKind} />
          {mem.loading && !mem.data ? <LoadingPanel label="Loading memory" rows={2} /> : (mem.data ?? []).length ? (mem.data ?? []).map((m) => (
            <Card key={m.id} style={{ gap: 6 }}>
              <T variant="bodyStrong">{m.title}</T>
              <Body text={m.body} lines={kind === 'report' ? 14 : 5} />
              <T variant="caption" tone="tertiary">{m.agent_id ?? 'system'} · {when(m.created_at)}{m.active ? '' : ' · replaced'}</T>
            </Card>
          )) : <Card><T variant="bodySmall" tone="tertiary">Nothing recorded here yet.</T></Card>}
        </>
      ) : null}
    </Screen>
  );
}
