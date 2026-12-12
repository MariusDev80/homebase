import fr from '../../core/i18n/fr.json';
import type { StatusLevel } from './status-classify';
import { ageText, formatCount, isStale, latencyText, levelChanges } from './status-format';

const T0 = '2026-01-01T12:00:00.000Z';
const at = (offsetMs: number): string => new Date(Date.parse(T0) + offsetMs).toISOString();

describe('latencyText', () => {
  it('shows "< 1 ms" for 0', () => {
    expect(latencyText(0)).toEqual({ key: 'widgets.serviceStatus.latency.subMs' });
  });

  it.each([3, 999])('shows %i ms', (value) => {
    expect(latencyText(value)).toEqual({
      key: 'widgets.serviceStatus.latency.ms',
      params: { value },
    });
  });

  it('shows seconds with one decimal from 1 000 ms', () => {
    const one = new Intl.NumberFormat('fr-FR', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
    expect(latencyText(1000)).toEqual({
      key: 'widgets.serviceStatus.latency.s',
      params: { value: one.format(1) },
    });
    expect(latencyText(1234).params?.['value']).toBe(one.format(1.2));
    expect(latencyText(1234).params?.['value']).toContain('1,2');
  });

  it('uses the other locale when asked', () => {
    expect(latencyText(1234, 'en-US').params?.['value']).toBe('1.2');
  });

  it('produces keys that exist in fr.json', () => {
    for (const key of ['subMs', 'ms', 's']) {
      expect(typeof (fr.widgets.serviceStatus.latency as Record<string, string>)[key]).toBe(
        'string',
      );
    }
  });
});

describe('formatCount', () => {
  it('uses the thousands separator of the locale, built by the test', () => {
    expect(formatCount(31245)).toBe(new Intl.NumberFormat('fr-FR').format(31245));
    expect(formatCount(200000)).toBe(new Intl.NumberFormat('fr-FR').format(200000));
    expect(formatCount(12.6)).toBe(new Intl.NumberFormat('fr-FR').format(13));
  });
});

describe('ageText', () => {
  it.each([
    [-5_000, 'justNow', {}],
    [59_000, 'justNow', {}],
    [60_000, 'minutes', { minutes: 1 }],
    [59 * 60_000, 'minutes', { minutes: 59 }],
    [60 * 60_000, 'hours', { hours: 1 }],
    [23 * 3_600_000, 'hours', { hours: 23 }],
    [24 * 3_600_000, 'date', {}],
  ])('%i ms', (age, key, extra) => {
    expect(ageText(T0, at(age))).toEqual({ key: `widgets.serviceStatus.age.${key}`, ...extra });
  });
});

describe('isStale', () => {
  const interval = 120_000;
  it('is false before twice the interval', () => {
    expect(isStale(T0, at(2 * interval - 1), interval)).toBe(false);
  });
  it('is true at exactly twice the interval', () => {
    expect(isStale(T0, at(2 * interval), interval)).toBe(true);
  });
  it('tolerates a lagging tick of up to 60 s', () => {
    expect(isStale(T0, at(-1), interval)).toBe(false);
    expect(isStale(T0, at(-60_000), interval)).toBe(false);
  });
  it('is true when the clock went back by more than a minute', () => {
    expect(isStale(T0, at(-60_001), interval)).toBe(true);
    expect(isStale(T0, at(-3_600_000), interval)).toBe(true);
  });
});

describe('levelChanges', () => {
  const map = (entries: [string, StatusLevel][]) => new Map(entries);

  it('ignores the first classification', () => {
    expect(levelChanges(map([]), map([['a', 'online']]))).toEqual([]);
  });
  it('keeps online to offline', () => {
    expect(levelChanges(map([['a', 'online']]), map([['a', 'offline']]))).toEqual(['a']);
  });
  it('ignores a move from or to an unknown level', () => {
    expect(levelChanges(map([['a', 'unknown']]), map([['a', 'online']]))).toEqual([]);
    expect(levelChanges(map([['a', 'online']]), map([['a', 'unknown']]))).toEqual([]);
  });
  it('ignores an unchanged level (latency alone)', () => {
    expect(levelChanges(map([['a', 'online']]), map([['a', 'online']]))).toEqual([]);
  });
  it('follows the order of next', () => {
    const previous = map([
      ['a', 'online'],
      ['b', 'online'],
    ]);
    const next = map([
      ['b', 'degraded'],
      ['a', 'offline'],
    ]);
    expect(levelChanges(previous, next)).toEqual(['b', 'a']);
  });
});
