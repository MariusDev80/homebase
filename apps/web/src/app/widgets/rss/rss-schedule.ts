import type { InstantIso } from '../../data';
import { durationBetween } from '../../core/time';

export type FetchOutcome =
  | { readonly kind: 'fresh' }
  | { readonly kind: 'cached'; readonly fetchedAt: InstantIso | null }
  | { readonly kind: 'failed'; readonly retryAfterMs: number | null };

export const RSS_SLACK_MS = 5_000;
export const RSS_MIN_DELAY_MS = 60_000;
export const RSS_HOLD_MS = 5 * 60_000;
export const RSS_MAX_DELAY_MS = 6 * 3_600_000;

/** Delay before the next `fetch(force: false)` of a source (spec rss-widget §5.2). */
export function nextDelayMs(
  outcome: FetchOutcome,
  now: InstantIso,
  intervalMinutes: number,
): number {
  const intervalMs = intervalMinutes * 60_000;
  switch (outcome.kind) {
    case 'fresh':
      return intervalMs + RSS_SLACK_MS;
    case 'cached': {
      if (outcome.fetchedAt === null) {
        return RSS_HOLD_MS;
      }
      const remaining = intervalMs - durationBetween(outcome.fetchedAt, now);
      if (remaining > 0) {
        return Math.max(RSS_MIN_DELAY_MS, Math.min(remaining, intervalMs) + RSS_SLACK_MS);
      }
      return RSS_HOLD_MS;
    }
    case 'failed':
      if (outcome.retryAfterMs === null) {
        return RSS_HOLD_MS;
      }
      return Math.min(
        RSS_MAX_DELAY_MS,
        Math.max(RSS_MIN_DELAY_MS, outcome.retryAfterMs + RSS_SLACK_MS),
      );
  }
}
