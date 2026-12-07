// node scripts/web-legal.test.mjs — checks the legal-page builder refuses drafts and renders approved text.
import assert from 'node:assert/strict';
import { assertPublishable, renderPage } from './web-legal.mjs';

assert.throws(() => assertPublishable('privacy', '# Privacy\n\nController: [[COMPANY NAME]]'), /placeholders/);
assert.throws(() => assertPublishable('terms', '> **DRAFT — not legal advice**\n# Terms'), /draft/);
assert.doesNotThrow(() => assertPublishable('privacy', '# Privacy Policy\n\nWe are Example SRL.'));
const html = renderPage('privacy', '# Privacy Policy\n\n| A | B |\n|---|---|\n| 1 | <script>x</script> |\n');
assert.match(html, /<title>Privacy Policy<\/title>/);
assert.match(html, /<table>/);
assert.doesNotMatch(html, /<script>x<\/script>/);
console.log('web-legal: 6 checks passed');
