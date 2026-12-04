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
  const result = await trackImpl(options);
  const output = path.resolve(options.output);

  const previous = await readFile(output, "utf8").catch(() => null);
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
