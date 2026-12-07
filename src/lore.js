/**
 * lore.kernel.org — the public archive of the kernel mailing lists.
 *
 * This is what turns "nothing found in any tree" into "posted, waiting on a
 * maintainer" rather than silence. A patch that has been sent but not applied
 * is the state a contributor most wants shown, and no git tree can show it.
 *
 * The search returns Atom, which is parsed here without an XML dependency: the
 * fields wanted are few and flat. If lore changes its feed shape this degrades
 * to returning nothing, which costs the `posted` rows and no more.
 */

const ENDPOINT = "https://lore.kernel.org/all/";
const USER_AGENT = "kernel-patch-tracker (+https://github.com/topics/kernel-patch-tracker)";

const decode = (text) =>
  String(text)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();

const field = (entry, tag) => {
  const match = entry.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return match ? decode(match[1]) : null;
};

function parseAtom(xml) {
  const entries = [...String(xml).matchAll(/<entry[\s>][\s\S]*?<\/entry>/gi)].map((m) => m[0]);
  return entries.map((entry) => {
    const href = entry.match(/<link[^>]*href="([^"]+)"/i);
    const email = field(entry, "email");
    return {
      subject: field(entry, "title"),
      url: href ? decode(href[1]) : null,
      date: field(entry, "updated") ?? field(entry, "published"),
      authorName: field(entry, "name"),
      authorEmail: email,
    };
  });
}

/**
 * Does this subject belong to a patch the author sent?
 *
 * The from-search also returns their replies on other people's series, which
 * are reviews rather than contributions, and the cover letter of their own
 * series, which is not a patch. Both are dropped here: a reply is prefixed
 * "Re:", and a cover letter is numbered 0 of N.
 */
export function isOwnPatch(subject) {
  const text = String(subject ?? "").trim();
  if (!text || /^re:/i.test(text)) return false;
  const bracket = text.match(/^\[([^\]]*)\]/);
  if (!bracket) return false;
  if (!/\bPATCH\b/i.test(bracket[1])) return false;

  /*
   * "0/7" is the cover letter, and "1/7" onwards are the patches. The index is
   * parsed rather than pattern-matched because b4 pads it to the width of the
   * total: a twelve-patch series numbers its cover letter "00/12", which a
   * naive /\b0\/\d+/ misses, and the cover letter then lands on the page as a
   * patch that has no diff.
   */
  const numbered = bracket[1].match(/(\d+)\s*\/\s*(\d+)/);
  if (numbered && Number(numbered[1]) === 0) return false;

  return true;
}

/**
 * Every patch `author` has posted, newest first.
 *
 * lore answers a search with no hits with a 404, which is an empty result and
 * not a failure: a contributor with nothing on the lists must still get a
 * clean run rather than a red one.
 */
export async function searchLore(author, { limit = 200, fetchImpl = fetch, since = null } = {}) {
  const terms = [`f:${author}`];
  if (since) terms.push(`d:${since}..`);

  const url = new URL(ENDPOINT);
  url.searchParams.set("q", terms.join(" AND "));
  url.searchParams.set("x", "A");

  const results = [];
  let offset = 0;

  // lore pages its Atom output; walk until a short page or the cap is reached.
  while (results.length < limit) {
    url.searchParams.set("o", String(offset));
    const response = await fetchImpl(url, {
      headers: { "user-agent": USER_AGENT, accept: "application/atom+xml" },
    });
    if (response.status === 404) break;
    if (!response.ok) {
      throw new Error(`lore.kernel.org returned ${response.status} ${response.statusText}`);
    }
    const page = parseAtom(await response.text());
    if (page.length === 0) break;
    results.push(...page);
    offset += page.length;
    if (page.length < 200) break;
  }

  return results
    .filter((entry) => entry.subject && entry.url && isOwnPatch(entry.subject))
    .slice(0, limit)
    .map((entry) => ({ ...entry, authorEmail: entry.authorEmail ?? author }));
}

export const __test = { parseAtom, decode };
