import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  covers,
  fileMatcher,
  maintainersDiff,
  markMaintained,
  mergeSections,
  orphanSections,
  parseMaintainers,
  touchedFiles,
} from "../src/maintainers.js";

const ME = ["joseph@telaak.dev"];

/* Two real sections, as they stand in mainline today. */
const MAINLINE = `
SIFIVE DRIVERS
M:	Paul Walmsley <pjw@kernel.org>
M:	Samuel Holland <samuel.holland@sifive.com>
L:	linux-riscv@lists.infradead.org
S:	Supported
F:	drivers/dma/sf-pdma/
N:	sifive

SIFLOWER SF19A2890 PINCTRL DRIVER
M:	Joseph Telaak <joseph@telaak.dev>
L:	linux-gpio@vger.kernel.org
S:	Maintained
F:	Documentation/devicetree/bindings/pinctrl/siflower,sf19a2890-pinctrl.yaml
F:	drivers/pinctrl/pinctrl-sf19a2890.c

SIFLOWER SF19A2890 SOC SUPPORT
M:	Joseph Telaak <joseph@telaak.dev>
L:	linux-mips@vger.kernel.org
S:	Maintained
F:	Documentation/devicetree/bindings/mips/siflower.yaml
F:	arch/mips/boot/dts/siflower/
F:	arch/mips/configs/sf19a2890_defconfig
F:	arch/mips/include/asm/mach-siflower/
N:	sf19a2890
`;

test("only the sections naming you as maintainer come back", () => {
  const sections = parseMaintainers(MAINLINE, ME);
  assert.deepEqual(
    sections.map((section) => section.name),
    ["SIFLOWER SF19A2890 PINCTRL DRIVER", "SIFLOWER SF19A2890 SOC SUPPORT"]
  );
  assert.deepEqual(sections[0].files, [
    "Documentation/devicetree/bindings/pinctrl/siflower,sf19a2890-pinctrl.yaml",
    "drivers/pinctrl/pinctrl-sf19a2890.c",
  ]);
});

/* Being asked to review a driver is not owning it, and neither is being on the
   list it is sent to. Only M: is the claim. */
test("a reviewer or a list membership is not maintainership", () => {
  const text = `
SOME OTHER DRIVER
M:	Someone Else <someone@example.com>
R:	Joseph Telaak <joseph@telaak.dev>
L:	joseph@telaak.dev
S:	Maintained
F:	drivers/misc/not-mine.c
`;
  assert.deepEqual(parseMaintainers(text, ME), []);
});

test("a section with no F: line says nothing about any file", () => {
  const text = `
A SUBSYSTEM
M:	Joseph Telaak <joseph@telaak.dev>
S:	Maintained
K:	sf19a2890
`;
  assert.deepEqual(parseMaintainers(text, ME), []);
});

test("a trailing slash covers everything beneath it", () => {
  const match = fileMatcher("arch/mips/boot/dts/siflower/");
  assert.equal(match("arch/mips/boot/dts/siflower/Makefile"), true);
  assert.equal(match("arch/mips/boot/dts/siflower/sf19a2890-glinet-gl-sft1200.dts"), true);
  assert.equal(match("arch/mips/boot/dts/siflower"), true);
  assert.equal(match("arch/mips/boot/dts/Makefile"), false);
  assert.equal(match("arch/mips/boot/dts/siflower-other/x.dts"), false);
});

/* `*` stops at a slash, so a pattern naming the files in a directory does not
   quietly claim the subdirectories too. */
test("a wildcard does not cross a directory boundary", () => {
  const match = fileMatcher("drivers/clk/siflower/*.c");
  assert.equal(match("drivers/clk/siflower/clk-sf19a2890.c"), true);
  assert.equal(match("drivers/clk/siflower/sub/other.c"), false);
});

/* The filename has a comma and a dot in it, neither of which is a wildcard. */
test("a pattern is a glob and not a regular expression", () => {
  const match = fileMatcher("Documentation/devicetree/bindings/mips/siflower.yaml");
  assert.equal(match("Documentation/devicetree/bindings/mips/siflower.yaml"), true);
  assert.equal(match("Documentation/devicetree/bindings/mips/siflowerXyaml"), false);
});

test("an X: line takes a file back out of the section", () => {
  const sections = [{ name: "MINE", files: ["drivers/net/dsa/b53/"], exclude: ["drivers/net/dsa/b53/b53_srab.c"] }];
  assert.deepEqual(covers(sections, ["drivers/net/dsa/b53/b53_common.c"]), ["MINE"]);
  assert.deepEqual(covers(sections, ["drivers/net/dsa/b53/b53_srab.c"]), []);
});

