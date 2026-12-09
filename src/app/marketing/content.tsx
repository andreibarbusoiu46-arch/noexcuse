import { useState } from 'react';
import { View } from 'react-native';
import { BackHeader } from '@/components/BackHeader';
import { SectionHeader, Segmented } from '@/components/Blocks';
import { Button } from '@/components/Button';
import { Card, Divider } from '@/components/Card';
import { Field } from '@/components/Field';
import { Screen } from '@/components/Screen';
import { LoadingPanel, MessagePanel } from '@/components/StatePanel';
import { Tap } from '@/components/Tap';
import { T } from '@/components/Text';
import { errorText } from '@/lib/errors';
import { useLoad } from '@/lib/hooks';
import { type MktApproval, type MktContent, mkt } from '@/marketing/api';
import { Body, LinkText, StatusBadge, useAction, when } from '@/marketing/ui';

type Tab = 'approvals' | 'pipeline' | 'calendar';

/** Content Studio: the approval queue, the production pipeline and the calendar. */
export default function ContentStudio() {
  const [tab, setTab] = useState<Tab>('approvals');
  return (
    <Screen>
      <BackHeader overline="Marketing" title="Content Studio" />
      <Segmented<Tab> value={tab} onChange={setTab} options={[{ key: 'approvals', label: 'Approvals' }, { key: 'pipeline', label: 'Pipeline' }, { key: 'calendar', label: 'Calendar' }]} />
      {tab === 'approvals' ? <Approvals /> : tab === 'pipeline' ? <Pipeline /> : <Calendar />}
    </Screen>
  );
}

function Approvals() {
  const q = useLoad(() => mkt.approvals('pending'), []);
  const recent = useLoad(() => mkt.approvals(null), []);
  if (q.loading && !q.data) return <LoadingPanel label="Loading approvals" />;
  if (q.error && !q.data) return <MessagePanel kind="error" icon="Alert" title="Could not load approvals" body={errorText(q.error)} action="Try again" onAction={() => q.reload()} />;
  const decided = (recent.data ?? []).filter((a) => a.status !== 'pending').slice(0, 15);
  return (
    <>
      {(q.data ?? []).length ? (q.data ?? []).map((a) => <ApprovalCard key={a.id} a={a} onDone={() => { q.reload({ silent: true }); recent.reload({ silent: true }); }} />)
        : <MessagePanel kind="empty" icon="Check" title="Nothing waiting" body="Posts, replies and outreach appear here before anything leaves NoExcuse." />}
      {decided.length ? (
        <>
          <SectionHeader title="Decided" />
          <Card padding={0} style={{ gap: 0 }}>
            {decided.map((a, i) => (
              <View key={a.id}>{i > 0 && <Divider />}
                <View style={{ padding: 14, gap: 4 }}>
                  <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                    <T variant="bodySmall" style={{ flex: 1 }} numberOfLines={2}>{a.summary}</T>
                    <StatusBadge status={a.status} />
                  </View>
                  <T variant="caption" tone="tertiary">
                    {when(a.decided_at)}{a.note ? ` · “${a.note}”` : ''}{a.execution_ref ? ` · platform ref ${a.execution_ref}` : ''}
                  </T>
                </View>
              </View>
            ))}
          </Card>
        </>
      ) : null}
    </>
  );
}

