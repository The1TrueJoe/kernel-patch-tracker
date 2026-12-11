/**
 * Fetching the patches themselves from lore, so a site can show them.
 *
 * lore serves no CORS header, so a page cannot fetch a patch from the browser:
 * whatever wants to display one has to have been given it. These are written
 * next to the JSON, as plain files on the caller's own origin.
 */
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const USER_AGENT = "kernel-patch-tracker (+https://github.com/The1TrueJoe/kernel-patch-tracker)";

/** The message-id out of a lore URL, which is also a good filename. */
export const messageId = (loreUrl) =>
  String(loreUrl ?? "")
    .replace(/^https?:\/\/lore\.kernel\.org\/[^/]+\//, "")
    .replace(/\/+$/, "");

/**
 * A message-id becomes both a filename and a URL path segment.
 *
 * The allowed set is deliberately narrower than what a filename permits: `@`
 * and `+` are legal in a path but `encodeURIComponent` escapes them, so a name
 * holding either is fetched as `%40` and a static host that does not decode it
 * answers 404. Restricting to characters no encoder touches means the name on
 * disk and the name in the URL are always the same string.
 */
export const safeName = (id) =>
  String(id)
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/^[._-]+/, "_")
    .slice(0, 180);

/**
 * Strip the mail envelope, keep the patch.
 *
 * A raw lore message is mostly ARC seals, DKIM signatures and Received lines.
 * None of that is the patch, it is four times its size, and it would be the
 * bulk of what a visitor downloads. What is kept is the commit message and the
 * diff: everything from the first blank line after the headers.
 */
export function stripEnvelope(raw) {
  const text = String(raw).replace(/\r\n/g, "\n");
  const blank = text.indexOf("\n\n");
  const body = blank === -1 ? text : text.slice(blank + 2);

  // The mbox "From " line and any trailing mbox separator are not content.
  return body.replace(/^From \S+.*\n/, "").trimEnd() + "\n";
}

/**
 * The author a patch names for itself, when that is not the person who sent it.
 *
 * `git send-email` puts `From: <author>` as the first line of the body when the
 * author differs from the sender, and `git am` reads it back. It matters here
 * because the lore side of this tool searches by sender: carrying somebody
 * else's patch in your series puts it in your results, and reporting it as
 * yours would be claiming their work.
 */
export function bodyAuthor(body) {
  const first = String(body).split("\n", 1)[0] ?? "";
  const match = first.match(/^From:\s*(.*?)\s*<([^>]+)>\s*$/);
  if (!match) return null;
  return { name: match[1].replace(/^"|"$/g, "").trim() || null, email: match[2].trim() };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Write each patch that has a lore URL into `dir`, and record the filename.
 *
 * Fetched one at a time with a pause between, deliberately. These are somebody
 * else's servers, and a tool that tears through a few hundred of their pages on
 * a schedule is one they are right to block. Anything already on disk is left
 * alone, so a cached run costs nothing.
 */
/** Record the real author on a patch its sender did not write. */
function noteAuthor(patch, body) {
  const author = bodyAuthor(body);
  if (!author) return;
  const sender = String(patch?.author?.email ?? "").toLowerCase();
  if (author.email.toLowerCase() === sender) return;
  patch.carried = author;
}

/**
 * Delete the patch bodies no reported patch refers to any more.
 *
 * A reroll strands the version before it. The row keeps the newest message-id,
 * so the file named after the old one stays on disk for ever, linked by nothing
 * and still served: four patches resent twice is eight dead files, and over a
 * few series that is most of the directory.
 *
 * Two things keep this from being the dangerous kind of delete. Only a name
 * this tool could have written itself is considered, which is what `safeName`
 * leaving it unchanged proves. And an empty keep set prunes nothing: a run that
 * reported no patches at all is a broken run, not an instruction to delete
 * every patch body in the directory.
 */
export async function prunePatches(patches, { dir, log = () => {} }) {
  const keep = new Set((patches ?? []).map((patch) => patch?.patch).filter(Boolean));
  if (!keep.size) return { removed: [] };

  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const removed = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const { name } = entry;
    if (!name.endsWith(".patch") || keep.has(name)) continue;
    if (`${safeName(name.slice(0, -".patch".length))}.patch` !== name) continue;

    await rm(path.join(dir, name), { force: true });
    removed.push(name);
  }

  if (removed.length) log(`patches: ${removed.length} stale body(ies) removed`);
  return { removed };
}

export async function fetchPatches(patches, { dir, fetchImpl = fetch, delayMs = 250, prune = false, log = () => {} }) {
  await mkdir(dir, { recursive: true });

  let written = 0;
  let reused = 0;
  const failures = [];

  for (const patch of patches) {
    const id = messageId(patch.lore);
    if (!id) continue;

    const name = `${safeName(id)}.patch`;
    const target = path.join(dir, name);

    const existing = await readFile(target, "utf8").catch(() => null);
    if (existing !== null) {
      patch.patch = name;
      noteAuthor(patch, existing);
      reused++;
      continue;
    }

    try {
      const response = await fetchImpl(`https://lore.kernel.org/all/${encodeURIComponent(id)}/raw`, {
        headers: { "user-agent": USER_AGENT, accept: "text/plain" },
      });
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      const body = stripEnvelope(await response.text());
      await writeFile(target, body);
      patch.patch = name;
      noteAuthor(patch, body);
      written++;
    } catch (error) {
      failures.push(`${id}: ${error.message}`);
    }

    await sleep(delayMs);
  }

  log(`patches: ${written} fetched, ${reused} already on disk, ${failures.length} failed`);

  /* After fetching, so a body that was just written is never a candidate. */
  const { removed } = prune ? await prunePatches(patches, { dir, log }) : { removed: [] };

  return { written, reused, failures, removed };
}
