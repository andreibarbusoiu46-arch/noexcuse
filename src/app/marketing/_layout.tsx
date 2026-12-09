import { Stack } from 'expo-router';
import { color } from '@/theme/tokens';

/** Marketing Command Center (admin only — every screen's data comes from admin-checked RPCs). */
export default function MarketingLayout() {
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.bg.base } }} />;
}
