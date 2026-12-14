import assert from "node:assert/strict";
import { formEncode, liveKeyBlocked, snapshot, stripeKey, verifyStripeSignature } from "../_shared/stripe.ts";

async function sign(secret: string, t: number, body: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.test("stripe: valid signature accepted", async () => {
  const t = 1_800_000_000, body = '{"id":"evt_1"}';
  assert.equal(await verifyStripeSignature(body, `t=${t},v1=${await sign("whsec_abc", t, body)}`, "whsec_abc", t + 10), true);
});
Deno.test("stripe: tampered body, wrong secret, stale timestamp and missing header rejected", async () => {
  const t = 1_800_000_000, body = '{"id":"evt_1"}', v1 = await sign("whsec_abc", t, body);
  assert.equal(await verifyStripeSignature('{"id":"evt_2"}', `t=${t},v1=${v1}`, "whsec_abc", t), false);
  assert.equal(await verifyStripeSignature(body, `t=${t},v1=${v1}`, "whsec_other", t), false);
  assert.equal(await verifyStripeSignature(body, `t=${t},v1=${v1}`, "whsec_abc", t + 301), false);
  assert.equal(await verifyStripeSignature(body, null, "whsec_abc", t), false);
  assert.equal(await verifyStripeSignature(body, `t=${t}`, "whsec_abc", t), false);
});
Deno.test("stripe: one of several v1 signatures may match (secret rotation)", async () => {
  const t = 1_800_000_000, body = "{}";
  assert.equal(await verifyStripeSignature(body, `t=${t},v1=deadbeef,v1=${await sign("whsec_abc", t, body)}`, "whsec_abc", t), true);
});
Deno.test("stripe: form encoding of nested params", () => {
  assert.equal(formEncode({ a: 1, b: { c: "x y", d: [1, 2] }, e: undefined }), "a=1&b%5Bc%5D=x%20y&b%5Bd%5D%5B0%5D=1&b%5Bd%5D%5B1%5D=2");
});
Deno.test("stripe: snapshot reads the period from the item on newer API versions", () => {
  const s = snapshot({ id: "sub_1", customer: "cus_1", status: "trialing", trial_start: 1, trial_end: 2, cancel_at_period_end: false,
    items: { data: [{ price: { id: "price_1" }, current_period_start: 10, current_period_end: 20 }] }, metadata: { user_id: "u1" },
    latest_invoice: { status: "paid" } }, 99);
  assert.deepEqual([s.current_period_start, s.current_period_end, s.price_id, s.user_id, s.latest_invoice_status, s.event_created], [10, 20, "price_1", "u1", "paid", 99]);
});

Deno.test("stripe: live keys stay off until live payments are approved", () => {
  const env = (o: Record<string, string>) => (n: string) => o[n];
  assert.equal(stripeKey(env({ STRIPE_SECRET_KEY: "rk_live_abc" })), null);
  assert.equal(liveKeyBlocked(env({ STRIPE_SECRET_KEY: "rk_live_abc" })), true);
  assert.equal(stripeKey(env({ STRIPE_SECRET_KEY: "sk_live_abc", STRIPE_LIVE_APPROVED: "true" })), "sk_live_abc");
  assert.equal(stripeKey(env({ STRIPE_SECRET_KEY: "sk_test_abc" })), "sk_test_abc");
  assert.equal(stripeKey(env({ STRIPE_SECRET_KEY: "pk_test_abc" })), null);
});

import { reprocessClaimed, STRIPE_REPROCESS_AFTER_MS } from "../_shared/stripe.ts";

Deno.test("stripe: a redelivered event is processed again unless its claim is under a minute old", () => {
  const now = Date.parse("2026-12-14T12:00:00.000Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  assert.equal(reprocessClaimed(ago(5_000), now), false);                 // parallel delivery still running
  assert.equal(reprocessClaimed(ago(STRIPE_REPROCESS_AFTER_MS), now), true); // earlier run crashed / Stripe retry
  assert.equal(reprocessClaimed(ago(3_600_000), now), true);
  assert.equal(reprocessClaimed(null, now), true);                         // claim released by a failed run
  assert.equal(reprocessClaimed("garbage", now), true);
});

import { planCheckout, REUSE_CHECKOUT_S } from "../_shared/stripe.ts";

Deno.test("stripe: one open Checkout per customer — reuse a fresh one, expire every other", () => {
  const now = 1_800_000_000;
  const s = (id: string, ago: number, url: string | null = `https://checkout/${id}`) => ({ id, url, created: now - ago, status: "open" });
  assert.deepEqual(planCheckout([], now), { reuse: null, expire: [] });
  // Double click: the 20-second-old session is reused, nothing expired.
  const dbl = planCheckout([s("a", 20)], now);
  assert.equal(dbl.reuse?.id, "a"); assert.deepEqual(dbl.expire, []);
  // Old tab from yesterday + a fresh one: reuse the fresh one, expire the old (no second subscription / trial).
  const two = planCheckout([s("old", 80_000), s("new", 30)], now);
  assert.equal(two.reuse?.id, "new"); assert.deepEqual(two.expire, ["old"]);
  // Only stale ones: nothing to reuse, all expired before a new session is made.
  assert.deepEqual(planCheckout([s("x", REUSE_CHECKOUT_S), s("y", 5_000)], now), { reuse: null, expire: ["x", "y"] });
  // Completed sessions in the list are left alone; a session with no URL is never handed back.
  assert.deepEqual(planCheckout([{ ...s("done", 10), status: "complete" }, s("nourl", 10, null)], now), { reuse: null, expire: ["nourl"] });
});
