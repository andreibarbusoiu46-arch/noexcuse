// node scripts/build-vercel.test.mjs — previews can never reach the production backend.
import assert from 'node:assert/strict';
import { backendFor, legalEnvFor, missingLegal, PRODUCTION_REF } from './build-vercel.mjs';

const STAGING = { EXPO_PUBLIC_SUPABASE_URL: 'https://stagingref000000000.supabase.co', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'staging-anon' };
const PROD_URL = `https://${PRODUCTION_REF}.supabase.co`;

// Production: production backend, with or without Vercel variables.
assert.equal(backendFor({ VERCEL_ENV: 'production' }).mode, 'production');
assert.equal(backendFor({ VERCEL_ENV: 'production' }).url, PROD_URL);
assert.throws(() => backendFor({ VERCEL_ENV: 'production', ...STAGING }), /non-production/);
// Preview without staging variables: demo, no backend.
assert.deepEqual(backendFor({ VERCEL_ENV: 'preview' }), { mode: 'demo', demo: '1', url: '', anonKey: '' });
assert.equal(backendFor({}).mode, 'demo');
// Preview with staging variables: staging.
assert.equal(backendFor({ VERCEL_ENV: 'preview', ...STAGING }).url, STAGING.EXPO_PUBLIC_SUPABASE_URL);
// Preview pointed at production (by URL or by key): the build fails.
assert.throws(() => backendFor({ VERCEL_ENV: 'preview', EXPO_PUBLIC_SUPABASE_URL: PROD_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'x' }), /never use the production/);
assert.throws(() => backendFor({ VERCEL_ENV: 'development', EXPO_PUBLIC_SUPABASE_URL: PROD_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'x' }), /never use the production/);
// Legal links: an approved file gives /<slug>; a Vercel variable wins; nothing → empty (the app hides the link).
assert.deepEqual(legalEnvFor({}, []), { EXPO_PUBLIC_PRIVACY_URL: '', EXPO_PUBLIC_TERMS_URL: '' });
assert.deepEqual(legalEnvFor({}, ['privacy', 'terms']), { EXPO_PUBLIC_PRIVACY_URL: '/privacy', EXPO_PUBLIC_TERMS_URL: '/terms' });
assert.deepEqual(legalEnvFor({ EXPO_PUBLIC_TERMS_URL: ' https://example.org/t ' }, ['privacy']), { EXPO_PUBLIC_PRIVACY_URL: '/privacy', EXPO_PUBLIC_TERMS_URL: 'https://example.org/t' });
// REQUIRE_LEGAL=1 names what is missing; without it nothing blocks the build.
assert.deepEqual(missingLegal({ REQUIRE_LEGAL: '1' }, legalEnvFor({}, ['privacy'])), ['terms']);
assert.deepEqual(missingLegal({}, legalEnvFor({}, [])), []);
console.log('build-vercel: 14 checks passed');
