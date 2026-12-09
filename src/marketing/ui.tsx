// Small building blocks shared by the Command Center screens.
import { router } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { Linking, View } from 'react-native';
import { Badge, type Tone } from '@/components/Badge';
import { Card, Divider } from '@/components/Card';
import { Icon, type IconName } from '@/components/Icon';
import { Tap } from '@/components/Tap';
import { T } from '@/components/Text';
import { notify } from '@/lib/dialog';
import { errorText } from '@/lib/errors';
import { color } from '@/theme/tokens';

export const eur = (n: number | null | undefined) => `€${Number(n ?? 0).toFixed(n && n < 0.1 ? 4 : 2)}`;
export const usd = (n: number | null | undefined) => `$${Number(n ?? 0).toFixed(5)}`;
export const when = (iso: string | null | undefined) => {
  if (!iso) return '—';
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins >= 0 && mins < 60) return mins <= 1 ? 'just now' : `${mins} min ago`;
  if (mins >= 60 && mins < 60 * 24) return `${Math.round(mins / 60)} h ago`;
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d);
};

const STATUS_TONE: Record<string, Tone> = {
  done: 'success', ok: 'success', connected: 'success', approved: 'success', published: 'success', executed: 'success', active: 'success', contacted: 'success', partner: 'success',
  running: 'ai', queued: 'neutral', pending: 'warning', pending_approval: 'warning', needs_asset: 'warning', needs_setup: 'warning', scheduled: 'accent', draft_ready: 'accent', shortlisted: 'accent',
  failed: 'danger', error: 'danger', rejected: 'danger', blocked: 'danger', expired: 'danger', paused: 'warning', not_connected: 'neutral', cancelled: 'neutral',
};
export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? 'neutral'} label={status.replace(/_/g, ' ')} />;
}

export function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <View style={{ flexBasis: '45%', flexGrow: 1, gap: 2 }}>
      <T variant="overline" tone="tertiary">{label}</T>
      <T variant="h3">{value}</T>
      {sub ? <T variant="caption" tone="tertiary">{sub}</T> : null}
    </View>
  );
}

export function Line({ left, right, sub, onPress, badge }: { left: string; right?: string; sub?: string; onPress?: () => void; badge?: string }) {
  const body = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <T variant="bodySmall" numberOfLines={2}>{left}</T>
        {sub ? <T variant="caption" tone="tertiary" numberOfLines={3}>{sub}</T> : null}
      </View>
      {badge ? <StatusBadge status={badge} /> : null}
      {right ? <T variant="bodySmall" tone="secondary">{right}</T> : null}
      {onPress ? <Icon name="ChevronRight" size={18} tint={color.text.tertiary} /> : null}
    </View>
  );
  return onPress ? <Tap onPress={onPress} accessibilityRole="button" accessibilityLabel={left}>{body}</Tap> : body;
}

/** A list inside one card, with hairlines between rows. */
export function List<T>({ items, render, keyOf, empty }: { items: T[]; render: (x: T) => ReactNode; keyOf: (x: T) => string | number; empty?: string }) {
  if (!items.length) return empty ? <Card><T variant="bodySmall" tone="tertiary">{empty}</T></Card> : null;
  return (
    <Card padding={0} style={{ gap: 0 }}>
      {items.map((x, i) => <View key={keyOf(x)}>{i > 0 && <Divider />}{render(x)}</View>)}
    </Card>
  );
}

export function NavRow({ icon, label, sub, href, badge }: { icon: IconName; label: string; sub?: string; href: string; badge?: string }) {
  return (
    <Tap onPress={() => router.push(href as never)} accessibilityRole="link" accessibilityLabel={label}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 14 }}>
        <Icon name={icon} size={22} tint={color.text.secondary} />
        <View style={{ flex: 1, gap: 2 }}>
          <T variant="bodyStrong">{label}</T>
          {sub ? <T variant="caption" tone="tertiary">{sub}</T> : null}
        </View>
        {badge ? <Badge tone="warning" label={badge} /> : null}
        <Icon name="ChevronRight" size={18} tint={color.text.tertiary} />
      </View>
    </Tap>
  );
}

/** Text that may be long: shows a few lines, expands on tap. */
export function Body({ text, lines = 4 }: { text: string; lines?: number }) {
  const [open, setOpen] = useState(false);
  return (
    <Tap onPress={() => setOpen((o) => !o)} haptic="selection" dim={false} accessibilityRole="button" accessibilityLabel={open ? 'Show less' : 'Show more'}>
      <T variant="bodySmall" tone="secondary" numberOfLines={open ? undefined : lines}>{text}</T>
    </Tap>
  );
}

export function LinkText({ url, label }: { url: string; label?: string }) {
  return (
    <Tap onPress={() => Linking.openURL(url).catch(() => {})} accessibilityRole="link" accessibilityLabel={label ?? url}>
      <T variant="caption" tone="accent" numberOfLines={1}>{label ?? url}</T>
    </Tap>
  );
}

/** Runs a server action, reports failure in a dialog, and returns whether it worked. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<unknown>, done?: () => void): Promise<boolean> => {
    setBusy(key);
    try {
      await fn();
      done?.();
      return true;
    } catch (e) {
      notify('That did not go through', errorText(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { busy, run };
}

export function Pre({ value }: { value: unknown }) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return <Body text={text ?? '—'} lines={8} />;
}
