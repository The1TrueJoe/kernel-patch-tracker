/**
 * What belongs in the result, out of everything the scan found.
 *
 * A tree scan and a lore search both answer "does this exist", and that is a
 * different question from "is this worth reporting". Two kinds of patch exist
 * and are not news: a posting a later reroll replaced, and work the author
 * gave up on. Neither can be recognised from a patch on its own — the first
 * needs the rest of its series, the second needs to be told — so both are
 * decided here, once every patch has a series, rather than where the patches
 * were found.
 */

/**
 * A pattern as a RegExp, where `*` is the only metacharacter.
 *
 * Globs rather than regular expressions, because these are written in YAML by
 * somebody naming a series they abandoned, and `drm/powervr_sgx` should not
 * have to be spelled `drm\/powervr_sgx`.
 */
export function globToRegExp(pattern) {
  const escaped = String(pattern ?? "").replace(/[.*+?^${}()|[\]\\]/g, (char) =>
    char === "*" ? "[\\s\\S]*" : `\\${char}`
  );
  return new RegExp(`^${escaped}$`, "i");
}

/**
 * Does one of `patterns` name this patch?
 *
 * Matched against the series slug and the full subject, anchored at both ends.
 * Anchoring is the part worth stating: a bare word names one series and not
 * every patch that mentions it, so `sysfb-dirtyfb` drops that series alone and
 * `*sysfb*` is how you ask for everything touching sysfb. Unanchored matching
 * would make a short pattern quietly take out work it was never aimed at,
 * which on a page whose whole job is to be accurate is the worse failure.
 */
export function isExcluded(patch, patterns) {
  if (!patterns?.length) return false;
  const fields = [patch?.series?.id, patch?.subject].filter(Boolean).map(String);
  return patterns.some((pattern) => {
    const matcher = globToRegExp(pattern);
    return fields.some((field) => matcher.test(field));
  });
}

/**
 * The postings a later version of their own series replaced.
 *
 * b4 keeps a series slug across a reroll and bumps the version, so the version
 * belongs to the posting and the slug to the work. A patch sitting at a lower
 * version than the highest its slug reached was therefore sent again, and the
 * resend is the one that is live.
 *
 * Normally this never arises, because a reroll that keeps a patch's subject
 * collides with it on subject and author and merges into one row. It arises
 * when the subject changed — a retitle, or a patch split in two — and then the
 * old title stands on the page as a separate piece of work still waiting for
 * review, which is the one thing it certainly is not.
 *
 * Only a patch that is merely `posted` is dropped. One that reached a tree is
 * history and stays: a maintainer taking v2 of a patch does not unapply the v1
 * they already took, and a row saying so is true.
 */
export function supersededPatches(patches) {
  const highest = new Map();
  for (const patch of patches ?? []) {
    const { id, version } = patch?.series ?? {};
    if (!id || typeof version !== "number") continue;
    highest.set(id, Math.max(highest.get(id) ?? version, version));
  }

  return (patches ?? []).filter((patch) => {
    if (patch?.status !== "posted") return false;
    const { id, version } = patch?.series ?? {};
    if (!id || typeof version !== "number") return false;
    return version < highest.get(id);
  });
}
