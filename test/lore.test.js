import assert from "node:assert/strict";
import test from "node:test";

import { __test, isOwnPatch, searchLore } from "../src/lore.js";

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>[PATCH net-next] net: dsa: b53: add LED support &amp; more</title>
    <updated>2026-11-16T09:00:00Z</updated>
    <link href="https://lore.kernel.org/all/20261116-b53@example.com/"/>
    <author><name>Joseph Telaak</name><email>joseph@telaak.dev</email></author>
  </entry>
</feed>`;

test("an Atom entry yields subject, url, date and author", () => {
  const [entry] = __test.parseAtom(ATOM);
  assert.equal(entry.subject, "[PATCH net-next] net: dsa: b53: add LED support & more");
  assert.equal(entry.url, "https://lore.kernel.org/all/20261116-b53@example.com/");
  assert.equal(entry.date, "2026-11-16T09:00:00Z");
  assert.equal(entry.authorEmail, "joseph@telaak.dev");
});

test("the search asks lore for one author's patches, as Atom", async () => {
  let seen = null;
  const entries = await searchLore("joseph@telaak.dev", {
    fetchImpl: async (url) => {
      seen = url;
      return { ok: true, status: 200, statusText: "OK", text: async () => ATOM };
    },
  });
  assert.equal(entries.length, 1);
  assert.equal(seen.searchParams.get("x"), "A");
  assert.match(seen.searchParams.get("q"), /f:joseph@telaak\.dev/);
});

test("a failing search raises rather than quietly reporting nothing posted", async () => {
  await assert.rejects(
    searchLore("a@example.com", {
      fetchImpl: async () => ({ ok: false, status: 503, statusText: "Service Unavailable" }),
    }),
    /503/
  );
});

test("a reply, a cover letter and a non-patch are not the author's patches", () => {
  assert.equal(isOwnPatch("[PATCH net-next v3 2/7] net: dsa: b53: add LED support"), true);
  assert.equal(isOwnPatch("[PATCH iwl-net] e1000: cancel the reset task"), true);
  assert.equal(isOwnPatch("Re: [PATCH net-next v2 3/3] net: stmmac: add glue"), false);
  assert.equal(isOwnPatch("[PATCH iwl-next v2 0/4] e1000: phylink for the CE4100"), false);
  // b4 pads the index to the width of the total, so a twelve-patch series
  // numbers its cover letter 00/12.
  assert.equal(isOwnPatch("[PATCH v3 00/12] leds: ktd202x: Add Etek ET6326"), false);
  assert.equal(isOwnPatch("[PATCH v3 000/100] a very large series"), false);
  assert.equal(isOwnPatch("[PATCH v3 01/12] leds: ktd202x: first real patch"), true);
  assert.equal(isOwnPatch("[PATCH v3 10/12] leds: ktd202x: a later one"), true);
  assert.equal(isOwnPatch("[GIT PULL] sound fixes"), false);
  assert.equal(isOwnPatch("a question about the b53 driver"), false);
});

/* A contributor with nothing on the lists must get an empty result, not a
   failed workflow — lore answers a search with no hits with a 404. */
test("a 404 means no results rather than a failure", async () => {
  const entries = await searchLore("nobody@example.com", {
    fetchImpl: async () => ({ ok: false, status: 404, statusText: "Not Found" }),
  });
  assert.deepEqual(entries, []);
});
