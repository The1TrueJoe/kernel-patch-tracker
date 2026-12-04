import assert from "node:assert/strict";
import test from "node:test";

import { nextRelease } from "../src/track.js";

test("the release after an rc is that rc's own release, not the one after it", () => {
  assert.equal(nextRelease("v7.5-rc3"), "v7.5");
  assert.equal(nextRelease("v7.5-rc1"), "v7.5");
});

test("between cycles the next release is a guess from the last tag", () => {
  assert.equal(nextRelease("v7.4"), "v7.5");
  assert.equal(nextRelease("v7.9"), "v7.10");
});

test("no tag means no prediction rather than a wrong one", () => {
  assert.equal(nextRelease(null), null);
  assert.equal(nextRelease("some-random-tag"), null);
});
