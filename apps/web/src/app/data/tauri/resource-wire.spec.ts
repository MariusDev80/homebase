import {
  parseResourceArticle,
  parseResourceArticleSummary,
  parseResourceArticleSummaryList,
  parseResourceCategory,
  parseResourceCategoryList,
  parseResourceImage,
  parseResourceImageBytes,
  parseResourceLinkChoice,
  parseResourceLinkChoiceList,
  parseResourceSearchPage,
} from './resource-wire';

const ID = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const AT = '2026-12-30T10:00:00.000Z';
const CATEGORY = { id: ID, parentId: null, name: 'Doc', createdAt: AT, updatedAt: AT };
const HEAD = {
  id: ID,
  title: 'Title',
  categoryId: null,
  tags: ['a'],
  createdAt: AT,
  updatedAt: AT,
};
const IMAGE = { id: ID, path: `images/${ID}.webp`, width: 1, height: 1, byteSize: 1 };
const SUMMARY = { ...HEAD, pins: [{ view: 'none', pinnedAt: AT }] };
const ARTICLE = { ...HEAD, body: 'text', images: [IMAGE] };
const DOC = { id: ID, title: 'Title', body: '', categoryId: null, tags: [] };
const CHOICE = {
  id: ID,
  url: 'https://a.example/',
  choice: 'trusted',
  createdAt: AT,
  updatedAt: AT,
};

const corrupt = expect.objectContaining({ name: 'DataError', kind: 'corrupt_data' });
const BAD_IDS = ['', 'x', ID.toUpperCase().replace('0', 'A'), `${ID}0`, ID.replace('-', '_')];
const BAD_INSTANTS = [
  '',
  '2026-12-30',
  '2026-12-30T10:00:00Z',
  '2026-12-30T10:00:00.000+01:00',
  '1899-12-31T23:59:59.999Z',
  '2200-01-01T00:00:00.000Z',
];

