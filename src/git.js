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

/** Is this branch in the clone? */
const hasBranch = (dir, branch) =>
  git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: dir }).then(
    () => true,
    () => false
  );

/**
 * The branch a bare clone's HEAD points at.
 *
 * A tree given as a bare URL names no branch of its own, and the one to read is
 * then whatever the server called its default. `git clone --bare` writes that
 * into HEAD as a symref, so it can be read back out of the clone rather than
 * asked for over the network again.
 *
 * Where HEAD names nothing the clone actually holds, the branches present are
 * the only honest answer. `master` and `main` are preferred among them because
 * a kernel tree uses one or the other, and guessing a staging branch would read
 * work the maintainer has not committed to.
 */
async function defaultBranch(dir) {
  const head = (await git(["symbolic-ref", "--short", "HEAD"], { cwd: dir }).catch(() => "")).trim();
  if (head && (await hasBranch(dir, head))) return head;

  const present = (
    await git(["for-each-ref", "--format=%(refname:short)", "refs/heads"], { cwd: dir }).catch(() => "")
  )
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  return present.find((branch) => branch === "master" || branch === "main") ?? present[0] ?? head ?? "master";
}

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

  const refs = tree.refs?.length ? tree.refs : [null];
  const fresh = !(await exists(path.join(dir, "HEAD")));

  if (!fresh) {
    for (const ref of refs) {
      const branch = ref ?? (await defaultBranch(dir));
      const args = ["fetch", "--quiet", "--prune", tree.tags ? "--tags" : "--no-tags"];
      if (depthSince && (await exists(path.join(dir, "shallow")))) {
        args.push(`--shallow-since=${depthSince}`);
      }
      args.push("origin", `+refs/heads/${branch}:refs/heads/${branch}`);
      try {
        await git(args, { cwd: dir });
      } catch (error) {
        log(`WARN tree ${tree.name}: could not update ${branch} (${firstLine(error)})`);
      }
    }
    return dir;
  }

  /**
   * Clone one branch, then add the rest.
   *
   * `--single-branch` is not an optimisation here, it is what makes a bounded
   * clone possible at all. Several kernel.org trees fail `--shallow-since`
   * outright with "error processing shallow info" when the server has to work
   * out a shallow boundary across every branch at once; restricted to one
   * branch, the same request succeeds. jic23/iio is one of them, and it is a
   * tree whose patches would otherwise be reported as still awaiting review
   * after the maintainer had already applied them.
   */
  const primary = refs[0];
  const attempts = [];
  if (depthSince) {
    attempts.push({ args: [`--shallow-since=${depthSince}`], note: `since ${depthSince}` });
    attempts.push({ args: ["--depth=25000"], note: "the last 25000 commits" });
  }
  if (!depthSince) attempts.push({ args: [], note: "full history" });

  let lastError;
  for (const attempt of attempts) {
    const args = ["clone", "--bare", "--quiet"];
    if (filter && filter !== "none") args.push(`--filter=${filter}`);
    if (!tree.tags) args.push("--no-tags");
    if (primary) args.push("--single-branch", "--branch", primary);
    args.push(...attempt.args, tree.url, dir);

    try {
      await git(args);
      // The remaining branches are added to the clone that already exists, so
      // a tree that stages work twice is read from both.
      for (const ref of refs.slice(1)) {
        const fetchArgs = ["fetch", "--quiet", "--no-tags"];
        if (depthSince) fetchArgs.push(`--shallow-since=${depthSince}`);
        fetchArgs.push("origin", `+refs/heads/${ref}:refs/heads/${ref}`);
        try {
          await git(fetchArgs, { cwd: dir });
        } catch (error) {
          log(`WARN tree ${tree.name}: could not add ${ref} (${firstLine(error)})`);
        }
      }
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
      `(${firstLine(lastError)}).`
  );
}

/** git puts the useful part of a failure on one of the last few stderr lines. */
function firstLine(error) {
  const text = String(error?.stderr ?? error?.message ?? error);
  const fatal = text.split("\n").find((line) => line.startsWith("fatal:"));
  return (fatal ?? text.split("\n")[0] ?? "").trim();
}

/** Every ref of this tree that exists in the clone, as local branch names. */
export async function treeRefs(dir, tree) {
  const wanted = tree.refs?.length ? tree.refs : [await defaultBranch(dir)];
  const present = [];
  for (const ref of wanted) {
    try {
      await git(["rev-parse", "--verify", "--quiet", `refs/heads/${ref}`], { cwd: dir });
      present.push(ref);
    } catch {
      /* A branch the maintainer has retired is not an error. */
    }
  }
  return present.length ? present : ["HEAD"];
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

/**
 * One file's contents at `ref`, or null when it cannot be read.
 *
 * The clone is filtered down to the commit graph, so this is the one thing
 * here that needs an object the clone does not already hold: git fetches the
 * blob from the promisor remote on demand. That costs a round trip and works
 * only while the remote is reachable, which is why every caller has to accept
 * null as an answer rather than treating it as a failed run.
 */
export async function readFileAt(dir, ref, file) {
  try {
    return await git(["show", `${ref}:${file}`], { cwd: dir });
  } catch {
    return null;
  }
}
