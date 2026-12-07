// Legal pages (Privacy Policy, Terms, …) as static pages of the site, built from Markdown at deploy time.
//
// The texts are NOT in this repository: it is public, and drafts must stay private until the owner and a lawyer
// approve them. When they are approved, they are added as web/legal/<slug>.md (e.g. privacy.md, terms.md) and
// this script publishes each one at /<slug>. Pages are rendered only from files that exist: nothing is invented,
// and a file still containing a [[placeholder]] or a DRAFT marker stops the build instead of being published.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { marked } from 'marked';

const SRC = 'web/legal';
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// Raw HTML in the Markdown is shown as text, never executed.
marked.use({ renderer: { html: ({ text }) => esc(text) } });

export function assertPublishable(slug, md) {
  if (/\[\[[^\]]*\]\]/.test(md)) throw new Error(`web/legal/${slug}.md still has [[placeholders]] — not publishing`);
  if (/\bDRAFT\b|NOT PUBLISHED|not reviewed by a lawyer/i.test(md)) throw new Error(`web/legal/${slug}.md is still marked as a draft — not publishing`);
}

export function renderPage(slug, md) {
  const title = (/^#\s+(.+)$/m.exec(md)?.[1] ?? slug).trim();
  const body = marked.parse(md, { gfm: true, async: false });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="robots" content="index,follow"><link rel="icon" href="/favicon.ico"><link rel="stylesheet" href="/l/fonts.css">
<style>:root{color-scheme:light dark}body{margin:0;font:16px/1.6 Inter,system-ui,-apple-system,sans-serif;background:#fff;color:#141416}
@media (prefers-color-scheme:dark){body{background:#000;color:#F2F2F3}a{color:#C9C9CE}}
main{max-width:720px;margin:0 auto;padding:48px max(20px,env(safe-area-inset-left)) 80px}h1{font:600 2.2rem/1.15 "Bodoni Moda",Georgia,serif;margin:0 0 24px}
h2{font-size:1.25rem;margin:40px 0 8px}table{border-collapse:collapse;width:100%;display:block;overflow-x:auto}td,th{border:1px solid #8C8C9255;padding:8px;vertical-align:top;text-align:left}
nav{margin-bottom:32px}nav a{text-decoration:none}</style></head>
<body><main><nav><a href="/">← NoExcuse</a></nav>${body}</main></body></html>`;
}

export function buildLegal(outDir = 'dist') {
  if (!existsSync(SRC)) return [];
  const built = [];
  for (const f of readdirSync(SRC).filter((x) => /^[a-z0-9-]+\.md$/.test(x)).sort()) {
    const slug = f.slice(0, -3);
    const md = readFileSync(`${SRC}/${f}`, 'utf8');
    assertPublishable(slug, md);
    mkdirSync(`${outDir}/${slug}`, { recursive: true });
    writeFileSync(`${outDir}/${slug}/index.html`, renderPage(slug, md));
    built.push(`/${slug}`);
  }
  return built;
}
