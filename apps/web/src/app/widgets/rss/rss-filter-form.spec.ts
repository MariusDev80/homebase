import { buildFilter, filterToLines, parseFilterLines } from './rss-filter-form';

describe('parseFilterLines', () => {
  it('trims, drops blank lines and case-insensitive duplicates (first wins)', () => {
    expect(parseFilterLines(' Hypixel Team \n\nhypixel team')).toEqual({
      ok: true,
      entries: ['Hypixel Team'],
    });
  });

  it('accepts CRLF and an empty text', () => {
    expect(parseFilterLines('a\r\nb')).toEqual({ ok: true, entries: ['a', 'b'] });
    expect(parseFilterLines('')).toEqual({ ok: true, entries: [] });
  });

  it('accepts 10 lines and refuses 11', () => {
    const lines = (count: number) => Array.from({ length: count }, (_, i) => `l${i}`).join('\n');
    expect(parseFilterLines(lines(10)).ok).toBe(true);
    expect(parseFilterLines(lines(11))).toEqual({ ok: false, error: 'too_many' });
  });

  it('counts code points: 100 pass, 101 refused, an emoji counts 1', () => {
    expect(parseFilterLines('a'.repeat(99) + '😀').ok).toBe(true);
    expect(parseFilterLines('a'.repeat(100) + '😀')).toEqual({ ok: false, error: 'too_long' });
    expect(parseFilterLines('a'.repeat(101))).toEqual({ ok: false, error: 'too_long' });
  });

  it('refuses invisible and control characters', () => {
    expect(parseFilterLines('‮')).toEqual({ ok: false, error: 'invalid_char' });
    expect(parseFilterLines('ab​c')).toEqual({ ok: false, error: 'invalid_char' });
  });
});

describe('buildFilter', () => {
  it('returns null for two empty lists', () => {
    expect(buildFilter([], [])).toBeNull();
  });

  it('keeps both lists otherwise', () => {
    expect(buildFilter(['Hypixel Team'], [])).toEqual({
      authors: ['Hypixel Team'],
      titleContains: [],
    });
    expect(buildFilter([], ['patch'])).toEqual({ authors: [], titleContains: ['patch'] });
  });
});

describe('filterToLines', () => {
  it('joins with newlines', () => {
    expect(filterToLines(['a', 'b'])).toBe('a\nb');
    expect(filterToLines([])).toBe('');
  });
});
