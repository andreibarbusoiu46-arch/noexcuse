// Camera and proof flow across device profiles the journeys don't cover (small phone, iPhone SE height, large
// Android, phone in landscape, tablet), plus the camera-permission-denied path. Demo build, fake camera.
//   node e2e/devices.cjs <baseUrl> <outDir>
// Checks on every profile: the shutter is on screen without scrolling, both photos can be taken, the review shows
// the AI-processing notice, the submit button can be reached and is fully visible, no horizontal overflow, no
// console or page errors, and a verdict comes back. Denied camera: a clear message, no crash, no submit offered.
const { chromium } = require('playwright');
const fs = require('fs');

const [base = 'http://localhost:8095', out = '/tmp/nx-devices'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const PROFILES = [
  { name: 'small-320x568', viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  { name: 'iphone-se-375x667', viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  { name: 'android-412x915', viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2.6 },
  { name: 'landscape-844x390', viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  { name: 'tablet-768x1024', viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
];
const IGNORE = [/Download the React DevTools/i, /favicon/i];
const results = [];

async function run(name, browser, ctxOpts, fn) {
  const ctx = await browser.newContext({ ...ctxOpts, locale: 'en-US', timezoneId: 'Europe/Bucharest' });
  const p = await ctx.newPage();
  const errors = [];
  p.on('console', (m) => { if (m.type() === 'error' && !IGNORE.some((r) => r.test(m.text()))) errors.push(m.text().slice(0, 160)); });
  p.on('pageerror', (e) => errors.push('pageerror: ' + String(e.message).slice(0, 160)));
  const t0 = Date.now();
  try {
    const detail = await fn(p);
    if (errors.length) throw new Error('console: ' + errors.join(' | '));
    results.push({ name, ok: true, ms: Date.now() - t0, detail });
    console.log(`PASS  ${name}${detail ? ' — ' + detail : ''}`);
  } catch (e) {
    results.push({ name, ok: false, error: String(e.message).slice(0, 300) });
    console.log(`FAIL  ${name} — ${String(e.message).slice(0, 300)}`);
    await p.screenshot({ path: `${out}/FAIL_${name.replace(/[^a-z0-9]+/gi, '_')}.jpg`, type: 'jpeg', quality: 60 }).catch(() => {});
  }
  await ctx.close();
}

const overflow = (p) => p.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth);
const inView = (loc) => loc.evaluate((el) => { const b = el.getBoundingClientRect(); return b.top >= 0 && b.left >= 0 && b.bottom <= innerHeight + 1 && b.right <= innerWidth + 1 && b.width > 0; });

(async () => {
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  for (const prof of PROFILES) {
    const { name, ...opts } = prof;
    await run(`[${name}] camera → review → AI notice → submit → verdict`, browser, { ...opts, permissions: ['camera'] }, async (p) => {
      await p.goto(base + '/proof/t-run', { waitUntil: 'networkidle' });
      await p.getByText('Photo 1 of 2').first().waitFor({ timeout: 15000 });
      await p.waitForTimeout(1200);
      const shoot = p.getByRole('button', { name: 'Take proof photo' });
      if (!(await inView(shoot))) throw new Error('shutter is not on screen without scrolling');
      let o = await overflow(p); if (o > 1) throw new Error(`capture screen overflows by ${o}px`);
      await shoot.click(); await p.getByText('Photo 2 of 2').first().waitFor({ timeout: 8000 }); await p.waitForTimeout(600);
      if (!(await inView(shoot))) throw new Error('shutter off screen for photo 2');
      await shoot.click(); await p.waitForTimeout(1200);
      const body = await p.evaluate(() => document.body.innerText);
      if (!/sent to Google’s Gemini AI to check the proof/.test(body)) throw new Error('AI-processing notice missing on review');
      const submit = p.getByRole('button', { name: 'Submit for verification' });
      await submit.scrollIntoViewIfNeeded();
      if (!(await inView(submit))) throw new Error('submit button cannot be brought fully on screen');
      o = await overflow(p); if (o > 1) throw new Error(`review screen overflows by ${o}px`);
      await p.screenshot({ path: `${out}/${name}_review.jpg`, type: 'jpeg', quality: 70 });
      await submit.click();
      await p.waitForTimeout(3500);
      const after = await p.evaluate(() => document.body.innerText);
      const v = /Done\. No excuses\.|Not accepted|Needs more evidence|More evidence needed|Verified/i.exec(after);
      if (!v) throw new Error('no verdict after submit: ' + after.slice(0, 120).replace(/\s+/g, ' '));
      await p.screenshot({ path: `${out}/${name}_verdict.jpg`, type: 'jpeg', quality: 70 });
      return `verdict "${v[0]}"`;
    });
  }
  await browser.close();

  // Camera refused: a browser without the fake-permission flag and without the camera permission.
  const denied = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--deny-permission-prompts'] });
  for (const prof of [PROFILES[1], PROFILES[3]]) {
    const { name, ...opts } = prof;
    await run(`[${name}] camera permission denied → clear message, no crash, nothing submitted`, denied, { ...opts, permissions: [] }, async (p) => {
      await p.goto(base + '/proof/t-run', { waitUntil: 'networkidle' });
      await p.waitForTimeout(1500);
      const allow = p.getByRole('button', { name: 'Allow camera' });
      if (await allow.count()) { await allow.first().click(); await p.waitForTimeout(2500); }
      const text = await p.evaluate(() => document.body.innerText);
      if (await p.getByRole('button', { name: 'Take proof photo' }).count()) throw new Error('shutter shown although the camera was refused');
      if (!/browser blocked the camera for this site/.test(text)) throw new Error('no "camera blocked" explanation after refusal: ' + text.slice(0, 200).replace(/\s+/g, ' '));
      if (!(await p.getByRole('button', { name: 'I’ve allowed it — reload' }).count())) throw new Error('no way forward offered after refusal');
      if (await p.getByRole('button', { name: 'Submit for verification' }).count()) throw new Error('submit offered without photos');
      const o = await overflow(p); if (o > 1) throw new Error(`overflows by ${o}px`);
      await p.screenshot({ path: `${out}/${name}_denied.jpg`, type: 'jpeg', quality: 70 });
      return text.split('\n').find((l) => /blocked the camera/.test(l))?.slice(0, 90);
    });
  }
  await denied.close();

  fs.writeFileSync(`${out}/devices.json`, JSON.stringify(results, null, 1));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed (device profiles)`);
  process.exit(failed ? 1 : 0);
})();
