/**
 * Which patches touch code the author is the maintainer of.
 *
 * Sending a patch to a subsystem and maintaining that subsystem are different
 * kinds of work, and a list that reports them identically flattens the most
 * interesting distinction on it. Maintainership is a matter of record, though,
 * and the record is MAINTAINERS: a section naming the author on an `M:` line
 * says which paths are theirs, so a patch touching one of those paths is work
 * on their own code and everything else is a contribution to somebody else's.
 *
 * Two sources, because one of them is always behind. Mainline's MAINTAINERS is
 * authoritative but only knows about sections that have already landed, and a
 * brand new driver is exactly the case where the author is most obviously its
 * maintainer and mainline has never heard of it. So the sections a tracked
 * patch *adds* count too: a patch adding `M: <you>` together with `F:` lines
 * states the claim itself, months before the tree agrees.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

/** `M:`, `F:`, `X:` and the rest: one uppercase letter, a colon, a value. */
const TAG = /^([A-Z]):\s*(.*)$/;

/**
 * An `F:` or `X:` pattern as a predicate over a repository path.
 *
 * MAINTAINERS globs are shell-shaped and almost always one of three things: an
 * exact file, a directory with a trailing slash meaning everything beneath it,
 * or a name with a `*` in it. `*` and `?` stop at a slash here, so
 * `drivers/net/*.c` does not quietly claim a subdirectory.
 */
export function fileMatcher(pattern) {
  const glob = String(pattern ?? "").trim();
  if (!glob) return null;

  if (glob.endsWith("/")) {
    const dir = glob.slice(0, -1);
    return (file) => file === dir || file.startsWith(glob);
  }

  const source = glob
    .replace(/[.+^${}()|[\]\\]/g, (char) => `\\${char}`)
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]");
  const pattern_ = new RegExp(`^${source}$`);
  return (file) => pattern_.test(file);
}

/**
 * The sections of a MAINTAINERS file that name one of `emails` as maintainer.
 *
 * Only `M:` counts. `R:` is a designated reviewer and `L:` is a list, and
 * neither is the same claim — being asked to look at a driver is not owning it.
 *
 * Blocks are split on blank lines, which is the format's own structure, and a
 * block with no `F:` line is dropped because it says nothing about which files
 * are covered. That also quietly discards the file's long prose preamble.
 */
function blocks(text) {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .split(/\n[ \t]*\n/)
    .map((block) => {
      let name = null;
      const maintainers = [];
      const files = [];
      const exclude = [];

      for (const line of block.split("\n")) {
        if (!line.trim()) continue;
        const tag = line.match(TAG);
        if (!tag) {
          /* The first line that is not a tag is the section's title. A hunk can
             begin below it, and then the section is nameless but still real. */
          name = name ?? line.trim();
          continue;
        }

        const [, key, value] = tag;
        if (key === "M") maintainers.push((value.match(/<([^>]+)>/)?.[1] ?? value).trim().toLowerCase());
        else if (key === "F") files.push(value.trim());
        else if (key === "X") exclude.push(value.trim());
      }

      return { name, maintainers, files, exclude };
    })
    .filter((block) => block.files.length);
}

export function parseMaintainers(text, emails) {
  const wanted = new Set((emails ?? []).map((email) => String(email).toLowerCase()));
  if (!wanted.size) return [];

  return blocks(text)
    .filter((block) => block.maintainers.some((email) => wanted.has(email)))
    .map(({ name, files, exclude }) => ({ name, files, exclude }));
}

/**
 * Blocks that cover files and name no maintainer at all.
 *
 * A hunk adding one `F:` line to an existing section often reaches neither the
 * title above it nor the `M:` line, and then the paths it covers belong to
 * nobody as far as the text goes — the seventh patch of a series adding the
 * reset driver to a section the third patch created is exactly this. These are
 * never a section on their own: `mergeSections` only attaches one to a section
 * already known to be yours, and only when they have an `F:` line in common.
 *
 * A block naming somebody else is not here. That is the distinction worth
 * drawing: silence can be attributed from context, an answer cannot.
 */
export function orphanSections(text) {
  return blocks(text)
    .filter((block) => !block.maintainers.length)
    .map(({ name, files, exclude }) => ({ name, files, exclude }));
}

/**
 * The MAINTAINERS file as this patch leaves it, for the parts it touches.
 *
 * Context and added lines, removals dropped: the new side of every hunk against
 * MAINTAINERS. Hunks are joined with a blank line so that two unrelated edits
 * can never be read as one section, and because `parseMaintainers` splits on
 * blank lines, a hunk that begins mid-section still parses as far as it goes.
 *
 * The hunk header's trailing context is kept, not thrown away. git puts the
 * nearest preceding line that looks like a declaration there, and in a file of
 * `M:` and `F:` lines that is usually the maintainer line itself — which is the
 * only thing standing between a hunk that adds one `F:` to an existing section
 * and that line being attributable to nobody.
 */
