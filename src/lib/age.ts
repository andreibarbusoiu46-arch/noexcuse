// Minimum-age declaration. Every sign-in method (e-mail, code, Google, Apple) leads here once: the app is
// usable only after the person states they are at least config.minAge. This is a self-declaration, not an age
// verification, and it is recorded on the account (auth user metadata) with the minimum that applied.
import type { Session } from '@supabase/supabase-js';
import { config } from './config';
import { supabase } from './supabase';

export const AGE_KEY = 'age_confirmed_at';

/** Metadata to attach to a new account when the age was confirmed on the sign-up form. */
export const ageMetadata = () => ({ [AGE_KEY]: new Date().toISOString(), age_minimum: config.minAge });

export function ageConfirmed(session: Session | null): boolean {
  if (!session) return false;
  const meta = (session.user?.user_metadata ?? {}) as Record<string, unknown>;
  return typeof meta[AGE_KEY] === 'string';
}

/** Records the declaration on the account. AppProvider.confirmAge also updates the UI at once. */
export async function saveAgeConfirmation(): Promise<void> {
  if (config.demo) return;
  const { error } = await supabase.auth.updateUser({ data: ageMetadata() });
  if (error) throw error;
}
