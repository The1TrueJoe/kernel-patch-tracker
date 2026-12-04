import assert from "node:assert/strict";
import test from "node:test";

import { resolveTree, resolveTrees } from "../src/trees.js";

test("a known name resolves, and only mainline carries release tags", () => {
  assert.equal(resolveTree("mainline").tags, true);
  assert.equal(resolveTree("net-next").tags, false);
  assert.match(resolveTree("net-next").url, /netdev\/net-next\.git$/);
});

test("name=url, with an optional ref", () => {
  const tree = resolveTree("mine=https://example.com/linux.git#for-next");
  assert.deepEqual(tree, {
    name: "mine",
    url: "https://example.com/linux.git",
    refs: ["for-next"],
    tags: false,
  });
});

test("a bare URL takes its name from the last path element", () => {
  assert.equal(resolveTree("https://example.com/scm/linux/thing.git").name, "thing");
});

test("an unknown bare name is an error rather than a silent miss", () => {
  assert.throws(() => resolveTree("not-a-tree"), /Unknown tree/);
});

test("a later entry overrides an earlier one of the same name", () => {
  const trees = resolveTrees(["mainline", "mainline=https://example.com/fork.git"]);
  assert.equal(trees.length, 1);
  assert.equal(trees[0].url, "https://example.com/fork.git");
});

/* Release tags follow the name, not the URL: pointing "mainline" at a mirror
   still means the tree whose tags are kernel releases, and a subsystem tree
   named anything else never is, however its vX.Y tags look. */
test("the tree called mainline carries release tags, whatever its URL", () => {
  assert.equal(resolveTree("mainline=https://example.com/mirror/linux.git").tags, true);
  assert.equal(resolveTree("https://example.com/scm/mainline.git").tags, true);
  assert.equal(resolveTree("vendor=https://example.com/vendor/linux.git").tags, false);
  assert.equal(resolveTree("linux-next").tags, false);
});

/* A maintainer tree's HEAD is often a stale default branch while the work sits
   on a named one, so scanning the default would report applied patches as still
   awaiting review. Staging branches come first, being where work lands soonest. */
test("maintainer trees name the branches work is actually applied to", () => {
  assert.deepEqual(resolveTree("usb").refs, ["usb-testing", "usb-next"]);
  assert.deepEqual(resolveTree("iio").refs, ["testing", "togreg", "fixes-togreg"]);
  assert.deepEqual(resolveTree("asoc").refs, ["for-next"]);
  assert.deepEqual(resolveTree("mainline").refs, ["master"]);
});

test("an explicit #ref overrides the known branches", () => {
  assert.deepEqual(resolveTree("usb#usb-linus").refs, ["usb-linus"]);
});
