import { endGroup, getBoolean, getInput, getList, group, info, setFailed, setOutput, warn } from "./core.js";
import { run } from "./run.js";

try {
  const authors = getList("authors");
  if (!authors.length) throw new Error('Input "authors" is required — one or more email addresses.');

  const options = {
    authors,
    trees: getList("trees", ["mainline", "linux-next"]),
    output: getInput("output", "patches.json"),
    cacheDir: getInput("cache-dir", ".cache/kernel-patch-tracker"),
    since: getInput("since", "3 years ago"),
    treeSince: getInput("tree-since", "9 months ago"),
    filter: getInput("filter", "tree:0"),
    includeLore: getBoolean("lore", true),
    loreLimit: Number(getInput("lore-limit", "200")),
    exclude: getList("exclude"),
    prune: getBoolean("prune", true),
    refresh: getBoolean("refresh", false),
    allowPartial: getBoolean("allow-partial", false),
    patchDir: getInput("patch-dir", "") || null,
    log: info,
  };

  group("kernel-patch-tracker");
  const { result, changed, output } = await run(options);
  endGroup();

  for (const message of result.warnings) warn(message);

  const { summary } = result;
  info(
    `${summary.total} patch(es): ${summary.released} released, ${summary.mainline} in mainline, ` +
      `${summary.queued} queued, ${summary.posted} posted`
  );

  await setOutput("json-path", output);
  await setOutput("changed", String(changed));
  await setOutput("total", String(summary.total));
  await setOutput("released", String(summary.released));
  await setOutput("queued", String(summary.queued));
  await setOutput("posted", String(summary.posted));
  await setOutput("carried-forward", String(result.carriedForward ?? 0));
  await setOutput("excluded", String(result.excluded ?? 0));
  await setOutput("superseded", String(result.superseded ?? 0));
  await setOutput("pruned", String(result.pruned ?? 0));
  await setOutput("maintained", String(result.maintained ?? 0));
  await setOutput("summary", summary);
} catch (error) {
  setFailed(error?.stack ?? String(error));
}
