// GDPR export: which photos get download links (src/shared/exportPhotos.ts).
import nodeAssert from "node:assert/strict";
import { photoPathsFromExport, withPhotoLinks } from "../../../src/shared/exportPhotos.ts";

const U = "11111111-1111-1111-1111-111111111111";
Deno.test("export photos: stored photos of the user, each once; deleted evidence and foreign paths skipped", () => {
  const data = {
    proofs: [
      { id: "p1", storage_path: `${U}/t1/p1.jpg`, evidence_deleted_at: null },
      { id: "p2", storage_path: `${U}/t2/p2.jpg`, evidence_deleted_at: "2026-12-01T00:00:00Z" },
      { id: "p3", storage_path: `other/t3/p3.jpg`, evidence_deleted_at: null },
    ],
    proof_photos: [
      { proof_id: "p1", storage_path: `${U}/t1/p1.jpg` },
      { proof_id: "p1", storage_path: `${U}/t1/p1-2.jpg` },
      { proof_id: "p2", storage_path: `${U}/t2/p2-2.jpg` },
    ],
  };
  nodeAssert.deepEqual(photoPathsFromExport(data, U), [`${U}/t1/p1-2.jpg`, `${U}/t1/p1.jpg`]);
});
Deno.test("export photos: an old export without proof_photos still works; empty export gives nothing", () => {
  nodeAssert.deepEqual(photoPathsFromExport({ proofs: [{ id: "a", storage_path: `${U}/x.jpg` }] }, U), [`${U}/x.jpg`]);
  nodeAssert.deepEqual(photoPathsFromExport(null, U), []);
});
Deno.test("export photos: links are added without touching the rest; failures are counted", () => {
  const out = withPhotoLinks({ format: "v2" }, [{ path: "a", url: "https://x" }, { path: "b", url: null, error: "link_failed" }], new Date("2026-12-07T00:00:00Z"));
  nodeAssert.equal((out as unknown as { format: string }).format, "v2");
  nodeAssert.equal(out.photo_downloads.count, 1);
  nodeAssert.equal(out.photo_downloads.failed, 1);
  nodeAssert.equal(out.photo_downloads.expires_at, "2026-12-10T00:00:00.000Z");
});