/* A new driver is the case mainline is always behind on: the section is being
   added by the very series being reported, so the claim has to be read out of
   the patch itself. */
const BINDING_PATCH = `From: Joseph Telaak <joseph@telaak.dev>
Subject: [PATCH v3 1/2] dt-bindings: gpio: Add Siflower SF19A2890 GPIO

Signed-off-by: Joseph Telaak <joseph@telaak.dev>
---
 .../bindings/gpio/siflower,sf19a2890-gpio.yaml | 62 ++++++++++++
 MAINTAINERS                                    |  6 ++
 2 files changed, 68 insertions(+)

diff --git a/Documentation/devicetree/bindings/gpio/siflower,sf19a2890-gpio.yaml b/Documentation/devicetree/bindings/gpio/siflower,sf19a2890-gpio.yaml
new file mode 100644
index 000000000000..1111111111111
--- /dev/null
+++ b/Documentation/devicetree/bindings/gpio/siflower,sf19a2890-gpio.yaml
@@ -0,0 +1,2 @@
+# SPDX-License-Identifier: GPL-2.0
+title: Siflower SF19A2890 GPIO controller
diff --git a/MAINTAINERS b/MAINTAINERS
index 2222222222222..3333333333333 100644
--- a/MAINTAINERS
+++ b/MAINTAINERS
@@ -26140,6 +26140,12 @@ L:	linux-riscv@lists.infradead.org
 S:	Supported
 F:	drivers/dma/sf-pdma/

+SIFLOWER SF19A2890 GPIO DRIVER
+M:	Joseph Telaak <joseph@telaak.dev>
+L:	linux-gpio@vger.kernel.org
+S:	Maintained
+F:	Documentation/devicetree/bindings/gpio/siflower,sf19a2890-gpio.yaml
+
 SIFLOWER SF19A2890 PINCTRL DRIVER
 M:	Joseph Telaak <joseph@telaak.dev>
 L:	linux-gpio@vger.kernel.org
--
2.51.0
`;

const DRIVER_PATCH = `From: Joseph Telaak <joseph@telaak.dev>
Subject: [PATCH v3 2/2] gpio: siflower: Add SF19A2890 GPIO support

Signed-off-by: Joseph Telaak <joseph@telaak.dev>
---
diff --git a/MAINTAINERS b/MAINTAINERS
index 3333333333333..4444444444444 100644
--- a/MAINTAINERS
+++ b/MAINTAINERS
@@ -26141,6 +26141,7 @@ M:	Joseph Telaak <joseph@telaak.dev>
 L:	linux-gpio@vger.kernel.org
 S:	Maintained
 F:	Documentation/devicetree/bindings/gpio/siflower,sf19a2890-gpio.yaml
+F:	drivers/gpio/gpio-siflower.c

 SIFLOWER SF19A2890 PINCTRL DRIVER
diff --git a/drivers/gpio/Kconfig b/drivers/gpio/Kconfig
index 5555555555555..6666666666666 100644
--- a/drivers/gpio/Kconfig
+++ b/drivers/gpio/Kconfig
@@ -1,3 +1,4 @@
 menu "GPIO"
+config GPIO_SIFLOWER
 endmenu
diff --git a/drivers/gpio/gpio-siflower.c b/drivers/gpio/gpio-siflower.c
new file mode 100644
index 000000000000..7777777777777
--- /dev/null
+++ b/drivers/gpio/gpio-siflower.c
@@ -0,0 +1,1 @@
+// SPDX-License-Identifier: GPL-2.0
--
2.51.0
`;

test("the diff against MAINTAINERS is read as the file it leaves behind", () => {
  const sections = parseMaintainers(maintainersDiff(BINDING_PATCH), ME);
  /* The pinctrl section is in the hunk's trailing context and is mine, but the
     hunk stops above its F: lines, so it covers nothing this patch can be
     judged against and is dropped rather than guessed at. */
  assert.deepEqual(
    sections.map((section) => section.name),
    ["SIFLOWER SF19A2890 GPIO DRIVER"]
  );
  assert.deepEqual(sections[0].files, ["Documentation/devicetree/bindings/gpio/siflower,sf19a2890-gpio.yaml"]);
});

/* Context lines carry the section whose name the hunk does not reach back far
   enough to include, so the second patch's F: line has to be attributed by
   merging rather than by reading its hunk alone. */
