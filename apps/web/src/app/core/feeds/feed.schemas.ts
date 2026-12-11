import * as v from 'valibot';
import { hasInstantShape } from '../../data';
import { parseWebUrl } from '../system/web-url';
import { FeedError } from './feed-error';
import type { FeedFilter, FeedSnapshot } from './feed.types';

/** Bounds of spec http-client §9.3 (title 300, excerpt 500, author 100, feed title 200) and §9.6. */
export const FEED_TITLE_MAX = 200;
export const FEED_ITEM_TITLE_MAX = 300;
export const FEED_EXCERPT_MAX = 500;
export const FEED_AUTHOR_MAX = 100;
export const FEED_MAX_ITEMS = 50;
export const FEED_FILTER_MAX_ENTRIES = 10;
export const FEED_FILTER_ENTRY_MAX = 100;

const ITEM_ID = /^[0-9a-f]{32}$/;

/**
 * Characters the Rust side removes from every text (`is_removed` in feed/text.rs): control
 * characters, bidirectional formatting, zero-width and invisible formatting characters, tag
 * characters.
 */
export const REMOVED_TEXT_CHARS =
  /[\p{Cc}\u202A-\u202E\u2066-\u2069\u200B-\u200F\u2028\u2029\uFEFF\u061C\u00AD\u2060-\u2064\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/u;

/** 1 to `max` code points (Rust counts characters, not UTF-16 units), no removed character. */
const text = (max: number) =>
  v.pipe(
    v.string(),
    v.check((value) => {
      const length = [...value].length;
      return length >= 1 && length <= max && value.trim() !== '' && !REMOVED_TEXT_CHARS.test(value);
    }),
  );

const instant = () => v.pipe(v.string(), v.check(hasInstantShape));
const webUrl = () =>
  v.pipe(
    v.string(),
    v.check((value) => parseWebUrl(value).ok),
  );

const filterSchema = v.strictObject({
  authors: v.pipe(v.array(text(FEED_FILTER_ENTRY_MAX)), v.maxLength(FEED_FILTER_MAX_ENTRIES)),
  titleContains: v.pipe(v.array(text(FEED_FILTER_ENTRY_MAX)), v.maxLength(FEED_FILTER_MAX_ENTRIES)),
});

const itemSchema = v.strictObject({
  id: v.pipe(v.string(), v.regex(ITEM_ID)),
  title: v.nullable(text(FEED_ITEM_TITLE_MAX)),
  url: v.nullable(webUrl()),
  publishedAt: v.nullable(instant()),
  firstSeenAt: instant(),
  excerpt: v.nullable(text(FEED_EXCERPT_MAX)),
  author: v.nullable(text(FEED_AUTHOR_MAX)),
});

const snapshotSchema = v.strictObject({
  targetId: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
  fetchedAt: v.nullable(instant()),
  fromCache: v.boolean(),
  notModified: v.boolean(),
  finalHost: v.nullable(v.pipe(v.string(), v.minLength(1), v.maxLength(253))),
  title: v.nullable(text(FEED_TITLE_MAX)),
  siteUrl: v.nullable(webUrl()),
  filter: v.nullable(filterSchema),
  items: v.pipe(v.array(itemSchema), v.maxLength(FEED_MAX_ITEMS)),
});

/** Defence in depth: the Rust side has already cleaned and bounded the payload. */
export function parseSnapshotPayload(raw: unknown): FeedSnapshot {
  const result = v.safeParse(snapshotSchema, raw);
  if (!result.success) {
    throw new FeedError('invalid_response');
  }
  return result.output;
}

/** Answer to the filter command: the stored filter, or `null` (no filter). */
export function parseFilterPayload(raw: unknown): FeedFilter | null {
  const result = v.safeParse(v.nullable(filterSchema), raw);
  if (!result.success) {
    throw new FeedError('invalid_response');
  }
  return result.output;
}
