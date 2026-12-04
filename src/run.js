import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { track } from "./track.js";

/** Stable JSON, so an unchanged scan produces an unchanged file and no commit. */
const serialize = (result) => `${JSON.stringify(result, null, 2)}\n`;

/**
 * The findings, with the provenance stripped out.
 *
 * This is what decides whether a run commits, so it must contain everything
 * that is a result and nothing that merely records how the result was reached.
 * The timestamp is the obvious one. The less obvious one is each tree's head
 * commit: linux-next is rebuilt daily, so its head is different every single
 * morning whether or not any patch moved — leaving it in meant a commit and a
 * site rebuild every day to record that somebody else had pushed something.
 *
 * A tree's name and whether it could be read are kept, because a tree going
 * unreadable changes what the page can claim and is worth committing.
 */
export const findings = (value) => {
  const data = typeof value === "string" ? JSON.parse(value) : value;
  return JSON.stringify({
    authors: data.authors ?? null,
    since: data.since ?? null,
    treeSince: data.treeSince ?? null,
    summary: data.summary ?? null,
    warnings: data.warnings ?? null,
    trees: (data.trees ?? []).map((tree) => ({ name: tree?.name, ok: tree?.ok !== false })),
    patches: data.patches ?? null,
  });
};

const meaningful = (text) => {
  try {
    return findings(text);
  } catch {
    return null;
  }
};

export async function run(options, { trackImpl = track } = {}) {
  const output = path.resolve(options.output);
  const previous = await readFile(output, "utf8").catch(() => null);

  /* The file we are about to overwrite is also the only record of what earlier
     runs already settled, so it is read as input before it is used as output.
     It lives in the repository, which means `actions/checkout` has already put
     it there — no separate cache is needed to remember what is done. */
  let prior = null;
  try {
    prior = previous ? JSON.parse(previous) : null;
  } catch {
    prior = null;
  }

  const result = await trackImpl({ ...options, previous: prior });
  const changed = previous === null || meaningful(previous) !== findings(result);

  // An unchanged scan must leave the file alone, timestamp included: rewriting
  // it would make the daily job commit every day and rebuild the site for
  // nothing.
  if (changed) {
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, serialize(result));
  }

  return { result, changed, output };
}