test("the second hunk of a section has no title of its own", () => {
  const [section] = parseMaintainers(maintainersDiff(DRIVER_PATCH), ME);
  assert.equal(section.name, null);
  assert.deepEqual(section.files, [
    "Documentation/devicetree/bindings/gpio/siflower,sf19a2890-gpio.yaml",
    "drivers/gpio/gpio-siflower.c",
  ]);
});

test("a section split across a series is merged into one", () => {
  const merged = mergeSections([
    ...parseMaintainers(maintainersDiff(BINDING_PATCH), ME),
    ...parseMaintainers(maintainersDiff(DRIVER_PATCH), ME),
  ]);
  const gpio = merged.find((section) => section.name === "SIFLOWER SF19A2890 GPIO DRIVER");
  assert.deepEqual(gpio.files, [
    "Documentation/devicetree/bindings/gpio/siflower,sf19a2890-gpio.yaml",
    "drivers/gpio/gpio-siflower.c",
  ]);
});

test("every path a patch names is found", () => {
  assert.deepEqual(touchedFiles(DRIVER_PATCH).sort(), [
    "MAINTAINERS",
    "drivers/gpio/Kconfig",
    "drivers/gpio/gpio-siflower.c",
  ]);
  assert.equal(touchedFiles(DRIVER_PATCH).includes("/dev/null"), false);
});

const write = async (files) => {
  const base = await mkdtemp(path.join(tmpdir(), "kpt-maint-"));
  for (const [name, body] of Object.entries(files)) await writeFile(path.join(base, name), body);
  return base;
};

test("a series that declares its own section marks every patch in it", async () => {
  const dir = await write({ "binding.patch": BINDING_PATCH, "driver.patch": DRIVER_PATCH });
  const patches = [{ patch: "binding.patch" }, { patch: "driver.patch" }];

  const { marked } = await markMaintained(patches, { dir, emails: ME, base: MAINLINE });

  assert.equal(marked, 2);
  assert.deepEqual(patches[0].maintains, ["SIFLOWER SF19A2890 GPIO DRIVER"]);
  assert.deepEqual(patches[1].maintains, ["SIFLOWER SF19A2890 GPIO DRIVER"]);
});

/* The point of reading mainline as well: a later fix to a driver you maintain
   touches no MAINTAINERS line at all, so nothing in the patch says it is yours. */
test("a patch that only touches your code is marked from mainline alone", async () => {
  const body = `From: Joseph Telaak <joseph@telaak.dev>
Subject: [PATCH] pinctrl: sf19a2890: Fix the mux register stride

---
diff --git a/drivers/pinctrl/pinctrl-sf19a2890.c b/drivers/pinctrl/pinctrl-sf19a2890.c
index 8888888888888..9999999999999 100644
--- a/drivers/pinctrl/pinctrl-sf19a2890.c
+++ b/drivers/pinctrl/pinctrl-sf19a2890.c
@@ -1,1 +1,1 @@
-	stride = 4;
+	stride = 8;
`;
  const dir = await write({ "fix.patch": body });
  const patches = [{ patch: "fix.patch" }];

  const { marked } = await markMaintained(patches, { dir, emails: ME, base: MAINLINE });

  assert.equal(marked, 1);
  assert.deepEqual(patches[0].maintains, ["SIFLOWER SF19A2890 PINCTRL DRIVER"]);
});

/* Most of the page is contributions to other people's subsystems, and nothing
   about those rows may change. */
test("a contribution to somebody else's subsystem is left unmarked", async () => {
  const body = `From: Joseph Telaak <joseph@telaak.dev>
Subject: [PATCH] net: dsa: b53: Mirror CPU-bound frames to port 5

---
diff --git a/drivers/net/dsa/b53/b53_common.c b/drivers/net/dsa/b53/b53_common.c
index aaaa.. bbbb 100644
--- a/drivers/net/dsa/b53/b53_common.c
+++ b/drivers/net/dsa/b53/b53_common.c
@@ -1,1 +1,1 @@
-	port = 8;
+	port = 5;
`;
  const dir = await write({ "b53.patch": body });
  const patches = [{ patch: "b53.patch" }];

  const { marked } = await markMaintained(patches, { dir, emails: ME, base: MAINLINE });

  assert.equal(marked, 0);
  assert.equal(patches[0].maintained, undefined);
});

/* Not knowing is reported as not knowing. A body that failed to fetch must not
   turn into a claim either way. */
test("a patch with no body on disk is not judged", async () => {
  const dir = await write({});
  const patches = [{ patch: "missing.patch" }, {}];

  const { marked } = await markMaintained(patches, { dir, emails: ME, base: MAINLINE });

  assert.equal(marked, 0);
  assert.equal(patches[0].maintained, undefined);
});