function ApprovalCard({ a, onDone }: { a: MktApproval; onDone: () => void }) {
  const [note, setNote] = useState('');
  const { busy, run } = useAction();
  const p = a.payload as Record<string, unknown> & { caption?: string; message?: string; subject?: string; asset?: { url?: string; type?: string }; suggested_time_local?: string; url?: string; platform?: string; channel?: string };
  const level3 = a.level === 3;
  return (
    <Card tone={level3 ? 'danger' : 'default'} style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        <T variant="overline" tone="tertiary" style={{ flex: 1 }}>Level {a.level} · {a.action.replace(/_/g, ' ')} · {a.requested_by}</T>
        <T variant="caption" tone="tertiary">expires {when(a.expires_at)}</T>
      </View>
      <T variant="bodyStrong">{a.summary}</T>
      {p.caption ? <Body text={p.caption} lines={8} /> : null}
      {p.subject ? <T variant="bodySmall">Subject: {p.subject}</T> : null}
      {p.message ? <Body text={p.message} lines={8} /> : null}
      {p.asset?.url ? <LinkText url={p.asset.url} label={`Open the ${p.asset.type ?? 'asset'}`} /> : null}
      {p.url ? <LinkText url={p.url} /> : null}
      {p.suggested_time_local ? <T variant="caption" tone="tertiary">Suggested time: {p.suggested_time_local} · via {p.channel ?? p.platform}</T> : null}
      {level3 ? (
        <T variant="caption" tone="warning">Level 3. Approving records your decision only. No agent can spend or change budgets; you carry it out yourself in the ad platform.</T>
      ) : (
        <T variant="caption" tone="tertiary">Approving lets the Claude publishing worker send exactly this text, once. Nothing is marked published until the platform returns a post ID.</T>
      )}
      <Field label="Note (optional, teaches the CMO)" value={note} onChangeText={setNote} placeholder="Why — e.g. hook too generic" />
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button kind="ghost" label="Reject" style={{ flex: 1 }} loading={busy === 'rejected'} onPress={() => run('rejected', () => mkt.decide(a.id, 'rejected', note || undefined), onDone)} />
        <Button kind="primary" label={level3 ? 'Record approval' : 'Approve'} style={{ flex: 1 }} loading={busy === 'approved'} onPress={() => run('approved', () => mkt.decide(a.id, 'approved', note || undefined), onDone)} />
      </View>
    </Card>
  );
}

const ORDER = ['needs_asset', 'package', 'script', 'selected', 'idea', 'pending_approval', 'approved', 'scheduled', 'published', 'rejected', 'failed'];

function Pipeline() {
  const q = useLoad(() => mkt.content(), []);
  if (q.loading && !q.data) return <LoadingPanel label="Loading content" />;
  if (q.error && !q.data) return <MessagePanel kind="error" icon="Alert" title="Could not load content" body={errorText(q.error)} action="Try again" onAction={() => q.reload()} />;
  const items = [...(q.data ?? [])].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
  if (!items.length) return <MessagePanel kind="empty" icon="Sparkle" title="No content yet" body="Run the morning cycle or ask for new ideas from the overview." />;
  return <>{items.map((c) => <ContentCard key={c.id} c={c} onChange={() => q.reload({ silent: true })} />)}</>;
}

