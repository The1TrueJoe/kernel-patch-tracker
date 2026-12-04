import { execFile } from "node:child_process";
import { mkdir, access, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Linux is large enough that the default 1 MB buffer truncates a long log. */
const MAX_BUFFER = 64 * 1024 * 1024;

export async function git(args, { cwd, timeout = 30 * 60_000 } = {}) {
  const { stdout } = await run("git", args, {
    cwd,
    timeout,
    maxBuffer: MAX_BUFFER,
    env: {
      ...process.env,
      // Nothing here is interactive, and a credential or SSH prompt in CI hangs
      // the job until the whole workflow times out.
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "echo",
      GIT_SSH_COMMAND: "ssh -oBatchMode=yes",
      GIT_CONFIG_NOSYSTEM: "1",
      LC_ALL: "C",
    },
  });
  return stdout;
}

const exists = (p) =>
  access(p).then(
    () => true,
    () => false
  );

/**
 * Make sure `tree` is present under `cacheDir` and up to date.
 *
 * The clone is bare and partial. Nothing this tool does reads a file's
 * contents — it scans commit metadata and asks which tags contain a commit —
 * so `--filter=tree:0` fetches the commit graph alone. That is the difference
 * between a few hundred megabytes and several gigabytes for mainline, which
 * decides whether this is runnable on a hosted runner at all.
 */
export async function syncTree(tree, { cacheDir, filter = "tree:0", depthSince = null, log = () => {} }) {
  const dir = path.join(cacheDir, `${tree.name}.git`);
  await mkdir(cacheDir, { recursive: true });

  const fresh = !(await exists(path.join(dir, "HEAD")));
  if (!fresh) {
    /*
     * Only the branch that is actually read, never `refs/heads/*`.
     *
     * A shallow clone is shallow on the branch it was cloned for and nothing
     * else, so fetching every branch pulls their full history and quietly
     * undoes the window — a 500 MB cache became 3 GB that way, while still
     * reporting itself as shallow. The window is re-stated on each fetch for
     * the same reason.
     */
    const branch = tree.ref ?? (await defaultBranch(dir));
    const args = ["fetch", "--quiet", "--prune", tree.tags ? "--tags" : "--no-tags"];
    if (depthSince && (await exists(path.join(dir, "shallow")))) {
      args.push(`--shallow-since=${depthSince}`);
    }
    args.push("origin", `+refs/heads/${branch}:refs/heads/${branch}`);
    await git(args, { cwd: dir });
    return dir;
  }

  /**
   * Cloning is attempted narrow first, then widened.
   *
   * `--shallow-since` is not universally answerable: some servers fail it
   * outright with "error processing shallow info", and a tree that cannot be
   * cloned is a tree whose patches silently drop to `posted`, which is a wrong
   * answer rather than a missing one. So a failed narrow clone falls back to a
   * wider one and says so, rather than losing the tree.
   */
  const attempts = [];
  if (depthSince) {
    attempts.push({ args: [`--shallow-since=${depthSince}`], note: `since ${depthSince}` });
    attempts.push({ args: ["--depth=25000"], note: "the last 25000 commits" });
  }
  // A full clone is deliberately NOT in this list for a tree that cannot be
  // filtered. Falling back to one turned a 500 MB tree into 3.5 GB, which is a
  // worse outcome than saying the tree could not be read: the run would blow
  // the runner's disk and the cache budget to answer a question linux-next has
  // already answered.
  if (!depthSince) attempts.push({ args: [], note: "full history" });

  let lastError;
  for (const attempt of attempts) {
    const args = ["clone", "--bare", "--quiet"];
    if (filter && filter !== "none") args.push(`--filter=${filter}`);
    if (!tree.tags) args.push("--no-tags");
    args.push(...attempt.args);
    args.push(tree.url, dir);

    try {
      await git(args);
      return dir;
    } catch (error) {
      lastError = error;
      await rm(dir, { recursive: true, force: true });
      const next = attempts[attempts.indexOf(attempt) + 1];
      log(
        `WARN tree ${tree.name}: could not clone ${attempt.note} (${firstLine(error)})` +
          (next ? `; trying ${next.note}` : "")
      );
    }
  }

  throw new Error(
    `tree ${tree.name}: every bounded clone was refused by the server ` +
      `(${firstLine(lastError)}). Its patches will be reported from whatever other ` +
      `tree or from lore sees them. linux-next carries this tree's work within a day, ` +
      `so naming it separately is usually unnecessary.`
  );
}

/** The branch a bare clone's HEAD points at. */
async function defaultBranch(dir) {
  try {
    const head = (await git(["symbolic-ref", "--short", "HEAD"], { cwd: dir })).trim();
    if (head) return head;
  } catch {
    /* fall through */
  }
  return "master";
}

/** git puts the useful part of a failure on one of the last few stderr lines. */
function firstLine(error) {
  const text = String(error?.stderr ?? error?.message ?? error);
  const fatal = text.split("\n").find((line) => line.startsWith("fatal:"));
  return (fatal ?? text.split("\n")[0] ?? "").trim();
}

/** The ref a tree's commits are read from — its configured branch, else HEAD. */
export async function treeRef(dir, tree) {
  if (tree.ref) return tree.ref;
  try {
    const head = (await git(["symbolic-ref", "--quiet", "HEAD"], { cwd: dir })).trim();
    if (head) return head;
  } catch {
    /* A bare mirror can have a detached HEAD; fall through. */
  }
  for (const candidate of ["master", "main", "next"]) {
    try {
      await git(["rev-parse", "--verify", "--quiet", `refs/heads/${candidate}`], { cwd: dir });
      return candidate;
    } catch {
      /* try the next one */
    }
  }
  return "HEAD";
}

const FIELDS = ["%H", "%an", "%ae", "%aI", "%cI", "%s"];
const SEP = "\u001f";
const REC = "\u001e";

/**
 * Every commit on `ref` authored by one of `authors`, newest first.
 *
 * Matching is on the author, never the committer: a maintainer applying the
 * patch becomes its committer, so matching the committer would find nothing
 * once a patch is actually accepted — exactly the case that matters.
 */
export async function commitsByAuthor(dir, ref, authors, { since = null } = {}) {
  if (!authors.length) return [];

  const args = ["log", ref, `--format=${FIELDS.join(SEP)}${REC}`, "--no-merges", "--regexp-ignore-case"];
  for (const author of authors) args.push(`--author=${author}`);
  if (since) args.push(`--since=${since}`);

  let stdout;
  try {
    stdout = await git(args, { cwd: dir });
  } catch (error) {
    if (/unknown revision|bad revision|ambiguous argument/i.test(String(error.stderr ?? error))) return [];
    throw error;
  }

  return stdout
    .split(REC)
    .map((record) => record.replace(/^\n/, ""))
    .filter((record) => record.trim())
    .map((record) => {
      const [sha, authorName, authorEmail, authorDate, commitDate, subject] = record.split(SEP);
      return { sha, authorName, authorEmail, authorDate, commitDate, subject: (subject ?? "").trim() };
    });
}

/**
 * The earliest kernel release containing `sha`, or null if there is none yet.
 *
 * An -rc tag is deliberately not a release: a patch in v7.5-rc3 has not shipped
 * and should not be announced as though it had. It is reported separately as
 * the rc the commit first appeared in.
 */
export async function releaseContaining(dir, sha) {
  let stdout;
  try {
    stdout = await git(["tag", "--contains", sha, "--list", "v*", "--sort=creatordate"], { cwd: dir });
  } catch {
    return { release: null, rc: null };
  }
  const tags = stdout.split("\n").map((t) => t.trim()).filter(Boolean);
  const release = tags.find((t) => /^v\d+(\.\d+)*$/.test(t)) ?? null;
  const rc = tags.find((t) => /-rc\d+$/.test(t)) ?? null;
  return { release, rc };
}

/** The newest tag on the tree, used to name the release a merged patch is headed for. */
export async function latestTag(dir) {
  try {
    const stdout = await git(["tag", "--list", "v*", "--sort=-creatordate"], { cwd: dir });
    return stdout.split("\n").map((t) => t.trim()).filter(Boolean)[0] ?? null;
  } catch {
    return null;
  }
}

export async function describeHead(dir, ref) {
  try {
    return (await git(["describe", "--tags", "--abbrev=0", ref], { cwd: dir })).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Did the server honour the partial-clone filter we asked for?
 *
 * A server that does not advertise `filter` ignores it without a word, and the
 * only symptom is a clone orders of magnitude bigger than intended — which on
 * a hosted runner shows up as a full disk rather than as an error anyone can
 * read. git records the filter in the config only when it actually took, so
 * that is what gets checked.
 */
export async function filterApplied(dir) {
  try {
    const value = await git(["config", "--get", "remote.origin.partialclonefilter"], { cwd: dir });
    return Boolean(value.trim());
  } catch {
    return false;
  }
}

export async function revParse(dir, ref) {
  try {
    return (await git(["rev-parse", ref], { cwd: dir })).trim() || null;
  } catch {
    return null;
  }
}
