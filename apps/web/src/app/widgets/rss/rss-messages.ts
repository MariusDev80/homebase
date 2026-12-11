import type { InstantIso } from '../../data';
import { feedErrorKey, feedErrorParams } from '../../core/feeds';
import type { FeedError } from '../../core/feeds';
import { addDuration } from '../../core/time';

export type SourceIssue =
  | { readonly kind: 'missing' }
  | {
      readonly kind: 'error';
      readonly key: string;
      readonly params: Readonly<Record<string, number>>;
      readonly retryAt: InstantIso | null;
      readonly checkSource: boolean;
      readonly stopRetrying: boolean;
    };

const OFFLINE_KINDS: ReadonlySet<string> = new Set(['network', 'dns', 'timeout']);
const RETRY_KINDS: ReadonlySet<string> = new Set(['throttled', 'blocked', 'upstream_status']);
const CHECK_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'too_large',
  'not_a_feed',
  'invalid_response',
  'too_many_redirects',
  'insecure_redirect',
  'forbidden_address',
]);

/** Message of a failed fetch of one source (spec rss-widget §5.3). The raw error text is never shown. */
export function sourceIssue(error: FeedError, hasItems: boolean, now: InstantIso): SourceIssue {
  const kind = error.kind;
  if (kind === 'not_found' || kind === 'wrong_kind') {
    return { kind: 'missing' };
  }
  const key = hasItems && OFFLINE_KINDS.has(kind) ? 'widgets.rss.offline' : feedErrorKey(error);
  const retryAt =
    RETRY_KINDS.has(kind) && error.retryAfterMs !== null
      ? addDuration(now, error.retryAfterMs)
      : null;
  return {
    kind: 'error',
    key,
    params: feedErrorParams(error),
    retryAt,
    checkSource: CHECK_SOURCE_KINDS.has(kind),
    stopRetrying: kind === 'unavailable',
  };
}
