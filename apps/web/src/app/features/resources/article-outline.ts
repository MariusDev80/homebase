// Table of contents of an article (spec resources-settings, section 6). Pure.

/** From this many sections, the article gets a table of contents. */
const MIN_SECTIONS = 3;

export interface OutlineEntry<T> {
  readonly heading: T;
  /** One level below the sections. */
  readonly nested: boolean;
}

/**
 * A section is a heading of the highest level that has at least two headings: a lone title above
 * them does not count. Returns the sections and the level just below, or nothing.
 */
export function articleOutline<T extends { readonly level: number }>(
  headings: readonly T[],
): readonly OutlineEntry<T>[] {
  const counts = new Map<number, number>();
  for (const { level } of headings) counts.set(level, (counts.get(level) ?? 0) + 1);
  const repeated = [...counts].filter(([, count]) => count >= 2).map(([level]) => level);
  const section = Math.min(...repeated);
  if ((counts.get(section) ?? 0) < MIN_SECTIONS) return [];
  return headings
    .filter(({ level }) => level === section || level === section + 1)
    .map((heading) => ({ heading, nested: heading.level !== section }));
}
