import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { track } from "../src/track.js";

const git = promisify(execFile);

/** A tree with one patch by `ada`, which is what the scan half will find. */
async function tree() {
  const dir = await mkdtemp(path.join(tmpdir(), "kpt-guard-tree-"));
  const run = (...args) => git("git", args, { cwd: dir });
  await run("init", "-q", "--initial-branch=master", ".");
  await run("config", "user.name", "Ada Lovelace");
  await run("config", "user.email", "ada@example.com");
  await run("commit", "-q", "--allow-empty", "-m", "net: dsa: b53: add LED support");
  await run("tag", "v7.5");
  return dir;
}

const ATOM = `<?xml version="1.0"?><feed>
  <entry>
    <title>[PATCH] net: dsa: b53: add LED support</title>
    <link href="https://lore.kernel.org/all/20261116-b53-leds-v1-1-abcabcabcabc@example.com/"/>
    <updated>2026-11-16T00:00:00Z</updated>
    <author><name>Ada Lovelace</name><email>ada@example.com</email></author>
  </entry>
</feed>`;

const BODY = "Subject: [PATCH] net: dsa: b53: add LED support\nFrom: Ada <ada@example.com>\n\nThe commit message.\n\ndiff --git a/x b/x\n";

/**
 * One author's lore search succeeds and the other's fails.
 *
 * That combination is the only one that reaches the guard: when every search
 * fails no patch has a lore link at all, so the empty keep set stops the prune
 * before the guard is consulted.
 */
const halfBrokenLore = async (url) => {
  const href = String(url);
  if (href.includes("/raw")) return { ok: true, text: async () => BODY };
  if (href.includes("broken%40example.com") || href.includes("broken@example.com")) {
    throw new Error("lore is having a day");
  }
  return { ok: true, status: 200, text: async () => ATOM };
};

const names = async (dir) => (await readdir(dir)).sort();

test("a failed lore search prunes nothing, however stale the bodies look", async () => {
  const patchDir = await mkdtemp(path.join(tmpdir(), "kpt-guard-dir-"));
  const stale = "20260101-something-v1-1-ffffffffffff_example.com.patch";
  await writeFile(path.join(patchDir, stale), "a body from an earlier run\n");

  const result = await track({
    authors: ["ada@example.com", "broken@example.com"],
    trees: [`local=${await tree()}`],
    cacheDir: await mkdtemp(path.join(tmpdir(), "kpt-guard-cache-")),
    filter: "none",
    patchDir,
    fetchImpl: halfBrokenLore,
  });

  assert.ok(
    result.warnings.some((w) => w.includes("lore search for broken@example.com")),
    "the failed search is reported"
  );
  assert.equal(result.pruned, 0, "nothing was pruned");
  assert.ok((await names(patchDir)).includes(stale), "the body that looked stale is still there");
  // And the run still did its job: the patch it did find has its body.
  assert.equal(result.patches.length, 1);
  assert.ok(result.patches[0].patch, "the patch it found has a body");
});

test("with every lore search working, the same stale body is pruned", async () => {
  const patchDir = await mkdtemp(path.join(tmpdir(), "kpt-guard-dir-"));
  const stale = "20260101-something-v1-1-ffffffffffff_example.com.patch";
  await writeFile(path.join(patchDir, stale), "a body from an earlier run\n");

  const result = await track({
    authors: ["ada@example.com"],
    trees: [`local=${await tree()}`],
    cacheDir: await mkdtemp(path.join(tmpdir(), "kpt-guard-cache-")),
    filter: "none",
    patchDir,
    fetchImpl: halfBrokenLore,
  });

  assert.deepEqual(result.warnings, []);
  assert.equal(result.pruned, 1);
  assert.ok(!(await names(patchDir)).includes(stale), "the stale body is gone");
  assert.equal(result.patches.length, 1);
});
