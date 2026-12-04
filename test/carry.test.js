import assert from "node:assert/strict";
import test from "node:test";

import { carryForward } from "../src/track.js";
import { isTerminal, patchKey } from "../src/patch.js";

const released = {
  subject: "net: dsa: b53: add LED support",
  author: { name: "Ada", email: "ada@example.com" },
  authorDate: "2024-03-02T10:00:00Z",
  status: "released",
  release: "v6.9",
  trees: [{ name: "mainline", sha: "aaa", commitDate: "2024-03-20T10:00:00Z" }],
};
const queued = { ...released, subject: "iio: adc: still in flight", status: "queued", release: null };
const posted = { ...released, subject: "asoc: only on the list", status: "posted", release: null };

const previous = {
  authors: ["ada@example.com"],
  trees: [{ name: "mainline" }, { name: "net-next" }],
  patches: [released, queued, posted],
};
const trees = [{ name: "mainline" }, { name: "net-next" }];
const authors = ["ada@example.com"];

test("only a released patch is final", () => {
  assert.equal(isTerminal(released), true);
  assert.equal(isTerminal(queued), false);
  assert.equal(isTerminal(posted), false);
  // "released" without a release is not a settled answer.
  assert.equal(isTerminal({ status: "released", release: null }), false);
});

test("a released patch carries forward; everything in flight is re-derived", () => {
  const carried = carryForward({ previous, authors, trees, refresh: false });
  assert.equal(carried.length, 1);
  assert.equal(carried[0].subject, released.subject);
});

/* A maintainer can drop a queued patch as easily as merge it. Carrying that
   forward would leave a row on the page no tree agrees with any more. */
test("a queued patch is never carried forward", () => {
  const carried = carryForward({ previous, authors, trees, refresh: false });
  assert.ok(!carried.some((p) => p.status === "queued"));
});

test("refresh ignores everything the last run settled", () => {
  assert.deepEqual(carryForward({ previous, authors, trees, refresh: true }), []);
});

/* A newly added author may have patches no earlier run ever looked for, so
   trusting the old result would hide them for ever. */
test("a changed author list forces a full scan", () => {
  const carried = carryForward({
    previous,
    authors: ["ada@example.com", "grace@example.com"],
    trees,
    refresh: false,
  });
  assert.deepEqual(carried, []);
});

test("a newly added tree forces a full scan", () => {
  const carried = carryForward({
    previous,
    authors,
    trees: [...trees, { name: "iio" }],
    refresh: false,
  });
  assert.deepEqual(carried, []);
});

test("a tree dropped since the last run does not force a full scan", () => {
  const carried = carryForward({ previous, authors, trees: [{ name: "mainline" }], refresh: false });
  assert.equal(carried.length, 1);
});

test("no previous run, or an empty one, carries nothing and is not an error", () => {
  assert.deepEqual(carryForward({ previous: null, authors, trees, refresh: false }), []);
  assert.deepEqual(carryForward({ previous: { patches: [] }, authors, trees, refresh: false }), []);
});

/* The carried patch is keyed the same way a freshly scanned commit is, or it
   would appear twice on the page. */
test("a carried patch and the commit it came from share a key", () => {
  const fromCommit = {
    authorEmail: released.author.email,
    subject: released.subject,
    authorDate: released.authorDate,
  };
  assert.equal(patchKey(released), patchKey({ ...released }));
  assert.equal(
    patchKey(released),
    [fromCommit.authorEmail, released.subject.toLowerCase(), released.authorDate].join("\u0000")
  );
});
