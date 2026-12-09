import { View } from 'react-native';
import { BackHeader } from '@/components/BackHeader';
import { SectionHeader } from '@/components/Blocks';
import { Card, Divider } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { LoadingPanel, MessagePanel } from '@/components/StatePanel';
import { T } from '@/components/Text';
import { errorText } from '@/lib/errors';
import { useLoad } from '@/lib/hooks';
import { mkt, type MktMetricPoint } from '@/marketing/api';
import { Stat } from '@/marketing/ui';
import { color } from '@/theme/tokens';

const LABEL: Record<string, string> = {
  'db:web_visits': 'Landing visits', 'db:waitlist_signups': 'Waitlist sign-ups', 'db:waitlist_total': 'Waitlist total',
  'db:signups': 'App sign-ups', 'db:users_total': 'Users total', 'db:active_users': 'Active users (sent proof)',
  'db:proofs_verified': 'Proofs verified', 'db:paid_web_active': 'Paid (web)', 'db:paid_ios_active': 'Paid (iOS)',
};
const FUNNEL = ['db:web_visits', 'db:waitlist_signups', 'db:signups', 'db:active_users', 'db:proofs_verified'];

/** Tiny bar row: one bar per day, scaled to the series' own maximum. */
function Bars({ points }: { points: number[] }) {
  const max = Math.max(1, ...points);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: 36 }} accessibilityLabel={`Last ${points.length} days: ${points.join(', ')}`}>
      {points.map((v, i) => <View key={i} style={{ flex: 1, height: Math.max(2, (v / max) * 36), borderRadius: 2, backgroundColor: v ? color.text.secondary : color.border.hairline }} />)}
    </View>
  );
}

/** Real numbers only: the funnel computed from the app's own tables, plus platform metrics once collected. */
export default function Analytics() {
  const q = useLoad(() => mkt.overview(), []);
  const d = q.data;
  const series = new Map<string, MktMetricPoint[]>();
  for (const p of d?.metrics_14d ?? []) {
    const k = `${p.source}:${p.metric}`;
    series.set(k, [...(series.get(k) ?? []), p]);
  }
  const days = [...new Set((d?.metrics_14d ?? []).map((p) => p.day))].sort();
  const valuesOf = (k: string) => days.map((day) => Number(series.get(k)?.find((p) => p.day === day)?.value ?? 0));
  const sum = (k: string) => valuesOf(k).reduce((a, b) => a + b, 0);
  const today = d?.metrics_today ?? {};

  return (
    <Screen refreshing={q.refreshing} onRefresh={() => q.reload()}>
      <BackHeader overline="Marketing" title="Analytics" />
      {q.loading && !d ? <LoadingPanel label="Loading metrics" /> : q.error && !d ? (
        <MessagePanel kind="error" icon="Alert" title="Could not load metrics" body={errorText(q.error)} action="Try again" onAction={() => q.reload()} />
      ) : !days.length ? (
        <MessagePanel kind="empty" icon="ArrowUp" title="No metrics collected yet" body="The analytics agent collects the funnel every morning and evening. Start “Collect metrics now” from the overview." />
      ) : (
        <>
          <SectionHeader title={`Funnel · last ${days.length} days`} />
          <Card style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
            {FUNNEL.map((k) => <Stat key={k} label={LABEL[k]} value={String(sum(k))} sub={`today ${today[k] ?? 0}`} />)}
            <Stat label="Visit → waitlist" value={sum('db:web_visits') ? `${((sum('db:waitlist_signups') / sum('db:web_visits')) * 100).toFixed(1)}%` : '—'} sub="needs visits to compute" />
          </Card>

          <SectionHeader title="Daily trend" />
          <Card padding={0} style={{ gap: 0 }}>
            {[...series.keys()].sort().map((k, i) => (
              <View key={k}>{i > 0 && <Divider />}
                <View style={{ padding: 14, gap: 8 }}>
                  <View style={{ flexDirection: 'row' }}>
                    <T variant="bodySmall" style={{ flex: 1 }}>{LABEL[k] ?? k}</T>
                    <T variant="bodySmall" tone="secondary">{today[k] ?? '—'} today</T>
                  </View>
                  <Bars points={valuesOf(k)} />
                </View>
              </View>
            ))}
          </Card>
          <T variant="caption" tone="tertiary">Visits are counted without cookies or IP addresses: page, referrer site and UTM source only. Social metrics appear once the Claude analytics run reads them from Buffer.</T>
        </>
      )}
    </Screen>
  );
}
