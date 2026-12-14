// Web build for Vercel. Decides which backend the build talks to, from Vercel's own VERCEL_ENV:
//
//   production → the production Supabase project (EXPO_PUBLIC_SUPABASE_URL / _ANON_KEY from the Production
//                environment, falling back to the production values below so production keeps working).
//   preview / development / local → NEVER production:
//                * the staging project, when EXPO_PUBLIC_SUPABASE_URL / _ANON_KEY are set for that environment;
//                * otherwise DEMO mode (in-memory data, no backend at all).
//                A preview pointed at the production project fails the build.
//
// The anon key is public by design (row-level security protects the data); no secret is handled here.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { assertPublishable } from './web-legal.mjs';

export const PRODUCTION_REF = 'ibsrtuyrflvprmjuuoqb';
const PRODUCTION = {
  url: `https://${PRODUCTION_REF}.supabase.co`,
  anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imlic3J0dXlyZmx2cHJtanV1b3FiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTMxNzc3OTYsImV4cCI6MjEwODc1Mzc5Nn0.W-qQ0pGJXTsaM0DZhYkaU_tT6nBEzI894lqW8XYZwdo',
};

/** Pure decision, tested in scripts/build-vercel.test.mjs. */
export function backendFor(env) {
  const vercelEnv = env.VERCEL_ENV ?? 'local';
  const url = env.EXPO_PUBLIC_SUPABASE_URL?.trim();
  const key = env.EXPO_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (vercelEnv === 'production') {
    if (url && !url.includes(PRODUCTION_REF)) throw new Error('Production build points at a non-production Supabase project.');
    return { mode: 'production', demo: '0', url: url || PRODUCTION.url, anonKey: key || PRODUCTION.anonKey };
  }
  if (url && key) {
    if (url.includes(PRODUCTION_REF) || key === PRODUCTION.anonKey) {
      throw new Error(`A ${vercelEnv} build must never use the production Supabase project. Set the staging project's URL and anon key for this environment, or unset them for demo mode.`);
    }
    return { mode: 'staging', demo: '0', url, anonKey: key };
  }
  return { mode: 'demo', demo: '1', url: '', anonKey: '' };
}

/**
 * Links to the legal pages. An approved text in web/legal/<slug>.md is published at /<slug> (scripts/web-legal.mjs),
 * so the app and the landing link to it without anyone having to set a Vercel variable. A variable that is set
 * (e.g. a page hosted elsewhere) wins. Without an approved text the link stays empty and the app hides it.
 * `present` lists the slugs whose files exist; pure so it can be tested.
 */
export const LEGAL_PAGES = { privacy: 'EXPO_PUBLIC_PRIVACY_URL', terms: 'EXPO_PUBLIC_TERMS_URL' };
export function legalEnvFor(env, present) {
  const out = {};
  for (const [slug, key] of Object.entries(LEGAL_PAGES)) out[key] = env[key]?.trim() || (present.includes(slug) ? `/${slug}` : '');
  return out;
}
/** Production must not go live without both texts when REQUIRE_LEGAL=1 (set it in Vercel once the texts exist). */
export function missingLegal(env, legal) {
  return env.REQUIRE_LEGAL === '1' ? Object.entries(LEGAL_PAGES).filter(([, key]) => !legal[key]).map(([slug]) => slug) : [];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const b = backendFor(process.env);
  const host = b.url ? new URL(b.url).host : 'none';
  console.log(`build-vercel: VERCEL_ENV=${process.env.VERCEL_ENV ?? 'local'} → ${b.mode} (backend: ${host})`);
  // Check the legal texts before the long export: a draft or a [[placeholder]] stops the build here.
  const present = Object.keys(LEGAL_PAGES).filter((slug) => existsSync(`web/legal/${slug}.md`));
  try { for (const slug of present) assertPublishable(slug, readFileSync(`web/legal/${slug}.md`, 'utf8')); } catch (e) { console.error(`build-vercel: ${e.message}`); process.exit(1); }
  const legal = legalEnvFor(process.env, present);
  const missing = missingLegal(process.env, legal);
  if (missing.length) { console.error(`build-vercel: REQUIRE_LEGAL=1 but no approved text for: ${missing.join(', ')} (add web/legal/<slug>.md)`); process.exit(1); }
  for (const [slug, key] of Object.entries(LEGAL_PAGES)) console.log(`build-vercel: ${slug} link → ${legal[key] || 'none (hidden in the app)'}`);
  const env = { ...process.env, ...legal, EXPO_PUBLIC_DEMO: b.demo, EXPO_PUBLIC_SUPABASE_URL: b.url, EXPO_PUBLIC_SUPABASE_ANON_KEY: b.anonKey };
  for (const [cmd, args] of [['npx', ['expo', 'export', '-p', 'web']], ['node', ['scripts/web-landing.mjs']]]) {
    const r = spawnSync(cmd, args, { stdio: 'inherit', env });
    if (r.status !== 0) process.exit(r.status ?? 1);
  }
}
