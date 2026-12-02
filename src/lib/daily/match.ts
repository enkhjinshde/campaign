import type { Person } from "./types";

// "Г.Занданшатар" is also written "Г. Занданшатар": a dot may be followed by a space.
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\.\s*/g, "\\.\\s?");

/** Names shorter than this match too many unrelated words, so they are not searched. */
const MIN_TERM = 4;

/**
 * Names to look for. Common given names (Энхбаяр, Ганбат) should be listed only with
 * their initial (Ж.Энхбаяр); give the bare name as an alias only when it is distinctive.
 */
export function searchTerms(p: Person): string[] {
  const all = [p.name_mn, p.name_en, ...p.aliases]
    .map((t) => t.trim().replace(/\.\s+/g, "."))
    .filter((t) => t.length >= MIN_TERM);
  return [...new Set(all.map((t) => t.toLowerCase()))];
}

/**
 * Builds a matcher that returns the ids of people named in a text.
 *
 * A name must start at a word boundary but may carry an ending, because
 * Mongolian adds case suffixes to names ("Хүрэлсүх" -> "Хүрэлсүхийн", "Хүрэлсүхэд").
 * This is a cheap first filter; the labeller decides whether the text is really
 * about that person.
 */
export function nameMatcher(people: Person[]) {
  const patterns = people.map((p) => ({
    id: p.id,
    re: searchTerms(p).length
      ? new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${searchTerms(p).map(escape).join("|")})`, "iu")
      : null,
  }));
  return (text: string): string[] =>
    patterns.filter((p) => p.re && p.re.test(text)).map((p) => p.id);
}
