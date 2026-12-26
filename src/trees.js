/**
 * Named trees, so a caller can write `net-next` instead of a kernel.org URL.
 *
 * `tags: true` marks a tree whose release tags decide what "released" means.
 * Only mainline carries that: a vX.Y tag anywhere else is a snapshot, not a
 * kernel release, and treating one as a release would date patches wrongly.
 */
export const KNOWN_TREES = {
  /**
   * Linus's own mirror, not git.kernel.org.
   *
   * git.kernel.org does not advertise the `filter` fetch capability, so a
   * partial clone against it is silently ignored and you get all five
   * gigabytes of mainline. Mainline is the one tree that cannot be shallow
   * either, because `git tag --contains` needs real history, so a host that
   * honours `--filter` is the only way it fits. github.com does; this is the
   * same tree.
   */
  mainline: { url: "https://github.com/torvalds/linux.git", refs: ["master"], tags: true },

  "linux-next": {
    url: "https://git.kernel.org/pub/scm/linux/kernel/git/next/linux-next.git",
    refs: ["master"],
  },

  /*
   * Every entry below names the branches the maintainer actually applies to.
   *
   * This is not a detail. A maintainer tree's HEAD is often a stale `main`,
   * while the work sits on `usb-next`, `togreg` or `for-next` — so scanning the
   * default branch finds nothing and reports applied patches as still waiting
   * on review. Where a subsystem stages work twice, the staging branch is
   * listed first, because that is where a patch appears soonest.
   *
   * The fixes branch is listed too, and is not optional. Which branch takes a
   * patch is the maintainer's call, not the sender's: a patch sent as
   * `[PATCH net-next]` can be applied to `net`, and one sent to `usb-next` can
   * go to `usb-linus`. Scanning only the development branch reports those as
   * still awaiting review for the months until the merge window carries them
   * into mainline, which is the one kind of wrong answer this tool exists to
   * avoid.
   */
  net: { url: "https://git.kernel.org/pub/scm/linux/kernel/git/netdev/net.git", refs: ["main"] },
  "net-next": {
    url: "https://git.kernel.org/pub/scm/linux/kernel/git/netdev/net-next.git",
    refs: ["main"],
  },
  "iwl-next": {
    url: "https://git.kernel.org/pub/scm/linux/kernel/git/tnguy/next-queue.git",
    refs: ["main"],
  },
  iio: {
    url: "https://git.kernel.org/pub/scm/linux/kernel/git/jic23/iio.git",
    refs: ["testing", "togreg", "fixes-togreg"],
  },
  asoc: {
    url: "https://git.kernel.org/pub/scm/linux/kernel/git/broonie/sound.git",
    refs: ["for-next", "for-linus"],
  },
  sound: {
    url: "https://git.kernel.org/pub/scm/linux/kernel/git/broonie/sound.git",
    refs: ["for-next", "for-linus"],
  },
  spi: {
    url: "https://git.kernel.org/pub/scm/linux/kernel/git/broonie/spi.git",
    refs: ["for-next", "for-linus"],
  },
  regulator: {
    url: "https://git.kernel.org/pub/scm/linux/kernel/git/broonie/regulator.git",
    refs: ["for-next", "for-linus"],
  },
  usb: {
    url: "https://git.kernel.org/pub/scm/linux/kernel/git/gregkh/usb.git",
    refs: ["usb-testing", "usb-next", "usb-linus"],
  },
  "char-misc": {
    url: "https://git.kernel.org/pub/scm/linux/kernel/git/gregkh/char-misc.git",
    refs: ["char-misc-testing", "char-misc-next", "char-misc-linus"],
  },
  staging: {
    url: "https://git.kernel.org/pub/scm/linux/kernel/git/gregkh/staging.git",
    refs: ["staging-testing", "staging-next", "staging-linus"],
  },
  tty: {
    url: "https://git.kernel.org/pub/scm/linux/kernel/git/gregkh/tty.git",
    refs: ["tty-testing", "tty-next", "tty-linus"],
  },
  "drm-misc": {
    url: "https://gitlab.freedesktop.org/drm/misc/kernel.git",
    refs: ["drm-misc-next", "drm-misc-fixes"],
  },
  drm: { url: "https://gitlab.freedesktop.org/drm/kernel.git", refs: ["drm-next"] },
  pci: { url: "https://git.kernel.org/pub/scm/linux/kernel/git/pci/pci.git", refs: ["next"] },
  mmc: { url: "https://git.kernel.org/pub/scm/linux/kernel/git/ulfh/mmc.git", refs: ["next"] },
  soc: { url: "https://git.kernel.org/pub/scm/linux/kernel/git/soc/soc.git", refs: ["for-next"] },
  arm64: {
    url: "https://git.kernel.org/pub/scm/linux/kernel/git/arm64/linux.git",
    refs: ["for-next/core"],
  },
  media: {
    url: "https://git.kernel.org/pub/scm/linux/kernel/git/media/media-committers.git",
    refs: ["master"],
  },
};

/**
 * Resolve one `trees:` entry.
 *
 * Three forms are accepted, in this order: a known name (`net-next`), a
 * rename of a known name or an explicit URL (`mine=https://…`, which may carry
 * `#ref`), and a bare URL, whose last path element becomes the name.
 */
export function resolveTree(entry) {
  const raw = String(entry).trim();
  if (!raw) return null;

  let name = null;
  let target = raw;
  const eq = raw.indexOf("=");
  // A scheme's "://" also contains "=" in no case, so an "=" before any "://"
  // is always the name separator rather than part of a query string.
  if (eq > 0 && (!raw.includes("://") || eq < raw.indexOf("://"))) {
    name = raw.slice(0, eq).trim();
    target = raw.slice(eq + 1).trim();
  }

  let ref = null;
  const hash = target.lastIndexOf("#");
  if (hash > 0 && !target.slice(hash).includes("/")) {
    ref = target.slice(hash + 1).trim();
    target = target.slice(0, hash);
  }

  const known = KNOWN_TREES[target];
  if (known) {
    const resolved = name ?? target;
    return {
      name: resolved,
      url: known.url,
      refs: ref ? [ref] : (known.refs ?? []),
      // The name decides, not the URL: someone pointing "mainline" at a mirror
      // still means the tree whose tags are kernel releases.
      tags: resolved === "mainline" ? true : !!known.tags,
    };
  }

  if (!/^(https?|git|ssh):\/\//.test(target) && !target.startsWith("/")) {
    throw new Error(
      `Unknown tree "${target}". Use a known name (${Object.keys(KNOWN_TREES).join(", ")}), ` +
        `or give a URL as "name=https://…".`
    );
  }

  const slug = target.replace(/\.git$/, "").replace(/\/+$/, "").split("/").pop() || "tree";
  const resolved = name ?? slug;
  // Only the tree called "mainline" carries kernel release tags. Everywhere
  // else a vX.Y tag is a snapshot, and reading it as a release would announce
  // a patch as shipped months before it was.
  return { name: resolved, url: target, refs: ref ? [ref] : [], tags: resolved === "mainline" };
}

export function resolveTrees(entries) {
  const seen = new Map();
  for (const entry of entries) {
    const tree = resolveTree(entry);
    if (!tree) continue;
    // Later entries win, so a caller can override a default by reusing its name.
    seen.set(tree.name, tree);
  }
  return [...seen.values()];
}
