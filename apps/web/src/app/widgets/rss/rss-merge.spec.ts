import type { InstantIso } from '../../data';
import type { FeedItem } from '../../core/feeds';
import { linkHost, mergeItems } from './rss-merge';
import type { RssSourceItems } from './rss-merge';

const iso = (text: string) => text as InstantIso;

function item(id: string, overrides: Partial<FeedItem> = {}): FeedItem {
  return {
    id,
    title: `Title ${id}`,
    url: `https://example.com/${id}`,
    publishedAt: iso('2026-12-01T10:00:00.000Z'),
    firstSeenAt: iso('2026-12-01T10:05:00.000Z'),
    excerpt: null,
    author: null,
    ...overrides,
  };
}

function source(
  targetId: string,
  order: number,
  items: readonly FeedItem[],
  label = targetId,
): RssSourceItems {
  return { targetId, label, order, items };
}

const ids = (sources: readonly RssSourceItems[], max?: number) =>
  mergeItems(sources, max).map((row) => row.item.id);

describe('mergeItems', () => {
  it('sorts by publication date, newest first', () => {
    const rows = ids([
      source('a', 0, [
        item('old', { publishedAt: iso('2026-11-01T00:00:00.000Z') }),
        item('new', { publishedAt: iso('2026-12-05T00:00:00.000Z') }),
      ]),
      source('b', 1, [item('mid', { publishedAt: iso('2026-11-20T00:00:00.000Z') })]),
    ]);
    expect(rows).toEqual(['new', 'mid', 'old']);
  });

  it('falls back to firstSeenAt when there is no publication date', () => {
    const merged = mergeItems([
      source('a', 0, [
        item('seen', { publishedAt: null, firstSeenAt: iso('2026-12-03T00:00:00.000Z') }),
        item('pub', { publishedAt: iso('2026-12-02T00:00:00.000Z') }),
      ]),
    ]);
    expect(merged.map((r) => r.item.id)).toEqual(['seen', 'pub']);
    expect(merged[0]).toMatchObject({
      dateIso: '2026-12-03T00:00:00.000Z',
      dateIsPublished: false,
    });
    expect(merged[1]).toMatchObject({ dateIso: '2026-12-02T00:00:00.000Z', dateIsPublished: true });
  });

  it('breaks ties by firstSeenAt, then source order, then id', () => {
    const same = iso('2026-12-01T00:00:00.000Z');
    const rows = ids([
      source('b', 1, [
        item('b-late', { publishedAt: same, firstSeenAt: iso('2026-12-02T00:00:00.000Z') }),
        item('tie-b', { publishedAt: same, firstSeenAt: iso('2026-12-01T00:00:00.000Z') }),
      ]),
      source('a', 0, [
        item('tie-a', { publishedAt: same, firstSeenAt: iso('2026-12-01T00:00:00.000Z') }),
        item('zz', { publishedAt: same, firstSeenAt: iso('2026-12-01T00:00:00.000Z') }),
      ]),
    ]);
    // firstSeenAt desc first, then order (a before b), then id within a source.
    expect(rows).toEqual(['b-late', 'tie-a', 'zz', 'tie-b']);
  });

  it('breaks the last tie by id', () => {
    const rows = ids([source('a', 0, [item('b', { url: null }), item('a', { url: null })])]);
    expect(rows).toEqual(['a', 'b']);
  });

  it('compares instants, not strings', () => {
    const rows = ids([
      source('a', 0, [
        item('x', { publishedAt: iso('2026-12-01T10:00:00.500Z') }),
        item('y', { publishedAt: iso('2026-12-01T10:00:00.000Z') }),
      ]),
    ]);
    expect(rows).toEqual(['x', 'y']);
  });

  it('removes a duplicate id across sources (first wins)', () => {
    const merged = mergeItems([
      source('a', 0, [item('dup', { url: 'https://a.example/1' })], 'A'),
      source('b', 1, [item('dup', { url: 'https://b.example/1' })], 'B'),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].sourceLabel).toBe('A');
  });

  it('removes a duplicate url across sources', () => {
    const rows = ids([
      source('a', 0, [item('one', { url: 'https://example.com/same' })]),
      source('b', 1, [
        item('two', {
          url: 'https://example.com/same',
          publishedAt: iso('2026-11-01T00:00:00.000Z'),
        }),
      ]),
    ]);
    expect(rows).toEqual(['one']);
  });

  it('never merges null urls with each other', () => {
    const rows = ids([
      source('a', 0, [item('one', { url: null })]),
      source('b', 1, [item('two', { url: null })]),
    ]);
    expect(rows).toHaveLength(2);
  });

  it('keys rows by target and item', () => {
    const merged = mergeItems([source('a', 0, [item('one')])]);
    expect(merged[0].key).toBe('a:one');
    expect(merged[0].targetId).toBe('a');
  });

  it('cuts to 50 rows by default and to max when given', () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      item(`i${String(i).padStart(2, '0')}`, {
        publishedAt: iso(`2026-12-01T00:${String(i).padStart(2, '0')}:00.000Z`),
        url: null,
      }),
    );
    expect(mergeItems([source('a', 0, many)])).toHaveLength(50);
    expect(mergeItems([source('a', 0, many)], 5)).toHaveLength(5);
  });

  it('returns nothing for no source', () => {
    expect(mergeItems([])).toEqual([]);
  });
});

describe('linkHost', () => {
  it('returns the host, with the port when there is one', () => {
    expect(linkHost('https://hypixel.net/threads/x.1/')).toBe('hypixel.net');
    expect(linkHost('http://example.com:8080/a')).toBe('example.com:8080');
  });

  it('returns null for an unparseable url', () => {
    expect(linkHost('not a url')).toBeNull();
  });
});
