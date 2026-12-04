import {
  commitsByAuthor,
  describeHead,
  filterApplied,
  latestTag,
  releaseContaining,
  revParse,
  syncTree,
  treeRef,
} from "./git.js";
import { searchLore } from "./lore.js";
import { commitKey, looseKey, normalizeSubject, STATUS_RANK, subsystemOf } from "./patch.js";
import { resolveTrees } from "./trees.js";

/**
 * The next release a patch sitting in mainline is headed for.
 *
 * Mainline's newest tag during a development cycle is vX.Y-rcN, and the
 * release that follows it is vX.Y — the rc count never changes the number.
 * Outside a cycle the newest tag is vX.Y and the next release is vX.(Y+1),
 * which is a guess, so it is reported as a prediction and never as fact.
 */
export function nextRelease(tag) {
  if (!tag) return null;
  const rc = tag.match(/^(v\d+\.\d+)-rc\d+$/);
  if (rc) return rc[1];
  const release = tag.match(/^v(\d+)\.(\d+)$/);
  if (release) return `v${release[1]}.${Number(release[2]) + 1}`;
  return null;
}

/**
 * Where every patch by `authors` currently stands, across `trees` and lore.
 *
 * A patch is reported at the furthest point it has reached, because that is the
 * one true thing about it: being queued in net-next does not stop being true
 * when it reaches mainline, but it stops being the interesting fact.
 */
export async function track({
  authors,
  trees: treeSpecs = ["mainline", "linux-next"],
  cacheDir = ".cache/kernel-patch-tracker",
  since = "3 years ago",
  filter = "tree:0",
  includeLore = true,
  loreLimit = 200,
  log = () => {},
  fetchImpl = fetch,
}) {
  if (!authors?.length) throw new Error("At least one author (an email address) is required.");

  const trees = resolveTrees(treeSpecs);
  if (!trees.length) throw new Error("At least one tree is required.");

  /** key -> patch record, built up as each tree is scanned. */
  const patches = new Map();
  const treeReports = [];
  const warnings = [];

  const upsert = (commit, treeName) => {
    const key = commitKey(commit);
    let patch = patches.get(key);
    if (!patch) {
      patch = {
        subject: commit.subject,
        subsystem: subsystemOf(commit.subject),
        author: { name: commit.authorName, email: commit.authorEmail },
        authorDate: commit.authorDate,
        status: "queued",
        release: null,
        rc: null,
        predictedRelease: null,
        trees: [],
        lore: null,
      };
      patches.set(key, patch);
    }
    if (!patch.trees.some((t) => t.name === treeName)) {
      patch.trees.push({ name: treeName, sha: commit.sha, commitDate: commit.commitDate });
    }
    return patch;
  };

  const promote = (patch, status) => {
    if (STATUS_RANK[status] > STATUS_RANK[patch.status]) patch.status = status;
  };

  for (const tree of trees) {
    log(`tree ${tree.name}: syncing ${tree.url}`);
    let dir;
    try {
      // Mainline is cloned deep because `git tag --contains` needs real
      // history to answer with: a grafted clone cannot say which release
      // holds a commit, which is the one question mainline is here to answer.
      // Every other tree only has to say "this commit is present", so its
      // clone is cut off at the same date the scan stops at.
      dir = await syncTree(tree, { cacheDir, filter, depthSince: tree.tags ? null : since });
    } catch (error) {
      // One unreachable tree must not lose the other trees' results: a kernel.org
      // mirror being briefly down would otherwise blank the whole page.
      const message = `tree ${tree.name}: ${error.shortMessage ?? error.message}`;
      warnings.push(message);
      log(`WARN ${message}`);
      treeReports.push({ name: tree.name, url: tree.url, ok: false, error: String(error.message ?? error) });
      continue;
    }

    // A host that does not advertise `filter` ignores it in silence, and the
    // only symptom is a clone orders of magnitude larger than intended. Say so,
    // because on a runner it surfaces as a full disk rather than as an error.
    if (filter && filter !== "none" && tree.tags && !(await filterApplied(dir))) {
      const message =
        `tree ${tree.name}: the server ignored --filter=${filter}, so this is a full clone. ` +
        `Point it at a host that supports partial clone (github.com does; git.kernel.org does not).`;
      warnings.push(message);
      log(`WARN ${message}`);
    }

    const ref = await treeRef(dir, tree);
    const commits = await commitsByAuthor(dir, ref, authors, { since });
    log(`tree ${tree.name}: ${commits.length} commit(s) on ${ref}`);

    const newest = tree.tags ? await latestTag(dir) : null;

    for (const commit of commits) {
      const patch = upsert(commit, tree.name);

      if (!tree.tags) {
        promote(patch, "queued");
        continue;
      }

      const { release, rc } = await releaseContaining(dir, commit.sha);
      if (release) {
        promote(patch, "released");
        patch.release = patch.release ?? release;
        patch.rc = patch.rc ?? rc;
      } else {
        promote(patch, "mainline");
        patch.rc = patch.rc ?? rc;
        patch.predictedRelease = patch.predictedRelease ?? nextRelease(rc ?? newest);
      }
    }

    treeReports.push({
      name: tree.name,
      url: tree.url,
      ok: true,
      ref,
      head: await revParse(dir, ref),
      describe: await describeHead(dir, ref),
      commits: commits.length,
    });
  }

  if (includeLore) {
    /** Subject+author, for attaching a posting to the commit it became. */
    const bySubject = new Map();
    for (const patch of patches.values()) {
      bySubject.set(looseKey({ authorEmail: patch.author.email, subject: patch.subject }), patch);
    }

    for (const author of authors) {
      let entries;
      try {
        entries = await searchLore(author, { limit: loreLimit, fetchImpl });
      } catch (error) {
        const message = `lore search for ${author}: ${error.message}`;
        warnings.push(message);
        log(`WARN ${message}`);
        continue;
      }
      log(`lore: ${entries.length} message(s) for ${author}`);

      for (const entry of entries) {
        const key = looseKey({ authorEmail: author, subject: entry.subject });
        const existing = bySubject.get(key);
        if (existing) {
          existing.lore = existing.lore ?? entry.url;
          continue;
        }
        // Posted and in no tree: the state no git tree can report.
        const patch = {
          subject: String(entry.subject).replace(/^\s*\[[^\]]*\]\s*/, "").trim(),
          subsystem: subsystemOf(String(entry.subject).replace(/^\s*\[[^\]]*\]\s*/, "")),
          author: { name: entry.authorName ?? null, email: author },
          authorDate: entry.date ?? null,
          status: "posted",
          release: null,
          rc: null,
          predictedRelease: null,
          trees: [],
          lore: entry.url,
        };
        patches.set(`lore\u0000${key}`, patch);
        bySubject.set(key, patch);
      }
    }
  }

  const all = [...patches.values()].sort((a, b) => {
    const rank = STATUS_RANK[b.status] - STATUS_RANK[a.status];
    if (rank) return rank;
    return String(b.authorDate ?? "").localeCompare(String(a.authorDate ?? ""));
  });

  const summary = { total: all.length, released: 0, mainline: 0, queued: 0, posted: 0 };
  for (const patch of all) summary[patch.status]++;

  return {
    generatedAt: new Date().toISOString(),
    authors,
    since,
    trees: treeReports,
    summary,
    warnings,
    patches: all,
  };
}

export { normalizeSubject };
