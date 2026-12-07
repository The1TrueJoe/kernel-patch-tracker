import assert from "node:assert/strict";
import test from "node:test";

import { seriesOf, seriesLabel } from "../src/patch.js";
import { bodyAuthor, messageId, safeName, stripEnvelope } from "../src/patchfile.js";

const url = (id) => `https://lore.kernel.org/all/${id}/`;

test("a b4 message-id yields the series, its version and the patch's place in it", () => {
  assert.deepEqual(seriesOf(url("20261125-iio-ad5246-v2-6-8feeb630f0b6@telaak.dev")), {
    slug: "iio-ad5246",
    version: 2,
    index: 6,
    sentOn: "2026-11-25",
  });
});

/* The slug is the only part that survives a reroll, which is exactly why it is
   what grouping keys on: v1 and v4 of one series belong together. */
test("every version of a series shares its slug", () => {
  const v1 = seriesOf(url("20261101-ktd202x-et6326-1-aaaaaaaaaaaa@telaak.dev"));
  const v3 = seriesOf(url("20261119-ktd202x-et6326-v3-11-98b836b1cddc@telaak.dev"));
  assert.equal(v1.slug, v3.slug);
  assert.equal(v1.version, 1);
  assert.equal(v3.version, 3);
});

test("a message-id b4 did not write has no series", () => {
  assert.equal(seriesOf(url("CAFoo+Bar123@mail.gmail.com")), null);
  assert.equal(seriesOf(null), null);
  assert.equal(seriesOf(""), null);
});

test("the slug reads as a name", () => {
  assert.equal(seriesLabel("iio-ad5246"), "iio ad5246");
});

test("the message-id comes back out of a lore url", () => {
  assert.equal(messageId(url("20261125-x-v2-1-abc@telaak.dev")), "20261125-x-v2-1-abc@telaak.dev");
});

/* A message-id is somebody else's text and it becomes a filename. */
test("a message-id cannot escape the patch directory", () => {
  for (const nasty of ["../../etc/passwd", ".hidden", "a/b\\c:d", "..", "x/../../y"]) {
    const name = safeName(nasty);
    assert.ok(!name.includes("/"), `${name} still has a slash`);
    assert.ok(!name.includes("\\"), `${name} still has a backslash`);
    assert.ok(!name.startsWith("."), `${name} still starts with a dot`);
  }
  // The name has to survive encodeURIComponent unchanged, or the page asks a
  // static host for %40 and gets a 404.
  for (const id of ["20261125-iio-ad5246-v2-6-abc@telaak.dev", "a+b@c.example", "CAFoo+Bar@mail.gmail.com"]) {
    const name = `${safeName(id)}.patch`;
    assert.equal(encodeURIComponent(name), name, `${name} changes when encoded`);
  }
});

/* The envelope is four fifths of a raw lore message and none of it is the
   patch, so it is not what a visitor should be made to download. */
test("the mail envelope is stripped and the patch kept", () => {
  const raw = [
    "From mboxrd@z Thu Jan  1 00:00:00 1970",
    "Subject: [PATCH v2 1/2] iio: do a thing",
    "From: Ada <ada@example.com>",
    "",
    "The commit message.",
    "",
    "---",
    " drivers/iio/x.c | 2 ++",
    "",
    "diff --git a/drivers/iio/x.c b/drivers/iio/x.c",
    "+added line",
  ].join("\n");

  const body = stripEnvelope(raw);
  assert.ok(!body.includes("Subject:"));
  assert.ok(!body.startsWith("From mboxrd"));
  assert.ok(body.startsWith("The commit message."));
  assert.ok(body.includes("diff --git"));
  assert.ok(body.endsWith("\n"));
});

/* lore is searched by sender, so carrying someone else's patch in your series
   puts it in your results. Reporting it as yours would claim their work. */
test("a patch names its own author when the sender did not write it", () => {
  const carried = "From: Chuanhong Guo <gch981213@gmail.com>\nThe commit message.\n";
  assert.deepEqual(bodyAuthor(carried), { name: "Chuanhong Guo", email: "gch981213@gmail.com" });
});

test("an ordinary patch body names nobody", () => {
  assert.equal(bodyAuthor("The commit message.\n\n---\ndiff --git a/x b/x\n"), null);
  // Only the first line counts: a From: quoted further down is not the author.
  assert.equal(bodyAuthor("Message.\nFrom: Someone <a@b.c>\n"), null);
});

test("a quoted display name is unquoted", () => {
  assert.deepEqual(bodyAuthor('From: "Deng, Qingfang" <q@example.com>'), {
    name: "Deng, Qingfang",
    email: "q@example.com",
  });
});
