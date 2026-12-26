import {
  commitsByAuthor,
  describeHead,
  filterApplied,
  latestTag,
  readFileAt,
  releaseContaining,
  revParse,
  syncTree,
  treeRefs,
} from "./git.js";
import { searchLore } from "./lore.js";
import {
  commitKey,
  isTerminal,
  looseKey,
  normalizeSubject,
  patchKey,
  seriesOf,
  STATUS_RANK,
  subsystemOf,
} from "./patch.js";
import { markMaintained } from "./maintainers.js";
import { fetchPatches } from "./patchfile.js";
import { isExcluded, supersededPatches } from "./select.js";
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
 * The patches a previous run already settled, if that run is still comparable.
 *
 * Only terminal patches come forward. Anything still in flight is re-derived
 * every run, because it can still move — a maintainer can drop a queued patch
 * as easily as merge it, and carrying that forward would leave a row on the
 * page that no tree agrees with any more.
 */
export function carryForward({ previous, authors, trees, refresh, log = () => {} }) {
  if (refresh) {
    log("carry-forward: disabled by refresh, scanning everything");
    return [];
  }
  const prior = previous?.patches;
  if (!Array.isArray(prior) || prior.length === 0) return [];

  const sameAuthors =
    Array.isArray(previous.authors) &&
    previous.authors.length === authors.length &&
    previous.authors.every((a) => authors.some((b) => b.toLowerCase() === String(a).toLowerCase()));

  // A tree added since the last run may hold patches the last run never looked
  // for, so its first appearance has to be a full scan.
  const priorTrees = new Set((previous.trees ?? []).map((t) => t?.name));
  const sameTrees = trees.every((tree) => priorTrees.has(tree.name));

  if (!sameAuthors || !sameTrees) {
    log("carry-forward: authors or trees changed since the last run, scanning everything");
    return [];
  }

  const frozen = prior.filter((patch) => isTerminal(patch));
  if (frozen.length) log(`carry-forward: ${frozen.length} released patch(es) taken as final`);
  return frozen;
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
  treeSince = "9 months ago",
  filter = "tree:0",
  includeLore = true,
  loreLimit = 200,
  exclude = [],
  prune = true,
  previous = null,
  refresh = false,
  allowPartial = false,
  patchDir = null,
  log = () => {},
  fetchImpl = fetch,
}) {
  if (!authors?.length) throw new Error("At least one author (an email address) is required.");

  const trees = resolveTrees(treeSpecs);
  if (!trees.length) throw new Error("At least one tree is required.");

  /**
   * Patches a previous run already resolved to a release.
   *
   * These are never looked for again. That is the whole reason the history
   * window can stay short: without it, every run would have to scan back far
   * enough to rediscover a patch released years ago, and the clone would have
   * to be deep enough to contain it, for ever.
   *
   * The carried-forward set is only trusted when it was produced for the same
   * authors and the same trees. A new author or a newly added tree could have
   * patches the old run never looked for, so that case rescans from scratch.
   */
  const carried = carryForward({ previous, authors, trees, refresh, log });

  /** key -> patch record, built up as each tree is scanned. */
  const patches = new Map(carried.map((patch) => [patchKey(patch), patch]));
  const treeReports = [];
  const warnings = [];

  const upsert = (commit, treeName) => {
    const key = commitKey(commit);
    let patch = patches.get(key);
    // A carried-forward patch is already in its final state; finding it again
    // in some tree tells us nothing new, and must not demote it.
    if (patch && isTerminal(patch)) return patch;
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

  /** Where a commit found in `tree` puts the patch it belongs to. */
  const place = async (patch, commit, tree, dir, newest) => {
    if (!tree.tags) {
      promote(patch, "queued");
      return;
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
  };

  /* Kept so a second pass can read the same clones rather than cloning again. */
  const scanned = [];

  for (const tree of trees) {
    log(`tree ${tree.name}: syncing ${tree.url}`);
    let dir;
    try {
      // Mainline is cloned deep because `git tag --contains` needs real
      // history to answer with: a grafted clone cannot say which release
      // holds a commit, which is the one question mainline is here to answer.
      // Every other tree only has to say "this commit is present", so its
      // clone is cut off at the same date the scan stops at.
      // Two different windows, because the two kinds of tree answer two
      // different questions. Mainline is asked "which release contains this",
      // which needs real history, so it is cloned deep and filtered down to the
      // commit graph. Every other tree is only ever asked "is this queued right
      // now", and a patch sitting in a maintainer tree is months from merging,
      // not years — so those are cut off at `treeSince`. That matters most on
      // hosts that ignore `--filter`, where the window is the only thing
      // keeping full file trees out of the clone.
      dir = await syncTree(tree, {
        cacheDir,
        filter,
        depthSince: tree.tags ? null : treeSince,
        log: (message) => {
          warnings.push(message.replace(/^WARN /, ""));
          log(message);
        },
      });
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

    const refs = await treeRefs(dir, tree);
    const window = tree.tags ? since : treeSince;

    /* A subsystem tree often stages the same work twice, so the same patch can
       appear on more than one of its branches. They are read as one set. */
    const seen = new Set();
    const commits = [];
    for (const ref of refs) {
      for (const commit of await commitsByAuthor(dir, ref, authors, { since: window })) {
        if (seen.has(commit.sha)) continue;
        seen.add(commit.sha);
        commits.push(commit);
      }
    }
    log(`tree ${tree.name}: ${commits.length} commit(s) on ${refs.join(", ")}`);

    const newest = tree.tags ? await latestTag(dir) : null;

    for (const commit of commits) {
      await place(upsert(commit, tree.name), commit, tree, dir, newest);
    }

    scanned.push({ tree, dir, refs, newest });

    treeReports.push({
      name: tree.name,
      url: tree.url,
      ok: true,
      refs,
      head: await revParse(dir, refs[0]),
      describe: await describeHead(dir, refs[0]),
      commits: commits.length,
    });
  }

  /* A lore search that failed leaves patches without the link their body is
     named after, which would make every one of those bodies look stale. */
  let loreIncomplete = false;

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
        loreIncomplete = true;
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

  /*
   * A tree that could not be read is a hard failure, not a warning.
   *
   * Status is derived from absence: a patch found in no tree is reported as
   * `posted`. So an unreadable tree does not leave a gap, it silently demotes
   * every patch that tree was holding, and the page then states as fact that
   * work a maintainer already applied is still waiting for review. Stale but
   * correct beats fresh and wrong, and the previous run's file is right there,
   * so the run stops and leaves it alone.
   */
  const unreadable = treeReports.filter((tree) => tree.ok === false).map((tree) => tree.name);
  if (unreadable.length && !allowPartial) {
    throw new Error(
      `Could not read ${unreadable.join(", ")}, so every patch in ${
        unreadable.length === 1 ? "that tree" : "those trees"
      } would be reported as merely posted. Refusing to publish a downgraded result. ` +
        `Set allow-partial to accept it anyway. Warnings: ${warnings.join(" | ")}`
    );
  }

  const all = [...patches.values()].sort((a, b) => {
    const rank = STATUS_RANK[b.status] - STATUS_RANK[a.status];
    if (rank) return rank;
    return String(b.authorDate ?? "").localeCompare(String(a.authorDate ?? ""));
  });

  /*
   * Series identity, from the lore message-id where b4 wrote one.
   *
   * A reroll changes a patch's date, version and hash but not its slug, so v1
   * and v4 of the same work group together. Without a usable message-id the
   * subsystem prefix stands in, which groups the same work slightly more
   * coarsely rather than scattering it.
   */
  for (const patch of all) {
    const series = seriesOf(patch.lore);
    patch.series = series
      ? { id: series.slug, version: series.version, index: series.index }
      : { id: patch.subsystem ?? patch.subject, version: null, index: null };
  }

  /*
   * What found is not the same as what is worth reporting.
   *
   * Exclusion runs first, and supersession is then judged only among what
   * survives it. That order is deliberate: a version nobody is going to see
   * must not be what makes an earlier one look replaced.
   */
  const excluded = new Set(all.filter((patch) => isExcluded(patch, exclude)));
  if (excluded.size) log(`excluded: ${excluded.size} patch(es) matched a pattern`);

  const standing = all.filter((patch) => !excluded.has(patch));
  const superseded = new Set(supersededPatches(standing));
  if (superseded.size) log(`superseded: ${superseded.size} posting(s) replaced by a later version`);

  /* Nothing dropped here is fetched either: an abandoned series should not
     leave thirteen patch bodies on the site that nothing links to. */
  const kept = standing.filter((patch) => !superseded.has(patch));

  let removed = 0;
  if (patchDir) {
    const { failures, removed: gone } = await fetchPatches(kept, {
      dir: patchDir,
      fetchImpl,
      /* Pruning answers "is this body still linked", and a failed lore search
         makes that question unanswerable rather than answering it no. */
      prune: prune && !loreIncomplete,
      log,
    });
    for (const failure of failures) warnings.push(`patch fetch ${failure}`);
    removed = gone.length;
  }

  /*
   * A patch you carried belongs, in every tree, to whoever wrote it.
   *
   * lore is searched by sender, so carrying somebody else's patch in your
   * series puts it in your results and it is reported as posted. `git am`
   * preserves the author, though, so once a maintainer applies it the commit
   * is theirs and a scan by your address can never match it again. The patch
   * is then visible exactly while it is unapplied and vanishes the moment it
   * lands, which leaves it saying "awaiting review" for ever.
   *
   * So the carried author is looked for too, in the clones already on disk,
   * and only for a posting we know we carried: a commit under their address
   * that matches none of those postings is their own other work, which is not
   * ours to report. That keeps this from quietly adopting a contributor's
   * entire history, which naming them in `authors` would do.
   *
   * This runs here because `carried` is read out of the patch body, which is
   * only fetched once the trees have been scanned. A carried patch that was
   * also dropped as superseded is therefore never looked for, which is the one
   * gap left: it is a patch you carried, rerolled, and whose older posting was
   * applied anyway.
   */
  const carriedRows = new Map();
  for (const patch of kept) {
    const email = patch.carried?.email;
    if (!email || patch.trees.length) continue;
    carriedRows.set(looseKey({ authorEmail: email, subject: patch.subject }), patch);
  }

  if (carriedRows.size) {
    const emails = [...new Set(kept.map((patch) => patch.carried?.email).filter(Boolean))];
    log(`carried: looking for ${carriedRows.size} patch(es) under ${emails.join(", ")}`);

    let found = 0;
    for (const { tree, dir, refs, newest } of scanned) {
      const window = tree.tags ? since : treeSince;
      const seen = new Set();

      for (const ref of refs) {
        for (const commit of await commitsByAuthor(dir, ref, emails, { since: window })) {
          if (seen.has(commit.sha)) continue;
          seen.add(commit.sha);

          const patch = carriedRows.get(looseKey(commit));
          if (!patch) continue;

          if (!patch.trees.some((t) => t.name === tree.name)) {
            patch.trees.push({ name: tree.name, sha: commit.sha, commitDate: commit.commitDate });
            found++;
          }
          await place(patch, commit, tree, dir, newest);
        }
      }
    }

    log(`carried: ${found} tree placement(s) for patches written by somebody else`);
  }

  /*
   * Which of it touches code you maintain.
   *
   * Last, because it reads the patch bodies, which only exist once they have
   * been fetched. It says nothing about who wrote a patch: one you carried for
   * somebody else into a driver of yours is theirs and yours at once, and the
   * only claim being made here is about the files.
   */
  let maintained = 0;
  if (patchDir) {
    const mainline = scanned.find(({ tree }) => tree.tags) ?? scanned[0];
    const base = mainline ? await readFileAt(mainline.dir, mainline.refs[0], "MAINTAINERS") : null;
    if (mainline && base === null) {
      log(`maintainer: could not read MAINTAINERS from ${mainline.tree.name}, going by what the patches declare`);
    }

    ({ marked: maintained } = await markMaintained(kept, {
      dir: patchDir,
      emails: authors,
      base: base ?? "",
      log,
    }));
  }

  const summary = { total: kept.length, released: 0, mainline: 0, queued: 0, posted: 0 };
  for (const patch of kept) summary[patch.status]++;

  return {
    generatedAt: new Date().toISOString(),
    authors,
    since,
    treeSince,
    carriedForward: carried.length,
    excluded: excluded.size,
    superseded: superseded.size,
    pruned: removed,
    maintained,
    trees: treeReports,
    summary,
    warnings,
    patches: kept,
  };
}

export { normalizeSubject };
