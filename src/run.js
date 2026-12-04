import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { track } from "./track.js";

/** Stable JSON, so an unchanged scan produces an unchanged file and no commit. */
const serialize = (result) => `${JSON.stringify(result, null, 2)}\n`;

/** Everything but the timestamp — what decides whether anything really moved. */
const meaningful = (text) => {
  try {
    const { generatedAt, ...rest } = JSON.parse(text);
    return JSON.stringify(rest);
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
  const changed = previous === null || meaningful(previous) !== meaningful(serialize(result));

  // An unchanged scan must leave the file alone, timestamp included: rewriting
  // it would make the daily job commit every day and rebuild the site for
  // nothing.
  if (changed) {
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, serialize(result));
  }

  return { result, changed, output };
}