function ContentCard({ c, onChange }: { c: MktContent; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const { busy, run } = useAction();
  const kind: 'video' | 'image' = /\.(png|jpe?g|webp)(\?|$)/i.test(url) ? 'image' : 'video';
  return (
    <Card style={{ gap: 8 }}>
      <Tap onPress={() => setOpen((o) => !o)} haptic="selection" dim={false} accessibilityRole="button" accessibilityLabel={c.hook}>
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
            <T variant="overline" tone="tertiary" style={{ flex: 1 }}>{c.platform} · {c.format} · {c.pillar}</T>
            <StatusBadge status={c.status} />
          </View>
          <T variant="bodyStrong">{c.hook}</T>
          <T variant="caption" tone="tertiary">{c.audience} · goal: {c.objective} · measured by {c.success_metric}</T>
        </View>
      </Tap>
      {open ? (
        <View style={{ gap: 10 }}>
          {c.concept ? <T variant="bodySmall" tone="secondary">{c.concept}</T> : null}
          {c.script?.beats?.length ? (
            <View style={{ gap: 6 }}>
              <T variant="overline" tone="tertiary">Script · {c.script.length_seconds}s</T>
              {c.script.beats.map((b, i) => (
                <T key={i} variant="caption" tone="secondary">{b.t} — {b.visual}{b.on_screen ? ` · text: “${b.on_screen}”` : ''}{b.voice ? ` · VO: “${b.voice}”` : ''}</T>
              ))}
            </View>
          ) : null}
          {c.package ? (
            <View style={{ gap: 6 }}>
              <T variant="overline" tone="tertiary">Production package · {c.package.format}</T>
              {c.package.shots.map((s) => <T key={s.n} variant="caption" tone="secondary">{s.n}. {s.seconds}s · {s.framing} · {s.content} ({s.source})</T>)}
              <T variant="caption" tone="tertiary">Assets needed: {c.package.assets_needed.join('; ')}</T>
              <T variant="caption" tone="tertiary">Music: {c.package.music}</T>
              <Body text={`Edit notes: ${c.package.edit_notes}`} lines={3} />
            </View>
          ) : null}
          {c.caption ? <><T variant="overline" tone="tertiary">Caption</T><Body text={c.caption} lines={6} /></> : null}
          {c.assets.map((a) => <LinkText key={a.url} url={a.url} label={`${a.type} · ${a.source ?? 'asset'}`} />)}
          {c.platform_url ? <LinkText url={c.platform_url} label={`Live post (${c.platform_post_id})`} /> : null}
          {['needs_asset', 'package', 'script'].includes(c.status) ? (
            <View style={{ gap: 8 }}>
              <Field label="Attach a finished asset (https link to the video or image)" value={url} onChangeText={setUrl} autoCapitalize="none" keyboardType="url" placeholder="https://…" />
              <Button kind="glass" label={`Attach ${kind} and prepare the post`} disabled={!/^https:\/\/\S+$/.test(url)} loading={busy === 'asset'}
                onPress={() => run('asset', () => mkt.attachAsset(c.id, url.trim(), kind), () => { setUrl(''); onChange(); })} />
            </View>
          ) : null}
          <T variant="caption" tone="tertiary">Updated {when(c.updated_at)}</T>
        </View>
      ) : null}
    </Card>
  );
}

function Calendar() {
  const items = useLoad(() => mkt.content(), []);
  const approvals = useLoad(() => mkt.approvals(null), []);
  if ((items.loading && !items.data) || (approvals.loading && !approvals.data)) return <LoadingPanel label="Loading calendar" />;
  const byApproval = new Map((approvals.data ?? []).map((a) => [a.id, a]));
  type Entry = { ts: number; day: string; time: string; label: string; status: string; sub: string };
  const entries: Entry[] = [];
  for (const c of items.data ?? []) {
    const ap = c.approval_id ? byApproval.get(c.approval_id) : undefined;
    const at = c.published_at ?? c.scheduled_for ?? (ap?.payload.suggested_time_local as string | undefined)?.replace(' ', 'T');
    if (!at || !['pending_approval', 'approved', 'scheduled', 'published'].includes(c.status)) continue;
    const d = new Date(at);
    const ok = !Number.isNaN(d.getTime());
    entries.push({
      ts: ok ? d.getTime() : 0,
      day: ok ? new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).format(d) : at.slice(0, 10),
      time: ok ? new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(d) : '',
      label: c.hook, status: c.status, sub: `${c.platform}${c.status === 'pending_approval' || c.status === 'approved' ? ' · suggested time' : ''}`,
    });
  }
  entries.sort((a, b) => a.ts - b.ts);
  if (!entries.length) return <MessagePanel kind="empty" icon="Clock" title="Nothing on the calendar" body="Posts appear here once they are proposed for approval, scheduled or published." />;
  const days = [...new Set(entries.map((e) => e.day))];
  return (
    <>
      {days.map((day) => (
        <View key={day} style={{ gap: 8 }}>
          <SectionHeader title={day} />
          <Card padding={0} style={{ gap: 0 }}>
            {entries.filter((e) => e.day === day).map((e, i) => (
              <View key={i}>{i > 0 && <Divider />}
                <View style={{ flexDirection: 'row', gap: 12, padding: 14, alignItems: 'center' }}>
                  <T variant="bodySmall" tone="secondary" style={{ width: 44 }}>{e.time}</T>
                  <View style={{ flex: 1, gap: 2 }}><T variant="bodySmall" numberOfLines={2}>{e.label}</T><T variant="caption" tone="tertiary">{e.sub}</T></View>
                  <StatusBadge status={e.status} />
                </View>
              </View>
            ))}
          </Card>
        </View>
      ))}
    </>
  );
}
