import {
  FEED_FILTER_ENTRY_MAX,
  FEED_FILTER_MAX_ENTRIES,
  REMOVED_TEXT_CHARS,
} from '../../core/feeds';
import type { FeedFilter } from '../../core/feeds';

export type FilterLinesError = 'too_many' | 'too_long' | 'invalid_char';

/**
 * One entry per line: trimmed, blank lines ignored, case-insensitive duplicates removed (first
 * wins). Mirrors the Rust validation, which stays the authority.
 */
export function parseFilterLines(
  text: string,
):
  | { readonly ok: true; readonly entries: readonly string[] }
  | { readonly ok: false; readonly error: FilterLinesError } {
  const seen = new Set<string>();
  const entries: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const folded = line.toLowerCase();
    if (line === '' || seen.has(folded)) {
      continue;
    }
    seen.add(folded);
    entries.push(line);
  }
  if (entries.length > FEED_FILTER_MAX_ENTRIES) {
    return { ok: false, error: 'too_many' };
  }
  if (entries.some((entry) => [...entry].length > FEED_FILTER_ENTRY_MAX)) {
    return { ok: false, error: 'too_long' };
  }
  if (entries.some((entry) => REMOVED_TEXT_CHARS.test(entry))) {
    return { ok: false, error: 'invalid_char' };
  }
  return { ok: true, entries };
}

/** Both lists empty means no filter (`null`). */
export function buildFilter(
  authors: readonly string[],
  titleContains: readonly string[],
): FeedFilter | null {
  if (authors.length === 0 && titleContains.length === 0) {
    return null;
  }
  return { authors, titleContains };
}

export function filterToLines(entries: readonly string[]): string {
  return entries.join('\n');
}