export function maintainersDiff(body) {
  const out = [];
  let target = false;
  let hunk = false;

  for (const line of String(body ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")) {
    if (line.startsWith("diff --git ")) {
      target = /\sb\/MAINTAINERS$/.test(line);
      hunk = false;
      continue;
    }
    if (!target) continue;

    const header = line.match(/^@@ [^@]*@@ ?(.*)$/);
    if (header) {
      if (out.length) out.push("");
      if (header[1].trim()) out.push(header[1]);
      hunk = true;
      continue;
    }
    if (line.startsWith("@@")) {
      if (out.length) out.push("");
      hunk = true;
      continue;
    }
    if (!hunk) continue;

    /* A mailer that strips trailing whitespace turns a blank context line into
       an empty one, so an empty line is context and not the end of the hunk. */
    if (line === "") out.push("");
    else if (line.startsWith("+") || line.startsWith(" ")) out.push(line.slice(1));
    else if (!line.startsWith("-")) hunk = false;
  }

  return out.join("\n");
}

/** The repository paths a patch touches, from its diff headers. */
export function touchedFiles(body) {
  const text = String(body ?? "").replace(/\r\n/g, "\n");
  const files = new Set();

  for (const match of text.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)) {
    files.add(match[1]);
    files.add(match[2]);
  }
  /* Renames and mode-only changes have no `+++` line; deletions have no `b/`
     side. Between the two forms every path a patch names is covered. */
  for (const match of text.matchAll(/^(?:\+\+\+|---) [ab]\/(\S+)$/gm)) files.add(match[1]);

  files.delete("/dev/null");
  return [...files];
}

/** The sections among `sections` that cover at least one of `files`. */
export function covers(sections, files) {
  const names = [];

  for (const section of sections ?? []) {
    const include = (section.files ?? []).map(fileMatcher).filter(Boolean);
    const exclude = (section.exclude ?? []).map(fileMatcher).filter(Boolean);
    const hit = (files ?? []).some(
      (file) => include.some((match) => match(file)) && !exclude.some((match) => match(file))
    );
    if (hit) names.push(section.name ?? null);
  }

  return names;
}

/**
 * One section per name, with every `F:` line anybody contributed to it.
 *
 * A series spreads a new section over its patches: the one adding the binding
 * adds that `F:` line and the one adding the driver adds the other. Read apart,
 * each patch covers only the file it happened to add. Merged by section name,
 * the section is whole, and every patch in the series is judged against all of
 * it — which is the whole point, since the driver and its binding are one piece
 * of work with one maintainer.
 */
export function mergeSections(sections, orphans = []) {
  const copy = (section) => ({
    name: section.name ?? null,
    files: [...(section.files ?? [])],
    exclude: [...(section.exclude ?? [])],
  });

  const absorb = (into, section) => {
    for (const file of section.files) if (!into.files.includes(file)) into.files.push(file);
    for (const file of section.exclude) if (!into.exclude.includes(file)) into.exclude.push(file);
  };

  const merged = [];
  const byName = new Map();
  const nameless = [];

  for (const section of sections ?? []) {
    const one = copy(section);
    if (!one.name) {
      nameless.push(one);
      continue;
    }
    const existing = byName.get(one.name);
    if (existing) absorb(existing, one);
    else {
      byName.set(one.name, one);
      merged.push(one);
    }
  }

  /* A hunk too far from its own title to include it is matched back to the
     section by the `F:` lines it has in common with one — the patch adding the
     driver repeats the binding's line as context, which is exactly the overlap
     that identifies it. Where nothing overlaps it stands on its own: unnamed,
     but still a set of paths that are yours. */
  for (const one of nameless) {
    const host = merged.find((candidate) => one.files.some((file) => candidate.files.includes(file)));
    if (host) absorb(host, one);
    else merged.push(one);
  }

  /* Blocks that claim nobody, attached by the same overlap and never standing
     alone. Repeated to a fixed point, because attaching one can give another
     the `F:` line it overlaps on. */
  let pending = (orphans ?? []).map(copy);
  while (pending.length) {
    const left = [];
    for (const one of pending) {
      const host = merged.find((candidate) => one.files.some((file) => candidate.files.includes(file)));
      if (host) absorb(host, one);
      else left.push(one);
    }
    if (left.length === pending.length) break;
    pending = left;
  }

  return merged;
}

/**
 * Mark the patches that touch code `emails` maintains.
 *
 * Reads the bodies this run already fetched rather than asking lore again, and
 * so says nothing at all about a patch whose body is missing: being unable to
 * see a diff is not evidence that it touches nobody's files, and a missing pill
 * is the honest form of not knowing.
 */
export async function markMaintained(patches, { dir, emails, base = "", log = () => {} }) {
  const bodies = new Map();

  for (const patch of patches ?? []) {
    if (!patch?.patch) continue;
    const body = await readFile(path.join(dir, patch.patch), "utf8").catch(() => null);
    if (body !== null) bodies.set(patch, body);
  }

  const declared = [];
  const orphans = [];
  for (const body of bodies.values()) {
    const diff = maintainersDiff(body);
    declared.push(...parseMaintainers(diff, emails));
    orphans.push(...orphanSections(diff));
  }
  const sections = mergeSections([...parseMaintainers(base, emails), ...declared], orphans);

  if (!sections.length) return { marked: 0, sections };

  let marked = 0;
  for (const [patch, body] of bodies) {
    const names = covers(sections, touchedFiles(body));
    if (!names.length) continue;
    patch.maintained = true;
    patch.maintains = names.filter(Boolean);
    marked++;
  }

  log(
    `maintainer: ${marked} patch(es) touch code you maintain, across ${sections.length} section(s) ` +
      `(${sections.map((section) => section.name ?? "unnamed").join(", ")})`
  );

  return { marked, sections };
}
