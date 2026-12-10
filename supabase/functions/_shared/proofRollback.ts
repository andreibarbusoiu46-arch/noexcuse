// verify-proof: undo a submission that failed after the capture session was claimed but before the AI was
// asked (a storage upload or a database insert failed). A technical failure must never cost the user the
// capture: the session is released so the same photos can be sent again, and nothing half-stored remains.
// Every step runs even if an earlier one fails; failures are returned for logging, never thrown.

export interface RollbackDeps {
  removeFiles(paths: string[]): Promise<string | null>;
  /** Deletes the proof row (its proof_items and signatures cascade). */
  deleteProof(proofId: string): Promise<string | null>;
  /** Clears used_at, but only if it is still the value this request set. */
  releaseSession(sessionId: string, usedAt: string): Promise<string | null>;
}

export async function rollbackSubmission(
  deps: RollbackDeps, a: { proofId: string; sessionId: string; usedAt: string; uploaded: string[]; proofInserted: boolean },
): Promise<string[]> {
  const errors: string[] = [];
  const step = async (name: string, f: () => Promise<string | null>) => {
    try {
      const e = await f();
      if (e) errors.push(`${name}: ${e}`);
    } catch (e) {
      errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  if (a.proofInserted) await step("delete_proof", () => deps.deleteProof(a.proofId));
  if (a.uploaded.length) await step("remove_files", () => deps.removeFiles(a.uploaded));
  await step("release_session", () => deps.releaseSession(a.sessionId, a.usedAt));
  return errors;
}
