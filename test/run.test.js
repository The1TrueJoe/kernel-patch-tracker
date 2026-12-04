import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { run } from "../src/run.js";

const scan = (extra = {}) => ({
  generatedAt: "2026-12-04T00:00:00.000Z",
  authors: ["a@example.com"],
  since: "3 years ago",
  trees: [],
  summary: { total: 0, released: 0, mainline: 0, queued: 0, posted: 0 },
  warnings: [],
  patches: [],
  ...extra,
});

const outputIn = async () => path.join(await mkdtemp(path.join(tmpdir(), "kpt-")), "patches.json");

test("a first scan writes the file", async () => {
  const output = await outputIn();
  const { changed } = await run({ output }, { trackImpl: async () => scan() });
  assert.equal(changed, true);
  assert.equal(JSON.parse(await readFile(output, "utf8")).summary.total, 0);
});

/* The daily job commits whatever this writes, so a scan that found nothing new
   must not touch the file — otherwise the site rebuilds every day for nothing. */
test("a scan differing only in its timestamp leaves the file untouched", async () => {
  const output = await outputIn();
  await writeFile(output, `${JSON.stringify(scan({ generatedAt: "2026-12-01T00:00:00.000Z" }), null, 2)}\n`);

  const { changed } = await run({ output }, { trackImpl: async () => scan() });

  assert.equal(changed, false);
  assert.equal(JSON.parse(await readFile(output, "utf8")).generatedAt, "2026-12-01T00:00:00.000Z");
});

test("a patch moving from queued to released rewrites the file", async () => {
  const output = await outputIn();
  await writeFile(output, `${JSON.stringify(scan({ summary: { total: 1, released: 0 } }), null, 2)}\n`);

  const { changed, result } = await run(
    { output },
    { trackImpl: async () => scan({ summary: { total: 1, released: 1 } }) }
  );

  assert.equal(changed, true);
  assert.equal(result.summary.released, 1);
  assert.equal(JSON.parse(await readFile(output, "utf8")).summary.released, 1);
});

test("a corrupt existing file is replaced rather than trusted", async () => {
  const output = await outputIn();
  await writeFile(output, "{ not json");
  const { changed } = await run({ output }, { trackImpl: async () => scan() });
  assert.equal(changed, true);
});
