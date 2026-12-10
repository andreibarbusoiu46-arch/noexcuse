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

if (import.meta.url === `file://${process.argv[1]}`) {
  const b = backendFor(process.env);
  const host = b.url ? new URL(b.url).host : 'none';
  console.log(`build-vercel: VERCEL_ENV=${process.env.VERCEL_ENV ?? 'local'} → ${b.mode} (backend: ${host})`);
  const env = { ...process.env, EXPO_PUBLIC_DEMO: b.demo, EXPO_PUBLIC_SUPABASE_URL: b.url, EXPO_PUBLIC_SUPABASE_ANON_KEY: b.anonKey };
  for (const [cmd, args] of [['npx', ['expo', 'export', '-p', 'web']], ['node', ['scripts/web-landing.mjs']]]) {
    const r = spawnSync(cmd, args, { stdio: 'inherit', env });
    if (r.status !== 0) process.exit(r.status ?? 1);
  }
}
