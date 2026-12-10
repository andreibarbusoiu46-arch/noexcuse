// Client-side evidence resizing (src/shared/imageSize.ts).
import nodeAssert from "node:assert/strict";
import { evidenceResize } from "../../../src/shared/imageSize.ts";

Deno.test("image size: phone photos are scaled to 1280 px wide (portrait and landscape)", () => {
  nodeAssert.deepEqual(evidenceResize(3024, 4032), { width: 1280 });
  nodeAssert.deepEqual(evidenceResize(4032, 3024), { width: 1280 });
});
Deno.test("image size: small images are left alone", () => {
  nodeAssert.equal(evidenceResize(1179, 2556), null);
  nodeAssert.equal(evidenceResize(800, 600), null);
});
Deno.test("image size: a long scrolling screenshot is capped by height", () => {
  nodeAssert.deepEqual(evidenceResize(1080, 20000), { height: 2560 });
  nodeAssert.deepEqual(evidenceResize(2000, 30000), { height: 2560 });
});
Deno.test("image size: missing dimensions never break the upload", () => {
  nodeAssert.equal(evidenceResize(0, 0), null);
  nodeAssert.equal(evidenceResize(NaN, 100), null);
});
