import type { InstantIso } from '../../data';

/** Per-source filter (spec http-client §9.6, §11.2). Both lists empty means "no filter". */
export interface FeedFilter {
  readonly authors: readonly string[];
  readonly titleContains: readonly string[];
}

/** One article. Every text is already cleaned plain text: render it by interpolation only. */
export interface FeedItem {
  /** 32 lowercase hexadecimal characters (SHA-256 of the raw identifier, truncated). */
  readonly id: string;
  readonly title: string | null;
  /** http(s) only; opened through `UrlOpener`, which revalidates it. */
  readonly url: string | null;
  readonly publishedAt: InstantIso | null;
  readonly firstSeenAt: InstantIso;
  readonly excerpt: string | null;
  readonly author: string | null;
}

/** What the fetch and history commands return (§11.3). */
export interface FeedSnapshot {
  readonly targetId: string;
  /** Last network success of the source; `null` when none since the start (history only). */
  readonly fetchedAt: InstantIso | null;
  readonly fromCache: boolean;
  readonly notModified: boolean;
  readonly finalHost: string | null;
  readonly title: string | null;
  readonly siteUrl: string | null;
  readonly filter: FeedFilter | null;
  /** 0 to 50 articles. */
  readonly items: readonly FeedItem[];
}
