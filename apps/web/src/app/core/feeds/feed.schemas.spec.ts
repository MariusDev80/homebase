import { FeedError } from './feed-error';
import { parseFilterPayload, parseSnapshotPayload } from './feed.schemas';
import { fakeFeedItemPayload, fakeFeedSnapshotPayload } from '../testing/fake-feed-api';

function withItem(patch: Record<string, unknown>): Record<string, unknown> {
  return {
    ...fakeFeedSnapshotPayload('t', 0),
    items: [{ ...fakeFeedItemPayload(), ...patch }],
  };
}

function rejected(raw: unknown): boolean {
  try {
    parseSnapshotPayload(raw);
    return false;
  } catch (error) {
    return error instanceof FeedError && error.kind === 'invalid_response';
  }
}

describe('feed schemas', () => {
  it('accepts a valid snapshot, with nulls everywhere they are allowed', () => {
    expect(parseSnapshotPayload(fakeFeedSnapshotPayload('t', 2)).items).toHaveLength(2);
    const nulls = {
      targetId: 't',
      fetchedAt: null,
      fromCache: true,
      notModified: false,
      finalHost: null,
      title: null,
      siteUrl: null,
      filter: { authors: ['Hypixel Team'], titleContains: [] },
      items: [
        {
          ...fakeFeedItemPayload(),
          title: null,
          url: null,
          publishedAt: null,
          excerpt: null,
          author: null,
        },
      ],
    };
    expect(parseSnapshotPayload(nulls).filter).toEqual(nulls.filter);
  });

  it('rejects an unknown key, at any level', () => {
    expect(rejected({ ...fakeFeedSnapshotPayload(), extra: 1 })).toBe(true);
    expect(rejected(withItem({ extra: 1 }))).toBe(true);
    expect(
      rejected({ ...fakeFeedSnapshotPayload(), filter: { authors: [], titleContains: [], x: 1 } }),
    ).toBe(true);
  });

  it('rejects a missing key and a wrong type', () => {
    const missing = fakeFeedSnapshotPayload();
    delete missing['fromCache'];
    expect(rejected(missing)).toBe(true);
    expect(rejected({ ...fakeFeedSnapshotPayload(), fromCache: 'no' })).toBe(true);
    expect(rejected(null)).toBe(true);
    expect(rejected('x')).toBe(true);
  });

  it('enforces the text bounds of spec 9.3 in code points', () => {
    expect(rejected(withItem({ title: 'a'.repeat(301) }))).toBe(true);
    expect(rejected(withItem({ title: 'a'.repeat(300) }))).toBe(false);
    expect(rejected(withItem({ title: '' }))).toBe(true);
    expect(rejected(withItem({ excerpt: 'a'.repeat(501) }))).toBe(true);
    expect(rejected(withItem({ excerpt: 'a'.repeat(500) }))).toBe(false);
    expect(rejected(withItem({ author: 'a'.repeat(101) }))).toBe(true);
    // 100 astral characters are 200 UTF-16 units but 100 code points.
    expect(rejected(withItem({ author: '😀'.repeat(100) }))).toBe(false);
    expect(rejected({ ...fakeFeedSnapshotPayload(), title: 'a'.repeat(201) })).toBe(true);
  });

  it('requires an id of 32 lowercase hexadecimal characters', () => {
    expect(rejected(withItem({ id: 'abc' }))).toBe(true);
    expect(rejected(withItem({ id: 'A'.repeat(32) }))).toBe(true);
    expect(rejected(withItem({ id: 'a'.repeat(32) }))).toBe(false);
  });

  it('checks publishedAt and firstSeenAt with hasInstantShape', () => {
    expect(rejected(withItem({ publishedAt: '2026-12-10' }))).toBe(true);
    expect(rejected(withItem({ publishedAt: 'yesterday' }))).toBe(true);
    expect(rejected(withItem({ firstSeenAt: null }))).toBe(true);
    expect(rejected(withItem({ firstSeenAt: '2026-12-10T10:00:00' }))).toBe(true);
    expect(rejected({ ...fakeFeedSnapshotPayload(), fetchedAt: 'now' })).toBe(true);
  });

  it('checks every url with parseWebUrl', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'file:///c:/x', 'not a url']) {
      expect(rejected(withItem({ url }))).toBe(true);
    }
    expect(rejected(withItem({ url: 'https://user:pw@example.com/' }))).toBe(true);
    expect(rejected(withItem({ url: 'http://example.com/a' }))).toBe(false);
    expect(rejected({ ...fakeFeedSnapshotPayload(), siteUrl: 'javascript:alert(1)' })).toBe(true);
  });

  it('bounds the number of articles and of filter entries', () => {
    expect(rejected(fakeFeedSnapshotPayload('t', 51))).toBe(true);
    expect(rejected(fakeFeedSnapshotPayload('t', 50))).toBe(false);
    const authors = Array.from({ length: 11 }, (_, i) => `a${i}`);
    expect(() => parseFilterPayload({ authors, titleContains: [] })).toThrow(FeedError);
    expect(() => parseFilterPayload({ authors: ['a'.repeat(101)], titleContains: [] })).toThrow(
      FeedError,
    );
    expect(parseFilterPayload(null)).toBeNull();
    expect(parseFilterPayload({ authors: ['x'], titleContains: ['y'] })).toEqual({
      authors: ['x'],
      titleContains: ['y'],
    });
  });

  it('refuses control, bidirectional and invisible characters in every text and filter entry', () => {
    const bad = [
      'a\u0000b',
      'a\nb',
      'a‮b',
      'a⁦b',
      'a​b',
      'a﻿b',
      'a؜b',
      'a­b',
      'a⁠b',
      'a b',
      'a\u{E0041}b',
      '   ',
    ];
    for (const value of bad) {
      expect(rejected(withItem({ title: value })), JSON.stringify(value)).toBe(true);
      expect(rejected(withItem({ excerpt: value }))).toBe(true);
      expect(rejected(withItem({ author: value }))).toBe(true);
      expect(rejected({ ...fakeFeedSnapshotPayload(), title: value })).toBe(true);
      expect(() => parseFilterPayload({ authors: [value], titleContains: [] })).toThrow(FeedError);
      expect(() => parseFilterPayload({ authors: [], titleContains: [value] })).toThrow(FeedError);
    }
    // Accents, emoji and a literal "<" are plain text.
    expect(rejected(withItem({ title: 'Éé 😀 <b>' }))).toBe(false);
  });
});
