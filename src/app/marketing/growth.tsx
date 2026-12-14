import { View } from 'react-native';
import { BackHeader } from '@/components/BackHeader';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { LoadingPanel, MessagePanel } from '@/components/StatePanel';
import { T } from '@/components/Text';
import { errorText } from '@/lib/errors';
import { useLoad } from '@/lib/hooks';
import { mkt, type MktOpportunity } from '@/marketing/api';
import { Body, LinkText, StatusBadge, useAction, when } from '@/marketing/ui';

/** Creators, communities and conversations found by the Community agent. Every contact is drafted, then approved one by one. */
export default function Growth() {
  const q = useLoad(() => mkt.growth(), []);
  const { busy, run } = useAction();

  return (
    <Screen refreshing={q.refreshing} onRefresh={() => q.reload()}>
      <BackHeader overline="Marketing" title="Growth & community" />
      <Button kind="glass" icon="Globe" label="Scan for creators and communities" loading={busy === 'scan'}
        onPress={() => run('scan', () => mkt.start('community.scan', { brief: 'Find creators and communities around discipline, habits and accountability that fit NoExcuse.' }))} />
      <T variant="caption" tone="tertiary">The scan runs in Claude with live web search on its next scheduled run. No one is contacted without your approval, and never more than 5 a day.</T>
      {q.loading && !q.data ? <LoadingPanel label="Loading opportunities" /> : q.error && !q.data ? (
        <MessagePanel kind="error" icon="Alert" title="Could not load opportunities" body={errorText(q.error)} action="Try again" onAction={() => q.reload()} />
      ) : (q.data ?? []).length ? (q.data ?? []).map((o) => <Opp key={o.id} o={o} busy={busy} act={(s) => run(`${o.id}:${s}`, () => mkt.setOpportunity(o.id, s), () => q.reload({ silent: true }))} />)
        : <MessagePanel kind="empty" icon="Profile" title="No opportunities yet" body="Start a scan. Results land here with a fit score and the reason." />}
    </Screen>
  );
}

function Opp({ o, busy, act }: { o: MktOpportunity; busy: string | null; act: (s: 'shortlisted' | 'dismissed' | 'replied' | 'partner' | 'declined') => void }) {
  return (
    <Card style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <T variant="overline" tone="tertiary" style={{ flex: 1 }}>{o.kind} · {o.platform ?? 'web'}{o.size_hint ? ` · ${o.size_hint}` : ''}{o.fit_score !== null ? ` · fit ${o.fit_score}` : ''}</T>
        <StatusBadge status={o.status} />
      </View>
      <T variant="bodyStrong">{o.name}</T>
      {o.why ? <T variant="bodySmall" tone="secondary">{o.why}</T> : null}
      {o.url ? <LinkText url={o.url} /> : null}
      {o.draft?.message ? <Card padding={12} style={{ gap: 4 }}><T variant="caption" tone="tertiary">Draft · {o.draft.channel}</T><Body text={o.draft.message} lines={6} /></Card> : null}
      {o.draft?.blocked ? <T variant="caption" tone="warning">Not drafted: {o.draft.blocked}</T> : null}
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        {o.status === 'new' ? <Button kind="glass" label="Shortlist + draft" style={{ flexGrow: 1 }} loading={busy === `${o.id}:shortlisted`} onPress={() => act('shortlisted')} /> : null}
        {o.status === 'contacted' ? <Button kind="glass" label="They replied" style={{ flexGrow: 1 }} loading={busy === `${o.id}:replied`} onPress={() => act('replied')} /> : null}
        {o.status === 'replied' ? <Button kind="glass" label="Partner" style={{ flexGrow: 1 }} loading={busy === `${o.id}:partner`} onPress={() => act('partner')} /> : null}
        {['contacted', 'replied'].includes(o.status) ? <Button kind="ghost" label="Declined" style={{ flexGrow: 1 }} loading={busy === `${o.id}:declined`} onPress={() => act('declined')} /> : null}
        {['new', 'shortlisted', 'draft_ready'].includes(o.status) ? <Button kind="ghost" label="Dismiss" style={{ flexGrow: 1 }} loading={busy === `${o.id}:dismissed`} onPress={() => act('dismissed')} /> : null}
      </View>
      {o.status === 'pending_approval' ? <T variant="caption" tone="tertiary">The draft is in the approval queue (Content Studio → Approvals).</T> : null}
      <T variant="caption" tone="tertiary">Updated {when(o.updated_at)}</T>
    </Card>
  );
}
