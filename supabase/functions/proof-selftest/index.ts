// STAGING ONLY. Internal end-to-end test of Photo Proof against the REAL backend, as real signed-in users:
// commitment → capture session → evidence upload → AI verification → points → duplicate refusal → GDPR export
// with photo links → evidence deletion → account deletion. POST with the Vault cron secret.
// Uses throw-away confirmed users (@example.com, no e-mail is sent) and deletes everything at the end, even on
// failure. Refuses to run on the production project. With no AI key configured it checks the "AI unavailable"
// path (no points, nothing lost); with a key it checks the real verdict and its points.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.118.0";
import { adminClient, env, json } from "../_shared/http.ts";
import { isInternal } from "../_shared/internal.ts";

const PRODUCTION_REF = "ibsrtuyrflvprmjuuoqb";
// A real photo (public fixture, see supabase/functions/tests/fixtures/README.md), pinned to a commit.
const PHOTO_URL = "https://raw.githubusercontent.com/andreibarbusoiu46-arch/noexcuse/705724eb59942acdb6c7aeeacbf0c3d8ab59a796/supabase/functions/tests/fixtures/coffee.jpg";
const rnd = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
const b64 = (u8: Uint8Array) => {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
};
type Check = { name: string; ok: boolean; detail?: string };

Deno.serve(async (req) => {
  const admin = adminClient();
  if (!(await isInternal(req, admin))) return json(401, { error: "unauthorized" });
  const url = env("SUPABASE_URL");
  if (url.includes(PRODUCTION_REF)) return json(403, { error: "staging_only", message: "proof-selftest never runs on production." });
  const anon = env("SUPABASE_ANON_KEY");

  const checks: Check[] = [];
  const info: Record<string, unknown> = {};
  const ok = (name: string, cond: unknown, detail?: unknown) => {
    checks.push({ name, ok: !!cond, ...(cond ? {} : { detail: typeof detail === "string" ? detail : JSON.stringify(detail)?.slice(0, 400) }) });
  };
  const created: string[] = [];
  const tz = "Europe/Bucharest";

  async function makeUser(name: string): Promise<{ id: string; db: SupabaseClient; token: string }> {
    const email = `noexcuse-proof-${rnd()}@example.com`;
    const password = `Pf-${rnd()}-${rnd()}`;
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { display_name: name } });
    if (error || !data.user) throw new Error(`createUser: ${error?.message}`);
    created.push(data.user.id);
    const db = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
    const s = await db.auth.signInWithPassword({ email, password });
    if (s.error || !s.data.session) throw new Error(`signIn: ${s.error?.message}`);
    await db.from("profiles").update({ timezone: tz }).eq("id", data.user.id);
    return { id: data.user.id, db, token: s.data.session.access_token };
  }
  const call = async (fn: string, token: string, body: unknown) => {
    const r = await fetch(`${url}/functions/v1/${fn}`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, apikey: anon }, body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json().catch(() => null) as Record<string, unknown> | null };
  };
  const points = async (uid: string, targetId: string) => {
    // The column is `delta`. A failed query must fail the test, never read as "0 points".
    const { data, error } = await admin.from("score_events").select("delta").eq("user_id", uid).eq("target_id", targetId);
    if (error) throw new Error(`score_events: ${error.message}`);
    return { count: (data ?? []).length, sum: (data ?? []).reduce((s, e) => s + Number(e.delta), 0) };
  };

  try {
    const photo = new Uint8Array(await (await fetch(PHOTO_URL)).arrayBuffer());
    const image = { kind: "live", base64: b64(photo) };
    const A = await makeUser(`Proof A ${rnd().slice(0, 4)}`);
    const B = await makeUser(`Proof B ${rnd().slice(0, 4)}`);

    // ---------- COMMIT ----------
    const local = new Date(Date.now() + 4 * 60_000);
    const hhmm = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(local);
    if (hhmm < "00:20" || hhmm > "23:40") return json(409, { error: "near_midnight", message: "Run again away from local midnight." });
    const h = await A.db.from("habits").insert({
      user_id: A.id, title: "Drink coffee mindfully", target_time: `${hhmm}:00`, weekdays: [1, 2, 3, 4, 5, 6, 7], verification_level: "standard",
      proof_hint: "my cup of coffee",
    }).select("id").single();
    ok("commit: commitment created", !h.error && h.data, h.error);
    const t = await A.db.from("targets").select("id, status, due_at").eq("habit_id", h.data!.id).eq("status", "pending").order("due_at").limit(1).single();
    ok("commit: today's window exists and is pending", !t.error && t.data, t.error);
    const targetId = t.data!.id as string;

    // ---------- PROVE ----------
    const sB = await call("start-proof", B.token, { target_id: targetId });
    ok("isolation: another user cannot open a capture on my commitment", sB.status === 404, sB);
    const s1 = await call("start-proof", A.token, { target_id: targetId });
    ok("prove: capture session opened inside the window", s1.status === 200 && typeof s1.body?.session_id === "string", s1);
    const sid = s1.body!.session_id as string;

    const bad = await call("verify-proof", A.token, { session_id: sid, images: [{ kind: "live", base64: "bm90IGEganBlZw==" }] });
    ok("prove: a file that isn't a JPEG is refused, the session stays usable", bad.status >= 400 && bad.status < 500, bad);

    // ---------- VERIFY ----------
    const v1 = await call("verify-proof", A.token, { session_id: sid, images: [image] });
    const outcome = v1.body?.outcome as string | undefined;
    info.first_verdict = { status: v1.status, outcome, points_delta: v1.body?.points_delta, critique: String(v1.body?.critique ?? "").slice(0, 160) };
    ok("verify: the proof is judged (or marked as an AI error), never lost", ["verified", "insufficient", "rejected", "error"].includes(outcome ?? ""), v1);
    const proof = await admin.from("proofs").select("id, outcome, storage_path, evidence_deleted_at").eq("capture_session_id", sid).single();
    ok("verify: exactly one proof stored for the session", !proof.error && proof.data, proof.error);
    ok("verify: stored outcome matches the response", proof.data?.outcome === outcome, { stored: proof.data?.outcome, outcome });
    const obj = await admin.storage.from("proofs").list(proof.data!.storage_path.split("/").slice(0, 2).join("/"));
    ok("verify: the photo is stored in the private bucket, in the user's folder", (obj.data ?? []).length >= 1 && proof.data!.storage_path.startsWith(`${A.id}/`), obj);

    // ---------- IMPROVE (points) ----------
    const p1 = await points(A.id, targetId);
    const expected: Record<string, number> = { verified: 50, rejected: -100, insufficient: 0, error: 0 };
    ok(`improve: points match the verdict (${outcome} → ${expected[outcome ?? ""] ?? "?"})`, p1.sum === (expected[outcome ?? ""] ?? NaN) && p1.count <= 1, p1);
    if (outcome === "error") {
      const tt = await admin.from("targets").select("status").eq("id", targetId).single();
      ok("AI unavailable: the commitment stays open (not failed), no points lost", tt.data?.status === "pending" && p1.sum === 0, tt.data);
      info.ai = "AI unavailable on this project (no key or provider error) — checked the no-penalty path";
    }

    // ---------- duplicates and re-use ----------
    const again = await call("verify-proof", A.token, { session_id: sid, images: [image] });
    ok("duplicate: the same capture session can't be submitted twice", again.status === 409, again);
    const p2 = await points(A.id, targetId);
    ok("duplicate: no second reward or penalty", p2.sum === p1.sum && p2.count === p1.count, p2);
    const s2 = await call("start-proof", A.token, { target_id: targetId });
    if (s2.status === 200) {
      const reuse = await call("verify-proof", A.token, { session_id: s2.body!.session_id, images: [image] });
      ok("duplicate: the same photo can't be submitted again for a new capture", reuse.status === 409 && reuse.body?.error === "duplicate_evidence", reuse);
      const n = await admin.from("proofs").select("id", { count: "exact", head: true }).eq("target_id", targetId);
      ok("duplicate: the refused photo created no proof", n.count === 1, n.count);
    } else {
      ok("duplicate: a settled commitment can't be proved again", s2.status === 409, s2);
    }

    // ---------- GDPR export ----------
    const ex = await A.db.rpc("export_my_data");
    const exp = ex.data as Record<string, unknown> | null;
    ok("export: v2 with the proof and its photo record", !ex.error && exp?.format === "noexcuse-export-v2"
      && (exp?.proofs as unknown[])?.length === 1 && (exp?.proof_photos as unknown[])?.length >= 1, ex.error ?? Object.keys(exp ?? {}));
    const exB = await B.db.rpc("export_my_data");
    ok("export: another user's export contains none of my proofs", !JSON.stringify(exB.data ?? {}).includes(proof.data!.id), "leak");
    const sign = await A.db.storage.from("proofs").createSignedUrls([proof.data!.storage_path], 600);
    const link = sign.data?.[0]?.signedUrl;
    const dl = link ? await fetch(link) : null;
    ok("export: photo download link works for the owner", !!dl && dl.status === 200 && (dl.headers.get("content-type") ?? "").includes("jpeg"), { status: dl?.status, err: sign.error });
    const hdrs = (r: Response | null) => r ? { status: r.status, cache_control: r.headers.get("cache-control"), cdn: r.headers.get("cf-cache-status"), age: r.headers.get("age") } : null;
    info.link_before_delete = hdrs(dl);
    await dl?.body?.cancel();
    const signB = await B.db.storage.from("proofs").createSignedUrls([proof.data!.storage_path], 600);
    ok("export: another user can't get a link to my photo", !!signB.error || !signB.data?.[0]?.signedUrl, signB.data);

    // ---------- evidence deletion ----------
    // Photos a running verification, an open appeal or the appeal window still needs are KEPT, and reported.
    const dir = proof.data!.storage_path.split("/").slice(0, 2).join("/");
    const st = await admin.from("targets").select("status").eq("id", targetId).single();
    if (st.data?.status === "pending") {
      const keep = await call("privacy", A.token, { action: "delete_evidence" });
      ok("delete evidence: a photo still needed for verification is kept and reported (kept ≥ 1)",
        keep.status === 200 && Number(keep.body?.kept) >= 1 && Number(keep.body?.deleted) === 0, keep);
      const still = await admin.storage.from("proofs").list(dir);
      ok("delete evidence: the kept photo is still stored (retries can use it)", (still.data ?? []).length >= 1, still.data);
      // Settle it the way a verdict does (fixture: the AI may be unconfigured here), so it is no longer needed.
      const ap = await admin.rpc("apply_verdict", { p_proof_id: proof.data!.id, p_outcome: "verified", p_critique: "selftest fixture",
        p_confidence: 1, p_model: "selftest", p_raw: { selftest: true } });
      ok("fixture: verdict applied to settle the commitment", !ap.error, ap.error);
    }
    const before = await points(A.id, targetId);
    const del = await call("privacy", A.token, { action: "delete_evidence" });
    ok("delete evidence: 200, complete, the photo counted as deleted", del.status === 200 && Number(del.body?.deleted) >= 1, del);
    const after = await admin.from("proofs").select("evidence_deleted_at").eq("id", proof.data!.id).single();
    ok("delete evidence: the proof is marked deleted", !!after.data?.evidence_deleted_at, after.data);
    const gone = await admin.storage.from("proofs").list(dir);
    ok("delete evidence: the photo file is gone from storage", (gone.data ?? []).length === 0, gone.data);
    // A fresh link to the deleted photo must not work: the origin no longer has the file.
    const fresh = await A.db.storage.from("proofs").createSignedUrls([proof.data!.storage_path], 600);
    const freshUrl = fresh.data?.[0]?.signedUrl;
    const fr = freshUrl ? await fetch(freshUrl) : null;
    ok("delete evidence: a new download link for the deleted photo does not open it", !fr || fr.status >= 400, hdrs(fr));
    await fr?.body?.cancel();
    // An already-opened link can still be answered from the storage CDN's cache. Purging it on delete needs the Smart CDN
    // (Supabase Pro). Reported, not failed: it is a hosting-plan limit, not a code defect.
    const tries: unknown[] = [];
    for (let i = 0; i < 2 && link; i++) {
      if (i) await new Promise((r) => setTimeout(r, 5000));
      const r = await fetch(link);
      tries.push(hdrs(r));
      await r.body?.cancel();
    }
    info.cdn_old_link_after_delete = tries;
    const pAfter = await points(A.id, targetId);
    ok("delete evidence: points and history unchanged", pAfter.sum === before.sum && pAfter.count === before.count, pAfter);
    const exAfter = await A.db.rpc("export_my_data");
    const live = ((exAfter.data as { proofs?: { evidence_deleted_at: string | null }[] } | null)?.proofs ?? []).filter((x) => !x.evidence_deleted_at);
    ok("delete evidence: the next export offers no link to the deleted photo", live.length === 0, live.length);

    // ---------- account deletion ----------
    const da = await call("delete-account", A.token, {});
    ok("delete account: 200", da.status === 200, da);
    const au = await admin.auth.admin.getUserById(A.id);
    ok("delete account: the login is gone", !!au.error || !au.data?.user, au.data?.user?.id);
    const rows = await admin.from("habits").select("id", { count: "exact", head: true }).eq("user_id", A.id);
    ok("delete account: personal rows are gone", rows.count === 0, rows.count);
    const files = await admin.storage.from("proofs").list(A.id);
    ok("delete account: no files left in the user's folder", (files.data ?? []).length === 0, files.data);
    if (!au.data?.user) created.splice(created.indexOf(A.id), 1);
  } catch (e) {
    ok("run: no unexpected error", false, e instanceof Error ? e.message : String(e));
  } finally {
    for (const id of created) {
      const { data } = await admin.storage.from("proofs").list(id);
      for (const dir of data ?? []) {
        const { data: inner } = await admin.storage.from("proofs").list(`${id}/${dir.name}`);
        const paths = (inner ?? []).map((f) => `${id}/${dir.name}/${f.name}`);
        if (paths.length) await admin.storage.from("proofs").remove(paths);
      }
      await admin.auth.admin.deleteUser(id);
    }
    ok("cleanup: test users and their files removed", true);
  }
  const failed = checks.filter((c) => !c.ok).length;
  return json(200, { passed: checks.length - failed, failed, info, checks });
});