/* The seventh patch of the clock series adds the reset driver to the section
   the third one created. Its hunk reaches neither the title nor the M: line,
   so the F: line it adds is attributable to nobody from the text alone. */
const SEVENTH_PATCH = `From: Joseph Telaak <joseph@telaak.dev>
Subject: [PATCH v8 7/7] reset: Add Siflower SF19A2890 peripheral reset driver

---
diff --git a/MAINTAINERS b/MAINTAINERS
index bbbb..cccc 100644
--- a/MAINTAINERS
+++ b/MAINTAINERS
@@ -25826,6 +25826,7 @@ F:\tDocumentation/devicetree/bindings/clock/siflower,sf19a2890-clk.yaml
 F:\tdrivers/clk/siflower/clk-sf19a2890.c
+F:\tdrivers/reset/reset-sf19a2890-periphcrm.c
 F:\tinclude/dt-bindings/clock/siflower,sf19a2890-clk.h
 
diff --git a/drivers/reset/reset-sf19a2890-periphcrm.c b/drivers/reset/reset-sf19a2890-periphcrm.c
new file mode 100644
index 000000000000..dddd
--- /dev/null
+++ b/drivers/reset/reset-sf19a2890-periphcrm.c
@@ -0,0 +1,1 @@
+// SPDX-License-Identifier: GPL-2.0
`;

const CLOCKS = `
SIFLOWER SF19A2890 CLOCK DRIVERS
M:\tJoseph Telaak <joseph@telaak.dev>
L:\tlinux-clk@vger.kernel.org
S:\tMaintained
F:\tdrivers/clk/siflower/clk-sf19a2890.c
`;

test("a block naming nobody is attached to the section it overlaps", () => {
  const orphans = orphanSections(maintainersDiff(SEVENTH_PATCH));
  assert.equal(orphans.length, 1);

  const merged = mergeSections(parseMaintainers(CLOCKS, ME), orphans);
  assert.equal(merged.length, 1);
  const [section] = merged;
  assert.equal(section.name, "SIFLOWER SF19A2890 CLOCK DRIVERS");
  /* Everything the hunk shows, context included: those F: lines are in his
     section too, and the clone's MAINTAINERS is months behind them. */
  assert.deepEqual(section.files.sort(), [
    "Documentation/devicetree/bindings/clock/siflower,sf19a2890-clk.yaml",
    "drivers/clk/siflower/clk-sf19a2890.c",
    "drivers/reset/reset-sf19a2890-periphcrm.c",
    "include/dt-bindings/clock/siflower,sf19a2890-clk.h",
  ]);
});

/* Silence can be read from context; an answer cannot. A hunk showing somebody
   else's M: line is theirs however many paths it shares with yours. */
test("a block naming somebody else is never attached", () => {
  const text = `
SOMEBODY ELSE'S SUBSYSTEM
M:\tSomeone Else <someone@example.com>
F:\tdrivers/clk/siflower/clk-sf19a2890.c
F:\tdrivers/clk/not-yours.c
`;
  assert.deepEqual(orphanSections(text), []);

  const [section] = mergeSections(parseMaintainers(CLOCKS, ME), orphanSections(text));
  assert.deepEqual(section.files, ["drivers/clk/siflower/clk-sf19a2890.c"]);
});

/* And an unclaimed block that overlaps nothing of yours is not a section. */
test("a block naming nobody and overlapping nothing is dropped", () => {
  const text = `
SIFIVE DRIVERS
S:\tSupported
F:\tdrivers/dma/sf-pdma/
`;
  assert.deepEqual(mergeSections(parseMaintainers(CLOCKS, ME), orphanSections(text)).length, 1);
});

test("an unclaimed block cannot mark a patch on its own", async () => {
  const dir = await write({ "seventh.patch": SEVENTH_PATCH });
  const patches = [{ patch: "seventh.patch" }];

  /* No base, so nothing is known to be his and the orphan has nothing to
     attach to: the reset driver is somebody's, but not provably his. */
  const { marked } = await markMaintained(patches, { dir, emails: ME, base: "" });
  assert.equal(marked, 0);

  const second = [{ patch: "seventh.patch" }];
  const { marked: withBase } = await markMaintained(second, { dir, emails: ME, base: CLOCKS });
  assert.equal(withBase, 1);
  assert.deepEqual(second[0].maintains, ["SIFLOWER SF19A2890 CLOCK DRIVERS"]);
});
