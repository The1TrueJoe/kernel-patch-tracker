/**
 * Patch identity.
 *
 * The same patch has a different SHA in every tree that carries it: a
 * maintainer applies it with `git am`, and trees that rebase rewrite it again.
 * What `git am` does preserve is the author name, the author email, the author
 * date and the subject, so those are what identity is built from here.
 *
 * `git patch-id` would be stronger, but it needs the diff, and fetching blobs
 * for mainline is the difference between a cheap scheduled job and one that no
 * hosted runner will finish.
 */

const VERSION_PREFIX = /^\s*\[[^\]]*\]\s*/;

/**
 * Strip what differs between a posting and the commit it became.
 *
 * A mail subject carries `[PATCH net-next v3 2/7]`; the commit it becomes
 * carries none of that. Everything inside the leading brackets goes, along with
 * case and whitespace, so a posting and its commit land on the same key.
 */
export function normalizeSubject(subject) {
  let text = String(subject ?? "");
  // Repeated, because a resend can carry both [RESEND] and [PATCH v2].
  for (let i = 0; i < 4 && VERSION_PREFIX.test(text); i++) text = text.replace(VERSION_PREFIX, "");
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * The subsystem prefix a kernel subject opens with — "net: dsa: b53" out of
 * "net: dsa: b53: add LED support". Everything before the last ": " is the
 * prefix by convention, and the remainder is the sentence.
 */
export function subsystemOf(subject) {
  const text = String(subject ?? "").trim();
  const cut = text.lastIndexOf(": ");
  if (cut <= 0) return null;
  const prefix = text.slice(0, cut).trim();
  if (!prefix || prefix.length > 48) return null;
  // Each segment of a real prefix is one token — "net", "dsa", "b53",
  // "drm/bridge". A colon inside an ordinary sentence leaves a segment with a
  // space in it ("Revert this"), which is how the two are told apart.
  if (prefix.split(":").some((part) => part.trim().includes(" "))) return null;
  return prefix;
}

/** Exact identity: one patch, one author, one moment it was written. */
export const commitKey = (commit) =>
  [String(commit.authorEmail ?? "").toLowerCase(), normalizeSubject(commit.subject), commit.authorDate].join("\u0000");

/**
 * Looser identity, for attaching a mailing-list posting to a commit.
 *
 * A posting's Date is when it was sent, which is not the author date of the
 * commit it becomes, so the date cannot take part here. Subject and author
 * alone can in principle collide across two unrelated patches; the cost is one
 * merged row rather than a wrong status, which is the better failure.
 */
export const looseKey = (entry) =>
  [String(entry.authorEmail ?? "").toLowerCase(), normalizeSubject(entry.subject)].join("\u0000");

/** Highest wins. A patch is reported at the furthest point it has reached. */
export const STATUS_RANK = { posted: 0, queued: 1, mainline: 2, released: 3 };

/**
 * The key for a patch read back out of a previous run's JSON.
 *
 * Same identity as `commitKey`, reached from the stored shape rather than from
 * a commit, so a carried-forward patch and a freshly scanned one collide the
 * way they should.
 */
export const patchKey = (patch) =>
  commitKey({
    authorEmail: patch?.author?.email,
    subject: patch?.subject,
    authorDate: patch?.authorDate,
  });

/**
 * Is this patch's status final?
 *
 * A patch in a tagged release is done: the tag that contains it cannot stop
 * containing it, and no later release un-ships it. That is what makes it safe
 * to record the answer once and never look for it again — which in turn is what
 * lets the history window shrink instead of growing without bound.
 */
export const isTerminal = (patch) => patch?.status === "released" && Boolean(patch?.release);

/**
 * The series a patch belongs to, read out of its lore message-id.
 *
 * b4 — which most kernel contributors send with — generates message-ids of the
 * form `<date>-<slug>-v<version>-<index>-<hash>@<domain>`, so
 * `20261125-iio-ad5246-v2-6-8feeb630f0b6@telaak.dev` is patch 6 of the
 * `iio-ad5246` series. The slug is the one part that survives a reroll: v1 and
 * v4 of the same work carry different dates, versions and hashes but the same
 * slug, which makes it the right thing to group on.
 *
 * Returns null for a message-id b4 did not write, and the caller falls back to
 * the subsystem prefix.
 */
export function seriesOf(loreUrl) {
  const id = String(loreUrl ?? "")
    .replace(/^https?:\/\/lore\.kernel\.org\/[^/]+\//, "")
    .replace(/\/+$/, "");
  if (!id) return null;

  const match = id.match(/^(\d{8})-(.+?)(?:-v(\d+))?-(\d+)-([0-9a-f]{8,})@/);
  if (!match) return null;

  return {
    slug: match[2],
    version: match[3] ? Number(match[3]) : 1,
    index: Number(match[4]),
    sentOn: `${match[1].slice(0, 4)}-${match[1].slice(4, 6)}-${match[1].slice(6, 8)}`,
  };
}

/** A readable name for a series, from its slug: "iio-ad5246" -> "iio ad5246". */
export const seriesLabel = (slug) => String(slug ?? "").replace(/-/g, " ");
