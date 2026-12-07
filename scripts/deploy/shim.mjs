// node scripts/deploy/shim.mjs <function> <full commit sha>
// Prints the one-line Edge Function shim (the deployed index.ts) and the verify_jwt setting from the manifest.
// Deploying it stays a separate, approved step (Supabase deploy_edge_function or the CLI).
import { readFileSync } from 'node:fs';

const [name, sha] = process.argv.slice(2);
const fns = JSON.parse(readFileSync('scripts/deploy/functions.json', 'utf8')).functions;
if (!fns[name]) { console.error(`unknown function: ${name}`); process.exit(1); }
if (!/^[0-9a-f]{40}$/.test(sha ?? '')) { console.error('give the FULL 40-character commit sha (it must exist on GitHub)'); process.exit(1); }
const repo = 'andreibarbusoiu46-arch/noexcuse';
console.log(JSON.stringify({
  name,
  verify_jwt: fns[name].verify_jwt,
  needs: fns[name].needs ?? [],
  'index.ts': `// Runs supabase/functions/${name}/index.ts exactly as committed at ${sha.slice(0, 7)} (github.com/${repo}).\n` +
    `import "https://raw.githubusercontent.com/${repo}/${sha}/supabase/functions/${name}/index.ts";\n`,
}, null, 2));
