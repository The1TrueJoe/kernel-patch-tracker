import assert from "node:assert/strict";
import test from "node:test";

import { commitKey, looseKey, normalizeSubject, STATUS_RANK, subsystemOf } from "../src/patch.js";

test("a mail subject and the commit it becomes normalize to the same string", () => {
  const posted = "[PATCH net-next v3 2/7] net: dsa: b53: add LED support for BCM53125";
  const committed = "net: dsa: b53: add LED support for BCM53125";
  assert.equal(normalizeSubject(posted), normalizeSubject(committed));
});

test("a resend carrying two bracketed prefixes still normalizes", () => {
  assert.equal(
    normalizeSubject("[RESEND] [PATCH v2] iio: adc: ad7779: fix the thing"),
    "iio: adc: ad7779: fix the thing"
  );
});

test("subsystem comes off the prefix, and an ordinary colon is not one", () => {
  assert.equal(subsystemOf("net: dsa: b53: add LED support"), "net: dsa: b53");
  assert.equal(subsystemOf("drm/bridge: adv7511: fix audio"), "drm/bridge: adv7511");
  assert.equal(subsystemOf("Revert this: because reasons"), null);
  assert.equal(subsystemOf("a subject with no prefix"), null);
});

test("the same patch in two trees shares a key, a different author date does not", () => {
  const base = { authorEmail: "A@Example.com", subject: "net: fix a thing", authorDate: "2026-11-16T10:00:00Z" };
  assert.equal(commitKey({ ...base, sha: "aaa" }), commitKey({ ...base, sha: "bbb" }));
  assert.notEqual(commitKey(base), commitKey({ ...base, authorDate: "2026-11-17T10:00:00Z" }));
});

test("the loose key ignores the date, so a posting attaches to its commit", () => {
  assert.equal(
    looseKey({ authorEmail: "a@example.com", subject: "[PATCH v2] net: fix a thing" }),
    looseKey({ authorEmail: "A@EXAMPLE.COM", subject: "net: fix a thing" })
  );
});

test("status ranks run from posted up to released", () => {
  assert.ok(STATUS_RANK.posted < STATUS_RANK.queued);
  assert.ok(STATUS_RANK.queued < STATUS_RANK.mainline);
  assert.ok(STATUS_RANK.mainline < STATUS_RANK.released);
});
