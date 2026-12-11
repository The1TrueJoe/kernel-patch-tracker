import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { fetchPatches, prunePatches } from "../src/patchfile.js";

const dir = async (files = {}) => {
  const base = await mkdtemp(path.join(tmpdir(), "kpt-prune-"));
  for (const [name, body] of Object.entries(files)) await writeFile(path.join(base, name), body);
  return base;
};

const names = async (base) => (await readdir(base)).sort();

/* The case this exists for: a four-patch series resent leaves the bodies of the
   version before it on disk, because the row keeps the newest message-id. */
test("a body no patch refers to any more is deleted", async () => {
  const base = await dir({
    "20261203-e1000-phylink-v3-1-aaaaaaaaaaaa_telaak.dev.patch": "old\n",
    "20261210-e1000-phylink-v4-1-bbbbbbbbbbbb_telaak.dev.patch": "new\n",
  });

  const { removed } = await prunePatches([{ patch: "20261210-e1000-phylink-v4-1-bbbbbbbbbbbb_telaak.dev.patch" }], {
    dir: base,
  });

  assert.deepEqual(removed, ["20261203-e1000-phylink-v3-1-aaaaaaaaaaaa_telaak.dev.patch"]);
  assert.deepEqual(await names(base), ["20261210-e1000-phylink-v4-1-bbbbbbbbbbbb_telaak.dev.patch"]);
});

/* A run that found nothing is a broken run. Reading it as "delete them all" is
   the one failure here that cannot be undone by running again. */
test("an empty report prunes nothing", async () => {
  const base = await dir({ "20261210-x-v1-1-abcabcabcabc_telaak.dev.patch": "body\n" });

  for (const reported of [[], [{ patch: null }], undefined]) {
    const { removed } = await prunePatches(reported, { dir: base });
    assert.deepEqual(removed, []);
  }
  assert.equal((await names(base)).length, 1);
});

/* The directory belongs to the caller, and this tool only ever wrote files
   whose name survives safeName unchanged. Everything else is somebody else's. */
test("only a name this tool could have written is a candidate", async () => {
  const base = await dir({
    "notes.txt": "mine\n",
    "README.md": "mine\n",
    "a patch with spaces.patch": "not ours\n",
    "@odd.patch": "not ours\n",
    "20261210-x-v1-1-abcabcabcabc_telaak.dev.patch": "ours, and stale\n",
  });
  await mkdir(path.join(base, "sub.patch"));

  const { removed } = await prunePatches([{ patch: "kept.patch" }], { dir: base });

  assert.deepEqual(removed, ["20261210-x-v1-1-abcabcabcabc_telaak.dev.patch"]);
  assert.deepEqual(await names(base), ["@odd.patch", "README.md", "a patch with spaces.patch", "notes.txt", "sub.patch"]);
});

test("a missing directory is not an error", async () => {
  const { removed } = await prunePatches([{ patch: "x.patch" }], { dir: path.join(tmpdir(), "kpt-absent-dir") });
  assert.deepEqual(removed, []);
});

/* Pruning runs after fetching, so a body written by this very run is never a
   candidate for deletion by it. */
test("fetchPatches prunes what it did not just write, and only when asked", async () => {
  const stale = "20261203-old-v1-1-aaaaaaaaaaaa_telaak.dev.patch";
  const fresh = "20261210-new-v2-1-bbbbbbbbbbbb_telaak.dev.patch";

  const fetchImpl = async () => ({
    ok: true,
    text: async () => "Subject: [PATCH] x\n\nThe commit message.\n\ndiff --git a/x b/x\n",
  });

  const kept = () => [{ lore: `https://lore.kernel.org/all/20261210-new-v2-1-bbbbbbbbbbbb@telaak.dev/`, author: {} }];

  const off = await dir({ [stale]: "old\n" });
  await fetchPatches(kept(), { dir: off, fetchImpl, delayMs: 0 });
  assert.deepEqual(await names(off), [stale, fresh], "default leaves the directory alone");

  const on = await dir({ [stale]: "old\n" });
  const result = await fetchPatches(kept(), { dir: on, fetchImpl, delayMs: 0, prune: true });
  assert.deepEqual(result.removed, [stale]);
  assert.deepEqual(await names(on), [fresh], "the body it just wrote survives its own prune");
});
