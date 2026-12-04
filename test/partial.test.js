import assert from "node:assert/strict";
import test from "node:test";
import { track } from "../src/track.js";

/* An unreachable tree must stop the run, not quietly demote its patches to
   "posted" and overwrite a correct file with a wrong one. */
test("an unreadable tree fails the run instead of downgrading statuses", async () => {
  await assert.rejects(
    track({
      authors: ["ada@example.com"],
      trees: ["gone=https://127.0.0.1:1/nope.git"],
      cacheDir: "/tmp/kpt-partial-test",
      includeLore: false,
    }),
    /Refusing to publish a downgraded result/
  );
});

test("allow-partial accepts it deliberately", async () => {
  const result = await track({
    authors: ["ada@example.com"],
    trees: ["gone=https://127.0.0.1:1/nope.git"],
    cacheDir: "/tmp/kpt-partial-test",
    includeLore: false,
    allowPartial: true,
  });
  assert.equal(result.trees[0].ok, false);
  assert.ok(result.warnings.length > 0);
});
