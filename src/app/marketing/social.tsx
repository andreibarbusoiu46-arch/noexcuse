import { View } from 'react-native';
import { BackHeader } from '@/components/BackHeader';
import { SectionHeader } from '@/components/Blocks';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { LoadingPanel, MessagePanel } from '@/components/StatePanel';
import { T } from '@/components/Text';
import { errorText } from '@/lib/errors';
import { useLoad } from '@/lib/hooks';
import { mkt } from '@/marketing/api';
import { LinkText, StatusBadge, when } from '@/marketing/ui';

/** Channels with their real, last-checked status, and what was actually published. */
export default function Social() {
  const integ = useLoad(() => mkt.integrations(), []);
  const posts = useLoad(() => mkt.content('published'), []);
  const scheduled = useLoad(() => mkt.content('scheduled'), []);

  return (
    <Screen refreshing={integ.refreshing} onRefresh={() => { integ.reload(); posts.reload(); scheduled.reload(); }}>
      <BackHeader overline="Marketing" title="Social media" />
      <SectionHeader title="Integrations" />
      {integ.loading && !integ.data ? <LoadingPanel label="Checking integrations" /> : integ.error && !integ.data ? (
        <MessagePanel kind="error" icon="Alert" title="Could not load integrations" body={errorText(integ.error)} action="Try again" onAction={() => integ.reload()} />
      ) : (integ.data ?? []).map((i) => (
        <Card key={i.id} style={{ gap: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <T variant="bodyStrong" style={{ flex: 1 }}>{i.name}</T>
            <StatusBadge status={i.status} />
          </View>
          <T variant="caption" tone="secondary">{i.purpose}</T>
          {i.detail ? <T variant="caption" tone="tertiary">{i.detail}</T> : null}
          <T variant="caption" tone="tertiary">{i.checked_at ? `Checked ${when(i.checked_at)} by ${i.checked_by}` : 'Not checked yet'}</T>
        </Card>
      ))}
      <T variant="caption" tone="tertiary">A status says “connected” only after a real call to that service succeeded.</T>

      <SectionHeader title="Scheduled" />
      {(scheduled.data ?? []).length ? (scheduled.data ?? []).map((c) => (
        <Card key={c.id} style={{ gap: 4 }}>
          <T variant="bodyStrong">{c.hook}</T>
          <T variant="caption" tone="tertiary">{c.platform} · {when(c.scheduled_for)} · ref {c.platform_post_id}</T>
        </Card>
      )) : <Card><T variant="bodySmall" tone="tertiary">Nothing scheduled.</T></Card>}

      <SectionHeader title="Published" />
      {posts.loading && !posts.data ? <LoadingPanel label="Loading posts" rows={2} /> : (posts.data ?? []).length ? (posts.data ?? []).map((c) => {
        const m = Object.entries(c.metrics ?? {}).filter(([k]) => k !== 'collected_at');
        return (
          <Card key={c.id} style={{ gap: 6 }}>
            <T variant="bodyStrong">{c.hook}</T>
            <T variant="caption" tone="tertiary">{c.platform} · published {when(c.published_at)}</T>
            {c.platform_url ? <LinkText url={c.platform_url} label="Open the post" /> : <T variant="caption" tone="tertiary">Platform ref {c.platform_post_id}</T>}
            <T variant="caption" tone="secondary">{m.length ? m.map(([k, v]) => `${k} ${v}`).join(' · ') : 'Metrics not collected yet'}</T>
          </Card>
        );
      }) : <Card><T variant="bodySmall" tone="tertiary">Nothing published yet. Only posts the platform confirmed appear here.</T></Card>}
    </Screen>
  );
}
