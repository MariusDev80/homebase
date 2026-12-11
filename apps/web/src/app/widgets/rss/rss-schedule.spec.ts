import type { InstantIso } from '../../data';
import { addDuration } from '../../core/time';
import { nextDelayMs } from './rss-schedule';

const NOW = '2026-12-11T12:00:00.000Z' as InstantIso;
const MIN = 60_000;
const SEC = 1_000;
const ago = (ms: number) => addDuration(NOW, -ms);

describe('nextDelayMs', () => {
  it('waits the interval plus 5 s after a fresh response', () => {
    expect(nextDelayMs({ kind: 'fresh' }, NOW, 30)).toBe(30 * MIN + 5 * SEC);
    expect(nextDelayMs({ kind: 'fresh' }, NOW, 15)).toBe(15 * MIN + 5 * SEC);
  });

  it('waits the rest of the interval after a cached response', () => {
    expect(nextDelayMs({ kind: 'cached', fetchedAt: ago(10 * MIN) }, NOW, 30)).toBe(
      20 * MIN + 5 * SEC,
    );
  });

  it('never waits less than 60 s when the due time is close', () => {
    expect(nextDelayMs({ kind: 'cached', fetchedAt: ago(29 * MIN + 30 * SEC) }, NOW, 30)).toBe(
      60 * SEC,
    );
  });

  it('holds 5 min when the data is older than the interval (Rust holds the request)', () => {
    expect(nextDelayMs({ kind: 'cached', fetchedAt: ago(31 * MIN) }, NOW, 30)).toBe(5 * MIN);
  });

  it('holds 5 min for a cached response without fetchedAt', () => {
    expect(nextDelayMs({ kind: 'cached', fetchedAt: null }, NOW, 30)).toBe(5 * MIN);
  });

  it('bounds the delay when fetchedAt is in the future (clock set back)', () => {
    const future = addDuration(NOW, 2 * 3_600_000);
    expect(nextDelayMs({ kind: 'cached', fetchedAt: future }, NOW, 30)).toBeLessThanOrEqual(
      30 * MIN + 5 * SEC,
    );
  });

  it.each([
    [120_000, 125 * SEC],
    [10_000, 60 * SEC],
    [10 * 3_600_000, 6 * 3_600_000],
    [null, 5 * MIN],
  ])('failed with retryAfterMs %s waits %s ms', (retryAfterMs, expected) => {
    expect(nextDelayMs({ kind: 'failed', retryAfterMs }, NOW, 30)).toBe(expected);
  });
});
