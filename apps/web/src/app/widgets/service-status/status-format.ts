import type { InstantIso } from '../../data';
import { durationBetween } from '../../core/time/zoned';
import type { StatusLevel, StatusText } from './status-classify';

const DEFAULT_LOCALE = 'fr-FR';
const TRACKED_LEVELS: readonly StatusLevel[] = ['online', 'degraded', 'offline'];

/** 0 ms: "< 1 ms"; under a second: milliseconds; from a second: seconds with one decimal. */
export function latencyText(ms: number, locale: string = DEFAULT_LOCALE): StatusText {
  const rounded = Math.round(ms);
  if (rounded <= 0) return { key: 'widgets.serviceStatus.latency.subMs' };
  if (rounded < 1000)
    return { key: 'widgets.serviceStatus.latency.ms', params: { value: rounded } };
  const value = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(ms / 1000);
  return { key: 'widgets.serviceStatus.latency.s', params: { value } };
}

/** Integer with the thousands separator of the locale. */
export function formatCount(n: number, locale: string = DEFAULT_LOCALE): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(n);
}

/** A negative gap up to this size is a tick lagging behind a fresh result, not a clock set back. */
const CLOCK_TOLERANCE_MS = 60_000;

/** Stale from twice the interval, or when the clock went back by more than a minute. */
export function isStale(checkedAt: InstantIso, now: InstantIso, intervalMs: number): boolean {
  const ms = durationBetween(checkedAt, now);
  return ms < -CLOCK_TOLERANCE_MS || ms >= 2 * intervalMs;
}

/**
 * Ids whose level moved between online, degraded and offline, both levels being known (the first
 * classification, a checking state or an unknown level is ignored). In the order of `next`.
 */
export function levelChanges(
  previous: ReadonlyMap<string, StatusLevel>,
  next: ReadonlyMap<string, StatusLevel>,
): readonly string[] {
  const changed: string[] = [];
  for (const [id, level] of next) {
    const before = previous.get(id);
    if (
      before !== undefined &&
      before !== level &&
      TRACKED_LEVELS.includes(before) &&
      TRACKED_LEVELS.includes(level)
    ) {
      changed.push(id);
    }
  }
  return changed;
}
