/**
 * The small part of the GitHub Actions toolkit this action actually uses.
 *
 * Written out rather than depended on, so the repository has no node_modules to
 * vendor and no bundler step: a JavaScript action runs the file as committed,
 * and anything it imports has to already be there.
 */
import { appendFile } from "node:fs/promises";
import { EOL } from "node:os";

export const getInput = (name, fallback = "") => {
  const value = process.env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`];
  return value === undefined || value === "" ? fallback : value.trim();
};

export const getBoolean = (name, fallback = false) => {
  const value = getInput(name, "").toLowerCase();
  if (!value) return fallback;
  if (["true", "yes", "1", "on"].includes(value)) return true;
  if (["false", "no", "0", "off"].includes(value)) return false;
  throw new Error(`Input "${name}" must be true or false, got "${value}".`);
};

/** Accepts one per line or comma separated, which is how people write these. */
export const getList = (name, fallback = []) => {
  const value = getInput(name, "");
  if (!value) return fallback;
  return value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);
};

export async function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (!file) return;
  // The delimiter form is the only one safe for a value containing newlines.
  const delimiter = `ghadelimiter_${Math.random().toString(36).slice(2)}`;
  await appendFile(file, `${name}<<${delimiter}${EOL}${text}${EOL}${delimiter}${EOL}`);
}

export const info = (message) => process.stdout.write(`${message}\n`);
export const warn = (message) => process.stdout.write(`::warning::${message}\n`);
export const setFailed = (message) => {
  process.stdout.write(`::error::${message}\n`);
  process.exitCode = 1;
};
export const group = (name) => process.stdout.write(`::group::${name}\n`);
export const endGroup = () => process.stdout.write("::endgroup::\n");
