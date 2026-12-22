import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { track } from "../src/track.js";

const git = promisify(execFile);

const CARRIED = "MIPS: siflower: Override the kmalloc alignment";
const MINE = "MIPS: configs: Add sf19a2890_defconfig";
const THEIRS = "mtd: spinand: winbond: add W25N02KV";

/**
 * A tree holding all three: the patch I carried, one of my own, and one of the
 * carried author's that has nothing to do with me.
 *
 * `git am` preserves the author, so the carried patch and their unrelated one
 * are both committed under their address, exactly as a maintainer's tree has
 * them.
 */
async function tree() {
  const dir = await mkdtemp(path.join(tmpdir(), "kpt-carried-"));
  const run = (...args) => git("git", args, { cwd: dir });
  await run("init", "-q", "--initial-branch=master", ".");
  await run("config", "user.name", "Thomas Bogendoerfer");
  await run("config", "user.email", "tsbogend@alpha.franken.de");

  const commit = (subject, name, email) =>
    run("commit", "-q", "--allow-empty", "-m", subject, `--author=${name} <${email}>`);

  await commit(THEIRS, "Chuanhong Guo", "gch981213@gmail.com");
  await commit(CARRIED, "Chuanhong Guo", "gch981213@gmail.com");
  await commit(MINE, "Ada Lovelace", "ada@example.com");
  await run("tag", "v7.5");
  return dir;
}

const entry = (subject, slug) => `
  <entry>
    <title>[PATCH v3] ${subject}</title>
    <link href="https://lore.kernel.org/all/20261126-${slug}-v3-1-1f808d38ab37@example.com/"/>
    <updated>2026-11-26T19:21:42Z</updated>
    <author><name>Ada Lovelace</name><email>ada@example.com</email></author>
  </entry>`;

const ATOM = `<?xml version="1.0"?><feed>${entry(CARRIED, "carried")}${entry(MINE, "mine")}</feed>`;

/** The carried patch's body names its real author on the first line; mine does not. */
const body = (subject) =>
  [
    `Subject: [PATCH v3] ${subject}`,
    "From: Ada Lovelace <ada@example.com>",
    "",
    subject === CARRIED ? "From: Chuanhong Guo <gch981213@gmail.com>\n" : "",
    "The commit message.",
    "",
    "diff --git a/x b/x",
  ].join("\n");

const fetchImpl = async (url) => {
  const href = String(url);
  if (!href.includes("/raw")) return { ok: true, status: 200, text: async () => ATOM };
  const subject = href.includes("carried") ? CARRIED : MINE;
  return { ok: true, text: async () => body(subject) };
};

const run = async () =>
  track({
    authors: ["ada@example.com"],
    trees: [`local=${await tree()}`],
    cacheDir: await mkdtemp(path.join(tmpdir(), "kpt-carried-cache-")),
    filter: "none",
    patchDir: await mkdtemp(path.join(tmpdir(), "kpt-carried-bodies-")),
    fetchImpl,
  });

const find = (result, subject) => result.patches.find((patch) => patch.subject === subject);

/* The bug this fixes: lore finds the patch because I sent it, no tree scan by
   my address can ever find it again, and it reads as awaiting review for ever. */
test("a patch I carried is found in the tree under the address of whoever wrote it", async () => {
  const result = await run();

  const carried = find(result, CARRIED);
  assert.ok(carried, "the carried patch is reported");
  assert.deepEqual(carried.carried, { name: "Chuanhong Guo", email: "gch981213@gmail.com" });
  assert.notEqual(carried.status, "posted", "it is no longer stuck at posted");
  assert.deepEqual(
    carried.trees.map((t) => t.name),
    ["local"]
  );
});

/* My own patch must come out of the same run unchanged. */
test("my own patches are unaffected", async () => {
  const result = await run();

  const mine = find(result, MINE);
  assert.ok(mine);
  assert.equal(mine.carried, undefined);
  assert.deepEqual(
    mine.trees.map((t) => t.name),
    ["local"]
  );
});

/**
 * The reason this looks for a known posting rather than just adding the address
 * to the author list: naming a contributor in `authors` would adopt everything
 * they have ever written.
 */
test("the carried author's own unrelated work is not reported as mine", async () => {
  const result = await run();

  assert.equal(find(result, THEIRS), undefined, `${THEIRS} is not ours to report`);
  assert.deepEqual(result.patches.map((patch) => patch.subject).sort(), [MINE, CARRIED].sort());
});

/* With no carried patch in the results there is nothing to look for, and the
   second pass must not run at all. */
test("a run with nothing carried does not scan for anybody else", async () => {
  const log = [];
  await track({
    authors: ["ada@example.com"],
    trees: [`local=${await tree()}`],
    cacheDir: await mkdtemp(path.join(tmpdir(), "kpt-carried-cache-")),
    filter: "none",
    includeLore: false,
    log: (message) => log.push(message),
  });

  assert.ok(!log.some((line) => line.startsWith("carried:")), "no carried pass was run");
});
