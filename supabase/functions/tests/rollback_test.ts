// verify-proof: a technical failure after the session is claimed is fully undone (_shared/proofRollback.ts).
import nodeAssert from "node:assert/strict";
import { rollbackSubmission } from "../_shared/proofRollback.ts";

function deps(fail: Partial<Record<"files" | "proof" | "session", string | Error>> = {}) {
  const calls: string[] = [];
  const run = (k: "files" | "proof" | "session", label: string) => async () => {
    calls.push(label);
    const f = fail[k];
    if (f instanceof Error) throw f;
    return f ?? null;
  };
  return {
    calls,
    d: {
      removeFiles: (p: string[]) => run("files", `remove:${p.join(",")}`)(),
      deleteProof: (id: string) => run("proof", `delete:${id}`)(),
      releaseSession: (id: string, at: string) => run("session", `release:${id}@${at}`)(),
    },
  };
}

Deno.test("rollback: upload failure after one file — the file is removed and the session released", async () => {
  const { calls, d } = deps();
  const errs = await rollbackSubmission(d, { proofId: "p", sessionId: "s", usedAt: "t", uploaded: ["u/a.jpg"], proofInserted: false });
  nodeAssert.deepEqual(errs, []);
  nodeAssert.deepEqual(calls, ["remove:u/a.jpg", "release:s@t"]);
});

Deno.test("rollback: insert failure after the proof row — row deleted, files removed, session released", async () => {
  const { calls, d } = deps();
  await rollbackSubmission(d, { proofId: "p", sessionId: "s", usedAt: "t", uploaded: ["u/a.jpg", "u/a-1.jpg"], proofInserted: true });
  nodeAssert.deepEqual(calls, ["delete:p", "remove:u/a.jpg,u/a-1.jpg", "release:s@t"]);
});

Deno.test("rollback: every step runs even when earlier ones fail; failures are reported, not thrown", async () => {
  const { calls, d } = deps({ proof: "db down", files: new Error("storage down") });
  const errs = await rollbackSubmission(d, { proofId: "p", sessionId: "s", usedAt: "t", uploaded: ["u/a.jpg"], proofInserted: true });
  nodeAssert.equal(calls.length, 3);
  nodeAssert.deepEqual(errs, ["delete_proof: db down", "remove_files: storage down"]);
});

Deno.test("rollback: nothing stored yet — only the session is released", async () => {
  const { calls, d } = deps();
  await rollbackSubmission(d, { proofId: "p", sessionId: "s", usedAt: "t", uploaded: [], proofInserted: false });
  nodeAssert.deepEqual(calls, ["release:s@t"]);
});
