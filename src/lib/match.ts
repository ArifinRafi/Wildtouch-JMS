// Shared fuzzy-ish text matching for search boxes.
//
// Product names are stored in inconsistent word order ("Elephant Grey" vs
// "Grey Elephant" vs "Orange Feet Penguin"), so a plain `includes(query)`
// misses most of what users type. Here a query matches when EVERY typed word
// appears somewhere in the target — any order, punctuation-insensitive —
// and results are ranked so the closest names come first.

/** Lowercase and collapse punctuation to spaces: "Key-Ring (AB)" → "key ring ab". */
export function normalizeText(s: string): string {
  return String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** True when every word of `query` occurs somewhere in `target` (any order). */
export function tokenMatch(target: string, query: string): boolean {
  const t = normalizeText(target);
  if (!t) return false;
  const tokens = normalizeText(query).split(" ").filter(Boolean);
  if (tokens.length === 0) return true;
  return tokens.every((tok) => t.includes(tok));
}

/** Match score — higher is better; -1 means no match. */
function score(target: string, query: string): number {
  const t = normalizeText(target);
  const q = normalizeText(query);
  if (!t || !q) return -1;
  if (t === q) return 100;
  if (t.startsWith(q)) return 90;
  if (t.includes(q)) return 80; // whole query as one substring
  const tokens = q.split(" ").filter(Boolean);
  if (!tokens.every((tok) => t.includes(tok))) return -1;
  // All words present in any order; prefer when they sit at word starts.
  const words = t.split(" ");
  const atWordStart = tokens.every((tok) => words.some((w) => w.startsWith(tok)));
  return atWordStart ? 70 : 60;
}

/**
 * Filter + rank `items` against `query` using the text from `keyOf`
 * (several fields can be joined into one string). Ties break alphabetically.
 */
export function rankMatches<T>(
  items: T[],
  query: string,
  keyOf: (item: T) => string,
  limit = 12,
): T[] {
  const q = query.trim();
  if (!q) return items.slice(0, limit);
  return items
    .map((item) => ({ item, s: score(keyOf(item), q) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s || keyOf(a.item).localeCompare(keyOf(b.item)))
    .slice(0, limit)
    .map((x) => x.item);
}
