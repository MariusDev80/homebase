import type { InstantIso } from '../../data';
import type { FeedItem } from '../../core/feeds';
import { parseInstant } from '../../core/time';

export interface RssSourceItems {
  readonly targetId: string;
  /** NetTarget.label, else snapshot.title, else the text of `widgets.rss.unnamedSource` (resolved by the caller). */
  readonly label: string;
  /** Index in `config.targetIds`. */
  readonly order: number;
  readonly items: readonly FeedItem[];
}

export interface RssRow {
  /** `${targetId}:${item.id}` (track). */
  readonly key: string;
  readonly targetId: string;
  readonly sourceLabel: string;
  readonly item: FeedItem;
  /** `publishedAt ?? firstSeenAt`. */
  readonly dateIso: InstantIso;
  /** False: the date is `firstSeenAt` ("seen … ago"). */
  readonly dateIsPublished: boolean;
}

export const RSS_MAX_ROWS = 50;

interface Candidate {
  readonly row: RssRow;
  readonly order: number;
  readonly dateMs: number;
  readonly seenMs: number;
}

/** Newest first, duplicates (same id or same non-null url) removed, cut to `max`. */
export function mergeItems(
  sources: readonly RssSourceItems[],
  max: number = RSS_MAX_ROWS,
): readonly RssRow[] {
  const candidates: Candidate[] = [];
  for (const source of sources) {
    for (const item of source.items) {
      const dateIso = item.publishedAt ?? item.firstSeenAt;
      candidates.push({
        row: {
          key: `${source.targetId}:${item.id}`,
          targetId: source.targetId,
          sourceLabel: source.label,
          item,
          dateIso,
          dateIsPublished: item.publishedAt !== null,
        },
        order: source.order,
        dateMs: parseInstant(dateIso).epochMilliseconds,
        seenMs: parseInstant(item.firstSeenAt).epochMilliseconds,
      });
    }
  }
  candidates.sort(
    (a, b) =>
      b.dateMs - a.dateMs ||
      b.seenMs - a.seenMs ||
      a.order - b.order ||
      compareText(a.row.item.id, b.row.item.id),
  );

  const ids = new Set<string>();
  const urls = new Set<string>();
  const rows: RssRow[] = [];
  for (const { row } of candidates) {
    if (rows.length >= max) {
      break;
    }
    const { id, url } = row.item;
    if (ids.has(id) || (url !== null && urls.has(url))) {
      continue;
    }
    ids.add(id);
    if (url !== null) {
      urls.add(url);
    }
    rows.push(row);
  }
  return rows;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Host shown in the tooltip (`new URL(url).host`); `null` when the URL does not parse. */
export function linkHost(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}
