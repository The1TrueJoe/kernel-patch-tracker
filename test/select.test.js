import assert from "node:assert/strict";
import test from "node:test";

import { globToRegExp, isExcluded, supersededPatches } from "../src/select.js";

const patch = (subject, { id = null, version = null, index = null, status = "posted" } = {}) => ({
  subject,
  status,
  series: { id, version, index },
});

test("a pattern names a series by its slug", () => {
  const sysfb = patch("drm/sysfb: Copy damage outside the DIRTYFB ioctl", { id: "sysfb-dirtyfb", version: 1, index: 1 });
  assert.equal(isExcluded(sysfb, ["sysfb-dirtyfb"]), true);
  assert.equal(isExcluded(sysfb, ["powervr-sgx"]), false);
});

/* The whole series goes, not the patches whose subject happens to say powervr:
   three of these name gma500 and gem-shmem instead, and they were sent as part
   of the same abandoned work. */
test("excluding a slug takes every patch sent under it", () => {
  const series = [
    patch("drm/gem-shmem: Map pages for the DMA device", { id: "powervr-sgx", version: 1, index: 1 }),
    patch("drm/gma500: Publish the Cedarview SGX as an auxiliary device", { id: "powervr-sgx", version: 1, index: 2 }),
    patch("drm/powervr_sgx: Add render jobs", { id: "powervr-sgx", version: 1, index: 10 }),
  ];
  assert.deepEqual(
    series.map((p) => isExcluded(p, ["powervr-sgx"])),
    [true, true, true]
  );
});

/* Anchored, so a pattern cannot quietly reach past what it names. "drm" is a
   prefix of a hundred subjects and names none of them. */
test("a pattern matches the whole field or nothing", () => {
  const drm = patch("drm/gma500: Export GEM objects as dma-bufs", { id: "powervr-sgx", version: 1, index: 3 });
  assert.equal(isExcluded(drm, ["drm"]), false);
  assert.equal(isExcluded(drm, ["powervr"]), false);
  assert.equal(isExcluded(drm, ["powervr-*"]), true);
  assert.equal(isExcluded(drm, ["*gma500*"]), true);
  assert.equal(isExcluded(drm, ["drm/gma500: Export GEM objects as dma-bufs"]), true);
});

test("a pattern is matched without regard to case, and nothing excludes nothing", () => {
  const p = patch("ALSA: hda/generic: Add indep_dig_outs hint", { id: "indep-dig-outs", version: 1, index: 1 });
  assert.equal(isExcluded(p, ["INDEP-DIG-OUTS"]), true);
  assert.equal(isExcluded(p, []), false);
  assert.equal(isExcluded(p, undefined), false);
});

/* A slug is somebody's text and it reaches a RegExp. A pattern full of
   metacharacters has to match literally rather than blow up or match the lot. */
test("only * is special in a pattern", () => {
  const p = patch("drm/powervr_sgx: Add the uAPI header", { id: "powervr-sgx", version: 1, index: 4 });
  assert.equal(isExcluded(p, ["powervr.sgx"]), false, "the dot is literal");
  assert.equal(isExcluded(p, ["powervr-sgx|anything"]), false);
  assert.equal(isExcluded(p, ["(powervr-sgx)"]), false);
  assert.doesNotThrow(() => isExcluded(p, ["[", "(", "\\", "+?"]));
  assert.equal(globToRegExp("a*c").test("abbbc"), true);
  assert.equal(globToRegExp("a*c").test("abbbcd"), false);
});

/* The case this exists for: a retitle on reroll. v1 said CE5300/CE2600 and v2
   said CE5300, so the two do not collide on subject and both rows survive —
   leaving the v1 title on the page as work still awaiting review. */
test("a posting replaced by a later version of its series is dropped", () => {
  const all = [
    patch("usb: ehci-pci: Set has_hostpc for TDI EHCI on Intel CE5300/CE2600", { id: "ehci", version: 1, index: 1 }),
    patch("usb: ehci-pci: Set has_hostpc for TDI EHCI on Intel CE5300", { id: "ehci", version: 2, index: 2 }),
    patch("usb: ehci-pci: Skip SBRN and port-wake reads on Intel CE5300", { id: "ehci", version: 2, index: 1 }),
  ];
  assert.deepEqual(
    supersededPatches(all).map((p) => p.series.version),
    [1]
  );
});

/* A maintainer taking v2 does not unapply the v1 they already took. */
test("a patch that reached a tree is kept however old its version", () => {
  const all = [
    patch("net: dsa: b53: mirror BPDUs to CPU port 5", { id: "b53", version: 1, index: 1, status: "queued" }),
    patch("net: dsa: b53: mirror CPU-bound frames to port 5", { id: "b53", version: 3, index: 1 }),
  ];
  assert.deepEqual(supersededPatches(all), []);
});

test("the newest version of a series is never superseded, and nor is a lone posting", () => {
  const all = [
    patch("clk: siflower: Add the clock and reset manager", { id: "sysm", version: 4, index: 4 }),
    patch("clk: siflower: Add the clock manager", { id: "sysm", version: 6, index: 3 }),
    patch("clk: siflower: Add the peripheral clock driver", { id: "sysm", version: 6, index: 5 }),
    patch("ALSA: hda/generic: Add indep_dig_outs hint", { id: "indep-dig-outs", version: 1, index: 1 }),
  ];
  assert.deepEqual(
    supersededPatches(all).map((p) => p.subject),
    ["clk: siflower: Add the clock and reset manager"]
  );
});

/* A patch with no b4 message-id has no version, so there is nothing to compare
   and it can never be judged superseded. */
test("a patch with no series version is left alone", () => {
  const all = [
    patch("usb: ehci-pci: a patch sent without b4", { id: "usb: ehci-pci" }),
    patch("usb: ehci-pci: another one", { id: "usb: ehci-pci" }),
  ];
  assert.deepEqual(supersededPatches(all), []);
  assert.deepEqual(supersededPatches([]), []);
  assert.deepEqual(supersededPatches(undefined), []);
});
