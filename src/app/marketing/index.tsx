import { router } from 'expo-router';
import { View } from 'react-native';
import { BackHeader } from '@/components/BackHeader';
import { SectionHeader } from '@/components/Blocks';
import { Button } from '@/components/Button';
import { Card, Divider } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { LoadingPanel, MessagePanel } from '@/components/StatePanel';
import { T } from '@/components/Text';
import { confirmDestructive } from '@/lib/dialog';
import { errorText } from '@/lib/errors';
import { useLoad } from '@/lib/hooks';
import { mkt, type Startable } from '@/marketing/api';
import { Body, eur, NavRow, Stat, useAction, when } from '@/marketing/ui';

const QUICK: { kind: Startable; label: string }[] = [
  { kind: 'cycle.morning', label: 'Run morning cycle' },
  { kind: 'content.ideas', label: 'New content ideas' },
  { kind: 'cycle.evening', label: 'Run evening review' },
  { kind: 'analytics.collect', label: 'Collect metrics now' },
];

/** Overview: what the department is doing, what it costs, what waits for you, and the kill switch. */
export default function MarketingOverview() {
  const q = useLoad(() => mkt.overview(), []);
  const { busy, run } = useAction();
  const d = q.data;

  const toggleStop = async () => {
    if (!d) return;
    if (!d.emergency_stop) {
      const ok = await confirmDestructive('Stop all agents?', 'No task starts and no external action can begin until you turn this off. Running tasks are released back to the queue.', 'Stop everything');
      if (!ok) return;
    }
    await run('stop', () => mkt.emergencyStop(!d.emergency_stop), () => q.reload({ silent: true }));
  };

  const tasks = d?.tasks ?? {};
  const content = d?.content ?? {};
  const m = d?.metrics_today ?? {};
  const waitingAssets = content.needs_asset ?? 0;

  return (
    <Screen refreshing={q.refreshing} onRefresh={() => q.reload()}>
      <BackHeader overline="Admin" title="Marketing" />
      {q.loading && !d ? <LoadingPanel label="Loading the department" /> : q.error && !d ? (
        <MessagePanel kind="error" icon="Alert" title="Could not load the Command Center" body={errorText(q.error)} action="Try again" onAction={() => q.reload()} />
      ) : d ? (
        <>
          <Card tone={d.emergency_stop ? 'danger' : 'default'} style={{ gap: 12 }}>
            <View style={{ gap: 4 }}>
              <T variant="bodyStrong">{d.emergency_stop ? 'Emergency stop is ON' : 'Agents are running'}</T>
              <T variant="caption" tone="tertiary">
                {d.emergency_stop ? 'Nothing is claimed and no external action can start.' : `AI spend today ${eur(d.cost_today_eur)} of ${eur(d.cost_cap_eur)} cap. The worker runs every 10 minutes.`}
              </T>
            </View>
            <Button kind={d.emergency_stop ? 'primary' : 'danger'} icon={d.emergency_stop ? 'Retry' : 'Alert'} label={d.emergency_stop ? 'Resume agents' : 'Emergency stop'} loading={busy === 'stop'} onPress={toggleStop} />
          </Card>

          <Card style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
            <Stat label="Waiting for you" value={String(d.approvals_pending)} sub="approvals" />
            <Stat label="Needs an asset" value={String(waitingAssets)} sub="content items" />
            <Stat label="Queued / running" value={`${tasks.queued ?? 0} / ${tasks.running ?? 0}`} sub={`${tasks.failed ?? 0} failed`} />
            <Stat label="Published" value={String(d.published_total)} sub="confirmed by the platform" />
            <Stat label="Visits today" value={m['db:web_visits'] === undefined ? '—' : String(m['db:web_visits'])} sub="landing page" />
            <Stat label="Waitlist" value={m['db:waitlist_total'] === undefined ? '—' : String(m['db:waitlist_total'])} sub={`${m['db:waitlist_signups'] ?? 0} today`} />
          </Card>

          <Card padding={0} style={{ gap: 0 }}>
            <NavRow icon="Bolt" label="AI agents" sub="Status, current work, pause / resume" href="/marketing/agents" />
            <Divider /><NavRow icon="Target" label="Strategy" sub="Objectives, experiments, memory, reports" href="/marketing/strategy" />
            <Divider /><NavRow icon="Camera" label="Content Studio" sub="Approval queue, pipeline, calendar" href="/marketing/content" badge={d.approvals_pending ? String(d.approvals_pending) : undefined} />
            <Divider /><NavRow icon="Globe" label="Social media" sub="Channels, published posts, metrics" href="/marketing/social" />
            <Divider /><NavRow icon="Profile" label="Growth & community" sub={`${d.opportunities_open} open opportunities`} href="/marketing/growth" />
            <Divider /><NavRow icon="ArrowUp" label="Analytics" sub="Funnel, 14-day trend" href="/marketing/analytics" />
            <Divider /><NavRow icon="Doc" label="Agent activity" sub="Tasks, logs, errors, retries, AI costs" href="/marketing/activity" />
          </Card>

          <SectionHeader title="Start a workflow" />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {QUICK.map((x) => (
              <Button key={x.kind} kind="glass" label={x.label} loading={busy === x.kind} disabled={d.emergency_stop}
                style={{ flexBasis: '47%', flexGrow: 1 }} onPress={() => run(x.kind, () => mkt.start(x.kind), () => q.reload({ silent: true }))} />
            ))}
          </View>
          <T variant="caption" tone="tertiary">Started work is queued and picked up by the next worker run (within 10 minutes).</T>

          {d.strategy ? (
            <>
              <SectionHeader title="Current strategy" action="Open" onAction={() => router.push("/marketing/strategy")} />
              <Card style={{ gap: 6 }}>
                <T variant="bodyStrong">{d.strategy.title}</T>
                <Body text={d.strategy.body} />
                <T variant="caption" tone="tertiary">{when(d.strategy.at)}</T>
              </Card>
            </>
          ) : null}

          {d.last_report ? (
            <>
              <SectionHeader title="Latest report" />
              <Card style={{ gap: 6 }}>
                <T variant="bodyStrong">{d.last_report.title}</T>
                <Body text={d.last_report.body} lines={10} />
                <T variant="caption" tone="tertiary">{when(d.last_report.at)}</T>
              </Card>
            </>
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}
