#!/usr/bin/env node
/**
 * The same scan as the action, runnable by hand.
 *
 * Useful for trying a tree list before committing a workflow to it, and the
 * only way to debug a run without pushing.
 */
import { parseArgs } from "node:util";

import { run } from "./run.js";

const { values } = parseArgs({
  options: {
    author: { type: "string", multiple: true, short: "a" },
    tree: { type: "string", multiple: true, short: "t" },
    out: { type: "string", short: "o", default: "patches.json" },
    "cache-dir": { type: "string", default: ".cache/kernel-patch-tracker" },
    since: { type: "string", default: "3 years ago" },
    "tree-since": { type: "string", default: "9 months ago" },
    refresh: { type: "boolean", default: false },
    "allow-partial": { type: "boolean", default: false },
    "patch-dir": { type: "string" },
    filter: { type: "string", default: "tree:0" },
    "no-lore": { type: "boolean", default: false },
    exclude: { type: "string", multiple: true },
    "no-prune": { type: "boolean", default: false },
    quiet: { type: "boolean", short: "q", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help || !values.author?.length) {
  process.stdout.write(
    `kernel-patch-tracker — where your kernel patches currently stand\n\n` +
      `  kernel-patch-tracker -a you@example.com [-t mainline] [-t net-next] [-o patches.json]\n\n` +
      `  -a, --author <email>   Author to track. Repeatable; required.\n` +
      `  -t, --tree <name|url>  Tree to scan. Repeatable. Default: mainline, linux-next.\n` +
      `  -o, --out <path>       Where to write the JSON. Default: patches.json\n` +
      `      --cache-dir <dir>  Where the bare clones live. Default: .cache/kernel-patch-tracker\n` +
      `      --since <date>     How far back to scan mainline. Default: "3 years ago"\n` +
      `      --tree-since <date>  How far back to clone and scan every other tree.\n` +
      `                         Default: "9 months ago"\n` +
      `      --refresh          Ignore what earlier runs settled and scan everything.\n` +
      `      --allow-partial    Write a result even if a tree could not be read.\n` +
      `      --patch-dir <dir>  Also fetch each patch from lore into this directory.\n` +
      `      --filter <spec>    git partial-clone filter. Default: tree:0\n` +
      `      --no-lore          Skip the lore.kernel.org search for posted patches.\n` +
      `      --exclude <glob>   Do not report a series or subject matching this.\n` +
      `                         Repeatable. Anchored, so * is how you ask for\n` +
      `                         a substring: --exclude "*sysfb*"\n` +
      `      --no-prune         Keep patch bodies nothing refers to any more.\n` +
      `  -q, --quiet            Only print the summary.\n`
  );
  process.exit(values.help ? 0 : 1);
}

const { result, changed, output } = await run({
  authors: values.author,
  trees: values.tree?.length ? values.tree : ["mainline", "linux-next"],
  output: values.out,
  cacheDir: values["cache-dir"],
  since: values.since,
  treeSince: values["tree-since"],
  refresh: values.refresh,
  allowPartial: values["allow-partial"],
  patchDir: values["patch-dir"] ?? null,
  filter: values.filter,
  includeLore: !values["no-lore"],
  exclude: values.exclude ?? [],
  prune: !values["no-prune"],
  log: values.quiet ? () => {} : (m) => process.stderr.write(`${m}\n`),
});

for (const message of result.warnings) process.stderr.write(`warning: ${message}\n`);

const { summary } = result;
process.stderr.write(
  `${summary.total} patch(es): ${summary.released} released, ${summary.mainline} in mainline, ` +
    `${summary.queued} queued, ${summary.posted} posted\n` +
    `${changed ? "wrote" : "unchanged"} ${output}\n`
);
