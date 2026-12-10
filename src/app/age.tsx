// Shown once to every signed-in account that hasn't declared the minimum age (lib/age.ts), whatever the
// sign-in method. Nothing else in the app is reachable until it is answered.
import { useState } from 'react';
import { View } from 'react-native';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Screen } from '@/components/Screen';
import { T } from '@/components/Text';
import { api } from '@/data';
import { t } from '@/i18n';
import { config } from '@/lib/config';
import { confirmDestructive } from '@/lib/dialog';
import { errorText } from '@/lib/errors';
import { haptics } from '@/lib/haptics';
import { useApp } from '@/providers/AppProvider';
import { color } from '@/theme/tokens';

export default function AgeCheck() {
  const { confirmAge, signOut } = useApp();
  const [tooYoung, setTooYoung] = useState(false);
  const [busy, setBusy] = useState<'yes' | 'del' | 'out' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const n = config.minAge;

  async function run(kind: 'yes' | 'del' | 'out', f: () => Promise<void>) {
    setBusy(kind); setError(null);
    try { await f(); } catch (e) { haptics.error(); setError(errorText(e)); } finally { setBusy(null); }
  }

  const yes = () => run('yes', async () => { await confirmAge(); haptics.success(); });
  const del = () => run('del', async () => {
    if (!(await confirmDestructive(t.age.deleteConfirmTitle, t.age.deleteConfirmBody, t.age.delete))) return;
    await api.deleteAccount();
    await signOut();
  });
  const out = () => run('out', signOut);

  const footer = tooYoung ? (
    <>
      <Button kind="danger" label={t.age.delete} icon="Trash" onPress={del} loading={busy === 'del'} disabled={!!busy} />
      <Button kind="glass" label={t.age.signOut} onPress={out} loading={busy === 'out'} disabled={!!busy} />
      <Button kind="ghost" label={t.age.back} onPress={() => setTooYoung(false)} disabled={!!busy} />
    </>
  ) : (
    <>
      <Button label={t.age.yes(n)} onPress={yes} loading={busy === 'yes'} disabled={!!busy} />
      <Button kind="ghost" label={t.age.no} onPress={() => setTooYoung(true)} disabled={!!busy} />
    </>
  );

  return (
    <Screen scroll={false} contentStyle={{ justifyContent: 'center' }} footer={footer}>
      <View style={{ gap: 14, alignItems: 'center' }}>
        <Icon name={tooYoung ? 'Lock' : 'Shield'} size={36} tint={color.icon.secondary} />
        <T variant="h1" align="center" accessibilityRole="header">{tooYoung ? t.age.tooYoungTitle : t.age.title}</T>
        <T tone="secondary" align="center">{tooYoung ? t.age.tooYoungBody(n) : t.age.body(n)}</T>
        {!tooYoung && <T variant="caption" tone="tertiary" align="center">{t.age.note}</T>}
        {error && <T variant="caption" tone="warning" align="center" accessibilityLiveRegion="polite">{error}</T>}
      </View>
    </Screen>
  );
}