describe('resource wire (CA-R4-1)', () => {
  it('accepts the bounds of V12', () => {
    const emoji = '\u{1F600}';
    expect(parseResourceCategory({ ...CATEGORY, name: emoji.repeat(60) })).toBeTruthy();
    expect(
      parseResourceArticle({
        ...ARTICLE,
        title: emoji.repeat(200),
        body: emoji.repeat(100_000),
        tags: Array.from({ length: 10 }, () => emoji.repeat(32)),
        images: [
          {
            id: OTHER,
            path: `images/${OTHER}.gif`,
            width: 4096,
            height: 4096,
            byteSize: 5_242_880,
          },
        ],
      }),
    ).toBeTruthy();
    const url = `https://a.example/${'a'.repeat(2048 - 'https://a.example/'.length)}`;
    expect(parseResourceLinkChoice({ ...CHOICE, url, choice: 'blocked' }).url).toHaveLength(2048);
    expect(parseResourceCategory({ ...CATEGORY, createdAt: '1900-01-01T00:00:00.000Z' })).toEqual(
      expect.anything(),
    );
    expect(parseResourceArticle({ ...ARTICLE, body: '' }).body).toBe('');
  });

  it('returns the values unchanged, lists included', () => {
    expect(parseResourceCategoryList([CATEGORY])).toEqual([CATEGORY]);
    expect(parseResourceArticleSummaryList([SUMMARY])).toEqual([SUMMARY]);
    expect(parseResourceArticleSummary(SUMMARY)).toEqual(SUMMARY);
    expect(parseResourceArticle(ARTICLE)).toEqual(ARTICLE);
    expect(parseResourceImage(IMAGE)).toEqual(IMAGE);
    expect(parseResourceSearchPage({ documents: [DOC], next: ID })).toEqual({
      documents: [DOC],
      next: ID,
    });
    expect(parseResourceLinkChoiceList([CHOICE])).toEqual([CHOICE]);
  });

  const CASES: [string, (value: unknown) => unknown, Record<string, unknown>][] = [
    ['category', parseResourceCategory, CATEGORY],
    ['summary', parseResourceArticleSummary, SUMMARY],
    ['article', parseResourceArticle, ARTICLE],
    ['link choice', parseResourceLinkChoice, CHOICE],
  ];

  it.each(CASES)('%s: refuses an unknown or missing key', (_name, parse, row) => {
    expect(() => parse({ ...row, extra: 1 })).toThrow(corrupt);
    const partial = { ...row };
    delete partial['updatedAt'];
    expect(() => parse(partial)).toThrow(corrupt);
    expect(() => parse(null)).toThrow(corrupt);
  });

  it.each(CASES)('%s: refuses a malformed id or instant', (_name, parse, row) => {
    for (const id of BAD_IDS) expect(() => parse({ ...row, id }), id).toThrow(corrupt);
    for (const at of BAD_INSTANTS) {
      expect(() => parse({ ...row, createdAt: at }), at).toThrow(corrupt);
      expect(() => parse({ ...row, updatedAt: at }), at).toThrow(corrupt);
    }
  });

  it('refuses a malformed pin', () => {
    const pin = { view: ID, pinnedAt: AT };
    expect(parseResourceArticleSummary({ ...SUMMARY, pins: [pin] }).pins).toEqual([pin]);
    for (const bad of [
      { ...pin, view: 'other' },
      { ...pin, pinnedAt: '2026' },
      { ...pin, extra: 1 },
    ]) {
      expect(() => parseResourceArticleSummary({ ...SUMMARY, pins: [bad] })).toThrow(corrupt);
    }
    expect(() => parseResourceArticleSummary(HEAD)).toThrow(corrupt);
  });

  it('refuses out of bounds values', () => {
    const bad: [(value: unknown) => unknown, unknown][] = [
      [parseResourceCategory, { ...CATEGORY, name: '' }],
      [parseResourceCategory, { ...CATEGORY, name: '   ' }],
      [parseResourceCategory, { ...CATEGORY, name: 'a'.repeat(61) }],
      [parseResourceCategory, { ...CATEGORY, name: 'a\0' }],
      [parseResourceCategory, { ...CATEGORY, parentId: ID }],
      [parseResourceCategory, { ...CATEGORY, parentId: 'x' }],
      [parseResourceArticle, { ...ARTICLE, title: 'a'.repeat(201) }],
      [parseResourceArticle, { ...ARTICLE, body: 'a'.repeat(100_001) }],
      [parseResourceArticle, { ...ARTICLE, body: 'a\0' }],
      [parseResourceArticle, { ...ARTICLE, tags: [''] }],
      [parseResourceArticle, { ...ARTICLE, tags: ['a'.repeat(33)] }],
      [parseResourceArticle, { ...ARTICLE, categoryId: '' }],
      [parseResourceImage, { ...IMAGE, path: `images/${OTHER}.webp` }],
      [parseResourceImage, { ...IMAGE, path: 'images/../x.webp' }],
      [parseResourceImage, { ...IMAGE, path: `images/${ID}.png` }],
      [parseResourceImage, { ...IMAGE, width: 0 }],
      [parseResourceImage, { ...IMAGE, height: 4097 }],
      [parseResourceImage, { ...IMAGE, byteSize: 5_242_881 }],
      [parseResourceImage, { ...IMAGE, width: 1.5 }],
      [parseResourceSearchPage, { documents: [DOC], next: 'x' }],
      [parseResourceSearchPage, { documents: [{ ...DOC, extra: 1 }], next: null }],
      [parseResourceSearchPage, { documents: [DOC] }],
      [parseResourceCategoryList, {}],
    ];
    for (const [parse, value] of bad) expect(() => parse(value)).toThrow(corrupt);
  });

  it('refuses an unknown choice and an address V12 would refuse', () => {
    for (const choice of ['', 'Trusted', 'ask']) {
      expect(() => parseResourceLinkChoice({ ...CHOICE, choice })).toThrow(corrupt);
    }
    for (const url of [
      'javascript:alert(1)',
      'ftp://a.example/',
      'https://',
      'HTTPS://a.example/',
      'https://a.example/ b',
      'https://a.example/é',
      `https://a.example/${'a'.repeat(2048)}`,
    ]) {
      expect(() => parseResourceLinkChoice({ ...CHOICE, url }), url).toThrow(corrupt);
    }
  });

  it('accepts raw bytes only, 1 byte to 5 MiB', () => {
    expect(parseResourceImageBytes(new ArrayBuffer(1)).byteLength).toBe(1);
    expect(parseResourceImageBytes(new ArrayBuffer(5_242_880))).toBeTruthy();
    for (const value of [new ArrayBuffer(0), new ArrayBuffer(5_242_881), [1], null]) {
      expect(() => parseResourceImageBytes(value)).toThrow(corrupt);
    }
  });
});
