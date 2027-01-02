import { parseWebUrl } from '../../../core/system/web-url';
import { fakeResourceId } from '../../../core/testing/fake-resource.repository';
import type { ResourceImage } from '../../../data/resources';
import {
  MISSING_CLASS,
  renderMarkdown,
  sanitizeRendered,
  type MarkdownContext,
  type RenderedMarkdown,
} from './markdown-renderer';

const U1 = fakeResourceId(1);
const IMAGE: ResourceImage = {
  id: U1,
  path: `images/${U1}.webp`,
  width: 640,
  height: 480,
  byteSize: 10,
};
const context = (overrides: Partial<MarkdownContext> = {}): MarkdownContext => ({
  images: [IMAGE],
  articleTitles: new Map([[U1, 'Titre actuel']]),
  missingImage: (alt) => `[image ${alt}]`,
  missingArticle: (text) => `[article ${text}]`,
  ...overrides,
});

const TAGS = new Set(
  'h2 h3 h4 h5 h6 p br hr strong em del a img ul ol li blockquote code pre table thead tbody tr th td'.split(
    ' ',
  ),
);
const ATTRIBUTES = new Set([
  'title',
  'alt',
  'start',
  'data-hb-image',
  'role',
  'tabindex',
  'width',
  'height',
]);
const EXACT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Common oracle of spec resources 4.3: an allow list, whatever the input was. */
function assertSafe(result: RenderedMarkdown): void {
  const holder = document.createElement('div');
  holder.append(result.fragment.cloneNode(true));
  for (const element of holder.querySelectorAll('*')) {
    const tag = element.localName;
    const missing = tag === 'span' && element.getAttribute('class') === MISSING_CLASS;
    expect(element.namespaceURI).toBe('http://www.w3.org/1999/xhtml');
    expect(TAGS.has(tag) || missing, `element <${tag}>`).toBe(true);
    for (const { name } of element.attributes) {
      expect(ATTRIBUTES.has(name) || (missing && name === 'class'), `${tag}[${name}]`).toBe(true);
    }
  }
  for (const link of result.links.values()) {
    if (link.kind === 'external') {
      expect(parseWebUrl(link.url)).toEqual({ ok: true, url: link.url });
    } else {
      expect(link.id).toMatch(EXACT_UUID);
    }
  }
}

/** Content of the fragment in a detached element, for assertions. */
function dom(result: RenderedMarkdown): HTMLDivElement {
  const holder = document.createElement('div');
  holder.append(result.fragment.cloneNode(true));
  return holder;
}

const links = (result: RenderedMarkdown) => [...result.links.values()];

type Pass = (input: string, ctx?: MarkdownContext) => RenderedMarkdown;
const throughMarked: Pass = (input, ctx = context()) => renderMarkdown(input, ctx);
const sanitizerOnly: Pass = (input, ctx = context()) => sanitizeRendered(input, ctx);
const PASSES: readonly (readonly [string, Pass])[] = [
  ['renderMarkdown', throughMarked],
  ['sanitizeRendered', sanitizerOnly],
];

const JS = 'javascript:alert(1)';
const DATA_HTML = 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==';

/** id, inputs. None of them may produce any link or keep any image. */
const INERT: readonly (readonly [string, string])[] = [
  ['X1', '<script>alert(1)</script>'],
  ['X2', '<img src=x onerror=alert(1)>'],
  ['X3', '<svg onload=alert(1)>'],
  ['X3', `<svg><a xlink:href="${JS}"><text>x</text></a></svg>`],
  ['X4', `<iframe src="${JS}"></iframe>`],
  ['X4', '<iframe srcdoc="<script>alert(1)</script>">'],
  ['X5', `[x](${JS})`],
  ['X5', '[x](JaVaScRiPt:alert(1))'],
  ['X5', `<a href="${JS}">x</a>`],
  ['X6', '[x](java&#115;cript:alert(1))'],
  ['X6', '[x](javascript&colon;alert(1))'],
  ['X6', '<a href="java&#115;cript:alert(1)">x</a>'],
  ['X6', '<a href="javascript&colon;alert(1)">x</a>'],
  ['X7', '<a href="java&#9;script:alert(1)">x</a>'],
  ['X7', `<a href="&#1;${JS}">x</a>`],
  ['X8', `[x](${DATA_HTML})`],
  ['X8', `<a href="${DATA_HTML}">x</a>`],
  ['X9', '[x](vbscript:msgbox(1))'],
  ['X9', '[x](file:///C:/Windows/system32/calc.exe)'],
  ['X9', '[x](ms-settings:about)'],
  ['X9', '<a href="file:///C:/Windows/system32/calc.exe">x</a>'],
  ['X9', '<a href="ms-settings:about">x</a>'],
  ['X10', '[x](//evil.example/a)'],
  ['X10', '[x](/settings)'],
  ['X10', '[x](\\\\serveur\\partage)'],
  ['X10', '<a href="//evil.example/a">x</a>'],
  ['X10', '<a href="/settings">x</a>'],
  ['X10', '<a href="\\\\serveur\\partage">x</a>'],
  ['X11', '![x](https://evil.example/pixel.png)'],
  ['X11', '![x](http://ipc.localhost/setting_list)'],
  ['X11', '<img alt="x" src="https://evil.example/pixel.png">'],
  ['X12', '![x](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+)'],
  ['X12', '<img src="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+">'],
  ['X14', '![x](images/../../homebase.db)'],
  ['X14', `![x](images/${U1}.webp?x=1)`],
  ['X14', '<img data-hb-image="../../homebase.db">'],
  ['X16', '<form id="attributes"><input name="attributes"></form>'],
  ['X16', '<a id="document" name="cookie">x</a>'],
  [
    'X17',
    '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;">',
  ],
  ['X18', '<noscript><p title="</noscript><img src=x onerror=alert(1)>">'],
  ['X19', "<style>@import 'https://evil.example/a.css';</style>"],
  ['X19', '<p style="position:fixed;inset:0">x</p>'],
  ['X20', '<meta http-equiv="refresh" content="0;url=https://evil.example">'],
  ['X20', '<base href="https://evil.example/">'],
  ['X21', '```\n<script>alert(1)</script>\n```'],
  ['X21', '# <img src=x onerror=alert(1)>'],
  ['X22', `<button formaction="${JS}">x</button>`],
  ['X22', '<details open ontoggle=alert(1)>'],
  ['X22', '<x-foo onclick=alert(1)>'],
  ['X23', '[x](https://user:pass@evil.example/)'],
  ['X23', '[banque](https://banque.example@evil.example/)'],
  ['X23', '<a href="https://user:pass@evil.example/">x</a>'],
  ['X24', '[x](resources/../settings)'],
  ['X24', `[x](resources/${U1}/edit)`],
  ['X24', `[x](resources/${U1}?x=1)`],
  ['X24', `[x](resources/${U1}#a)`],
  ['X24', `[x](/resources/${U1})`],
  ['X24', `[x](Resources/${U1})`],
  ['X24', `<a href="resources/${U1}">x</a>`],
  ['span', '<span onclick="alert(1)">x</span>'],
  ['style', '<style>p{color:red}</style><p>x</p>'],
];

/**
 * jsdom is not Chromium: the parsing of these depends on the HTML parser. Those that go through
 * `sanitizeRendered` are worth a try in WebView2.
 */
describe.each(PASSES)('XSS vectors through %s', (name, render) => {
  it.each(INERT)('%s is inert: %s', (_id, input) => {
    const result = render(input);
    assertSafe(result);
    expect(links(result)).toEqual([]);
    expect(result.images).toEqual([]);
  });

  it('X13 keeps the quote inside alt', () => {
    const input = `![x"onerror="alert(1)](images/${U1}.webp)`;
    const result = render(input);
    assertSafe(result);
    if (name === 'renderMarkdown') {
      expect(result.images.map((i) => i.imageId)).toEqual([U1]);
      expect(dom(result).querySelector('img')?.getAttribute('alt')).toBe('x"onerror="alert(1)');
    }
  });

  it('X13 (HTML form) drops the handler', () => {
    const result = render(`<img alt="x" data-hb-image="${U1}" onerror="alert(1)">`);
    assertSafe(result);
  });

  it('X15 overrides the title with the address', () => {
    for (const input of [
      '[x](https://ok.example "a\\" onmouseover=\\"alert(1)")',
      '<a href="https://ok.example" title="a&quot; onmouseover=&quot;alert(1)" onmouseover="alert(1)">x</a>',
    ]) {
      const result = render(input);
      assertSafe(result);
      for (const link of result.links) {
        expect(link[0].getAttribute('title')).toBe('https://ok.example/');
      }
    }
  });
});

describe('XSS vectors keep their text visible', () => {
  it.each([
    ['X1', '<script>alert(1)</script>'],
    ['X2', '<img src=x onerror=alert(1)>'],
    ['X21', '```\n<script>alert(1)</script>\n```'],
    ['X21', '# <img src=x onerror=alert(1)>'],
  ])('%s: %s', (_id, input) => {
    const text = dom(renderMarkdown(input, context())).textContent;
    expect(text).toContain(input.replace(/^```\n|\n```$|^# /g, ''));
  });
});

describe('internal and misleading links (X25 to X32)', () => {
  it.each(PASSES)('X25 is external through %s', (name, render) => {
    const url = `https://evil.example/resources/${U1}`;
    const input = name === 'renderMarkdown' ? `[x](${url})` : `<a href="${url}">x</a>`;
    const result = render(input);
    assertSafe(result);
    expect(links(result)).toEqual([{ kind: 'external', url, text: 'x' }]);
  });

  it.each(['../settings', `${U1}/edit`, '', U1.toUpperCase().replace(/0/g, 'A')])(
    'X26 turns data-hb-article="%s" into text',
    (value) => {
      const result = sanitizeRendered(`<a data-hb-article="${value}">x</a>`, context());
      assertSafe(result);
      expect(links(result)).toEqual([]);
      expect(dom(result).textContent).toBe('x');
      expect(dom(result).querySelector('a')).toBeNull();
    },
  );

  it('X26 accepts spaces around a valid id, removed by DOMPurify', () => {
    const result = sanitizeRendered(`<a data-hb-article="  ${U1}  ">x</a>`, context());
    assertSafe(result);
    expect(links(result)).toEqual([{ kind: 'article', id: U1 }]);
  });

  it('X27 prefers the internal target and loses the address', () => {
    const result = sanitizeRendered(
      `<a href="https://evil.example/" data-hb-article="${U1}">x</a>`,
      context(),
    );
    assertSafe(result);
    expect(links(result)).toEqual([{ kind: 'article', id: U1 }]);
    expect(dom(result).querySelector('a')?.getAttribute('title')).toBe('Titre actuel');
  });

  it.each(PASSES)('X28 shows a missing article through %s', (name, render) => {
    const input =
      name === 'renderMarkdown' ? `[x](resources/${U1})` : `<a data-hb-article="${U1}">x</a>`;
    const result = render(input, context({ articleTitles: new Map() }));
    assertSafe(result);
    expect(links(result)).toEqual([]);
    const span = dom(result).querySelector(`span.${MISSING_CLASS}`);
    expect(span?.textContent).toBe('[article x]');
    expect(span?.hasAttribute('tabindex')).toBe(false);
  });

  it.each(PASSES)('X29 keeps and shows punycode through %s', (name, render) => {
    const url = 'https://аpple.example/'; // first letter is Cyrillic
    const input = name === 'renderMarkdown' ? `[x](${url})` : `<a href="${url}">x</a>`;
    const result = render(input);
    assertSafe(result);
    const [anchor, link] = [...result.links][0];
    expect(link.kind === 'external' && link.url.startsWith('https://xn--')).toBe(true);
    expect(anchor.getAttribute('title')).toBe(link.kind === 'external' ? link.url : '');
  });

  it.each(PASSES)('X30 keeps the displayed address apart through %s', (name, render) => {
    const input =
      name === 'renderMarkdown'
        ? '[https://banque.example/](https://evil.example/)'
        : '<a href="https://evil.example/">https://banque.example/</a>';
    const result = render(input);
    assertSafe(result);
    expect(links(result)).toEqual([
      { kind: 'external', url: 'https://evil.example/', text: 'https://banque.example/' },
    ]);
  });

  it.each(PASSES)('X31 remembers the real host through %s', (name, render) => {
    for (const [url, host] of [
      ['https://evil.example\\@banque.example/', 'evil.example'],
      ['https://banque.example.evil.example/#banque.example', 'banque.example.evil.example'],
    ]) {
      const input = name === 'renderMarkdown' ? `[x](${url})` : `<a href="${url}">x</a>`;
      const result = render(input);
      assertSafe(result);
      for (const link of links(result)) {
        expect(link.kind === 'external' && new URL(link.url).host).toBe(host);
      }
      // marked unescapes `\@`, which makes credentials: refused, so plain text.
      if (!(name === 'renderMarkdown' && url.includes('\\'))) expect(result.links.size).toBe(1);
    }
  });

  it.each(PASSES)('X32 renders a link with hidden characters through %s', (name, render) => {
    const text = 'a\u202Eb\u200Bc';
    const input =
      name === 'renderMarkdown'
        ? `[${text}](https://ok.example/)`
        : `<a href="https://ok.example/">${text}</a>`;
    const result = render(input);
    assertSafe(result);
    expect(links(result)).toEqual([{ kind: 'external', url: 'https://ok.example/', text }]);
  });
});

describe('finishing', () => {
  it('strips href and the internal marker from elements other than links', () => {
    const result = sanitizeRendered(
      `<p href="https://evil.example/" data-hb-article="${U1}">x</p>`,
      context(),
    );
    assertSafe(result);
    expect(links(result)).toEqual([]);
  });

  it('keeps nested links safe', () => {
    for (const titles of [new Map<string, string>(), new Map([[U1, 'T']])]) {
      const result = sanitizeRendered(
        `<a data-hb-article="${U1}"><table><tbody><tr><td><a href="https://a.example/">y</a></td></tr></tbody></table></a>`,
        context({ articleTitles: titles }),
      );
      assertSafe(result);
      const holder = document.createElement('div');
      holder.append(result.fragment);
      for (const element of result.links.keys()) expect(holder.contains(element)).toBe(true);
    }
  });

  it('gives every kept link role and tabindex, and no address', () => {
    const result = renderMarkdown(`[a](https://a.example) [b](resources/${U1})`, context());
    const anchors = [...dom(result).querySelectorAll('a')];
    expect(anchors.map((a) => [a.getAttribute('role'), a.getAttribute('tabindex')])).toEqual([
      ['link', '0'],
      ['link', '0'],
    ]);
    expect(anchors.some((a) => a.hasAttribute('href'))).toBe(false);
  });

  it('uses the address or the current title as the text of an empty link', () => {
    const result = renderMarkdown(`[](https://a.example) [](resources/${U1})`, context());
    expect([...dom(result).querySelectorAll('a')].map((a) => a.textContent)).toEqual([
      'https://a.example/',
      'Titre actuel',
    ]);
    expect(links(result)[0]).toEqual({
      kind: 'external',
      url: 'https://a.example/',
      text: 'https://a.example/',
    });
  });

  it('keeps an image inside a link, without taking the title as text', () => {
    const result = renderMarkdown(`[![i](images/${U1}.webp)](resources/${U1})`, context());
    const anchor = dom(result).querySelector('a');
    expect(anchor?.querySelector('img')).not.toBeNull();
    expect(anchor?.textContent).toBe('');
  });

  it('keeps an internal link active while titles are not read, without an author title', () => {
    const result = sanitizeRendered(
      `<a data-hb-article="${U1}" title="https://bank.example">x</a>`,
      context({ articleTitles: null }),
    );
    expect(links(result)).toEqual([{ kind: 'article', id: U1 }]);
    expect(dom(result).querySelector('a')?.hasAttribute('title')).toBe(false);
  });

  it('sizes known images, lists them, and never sets a src', () => {
    const result = renderMarkdown(`![a &amp; b](images/${U1}.webp)`, context());
    expect(result.images).toHaveLength(1);
    const image = result.images[0].element;
    expect([image.getAttribute('width'), image.getAttribute('height')]).toEqual(['640', '480']);
    expect(image.alt).toBe('a & b');
    expect(image.hasAttribute('src')).toBe(false);
    expect(result.fragment.contains(image)).toBe(true);
  });

  it('replaces an image that is not one of the article by its alt', () => {
    const result = renderMarkdown(`![plan](images/${fakeResourceId(2)}.gif)`, context());
    expect(dom(result).querySelector(`span.${MISSING_CLASS}`)?.textContent).toBe('[image plan]');
  });
});

describe('Markdown rendering', () => {
  const html = (source: string) => dom(renderMarkdown(source, context()));

  it('shifts headings by one level, capped at h6', () => {
    const view = html('# a\n\n## b\n\n##### e\n\n###### f');
    expect([...view.children].map((e) => e.localName)).toEqual(['h2', 'h3', 'h6', 'h6']);
  });

  it('renders lists and keeps start', () => {
    const view = html('3. trois\n4. quatre\n\n- a');
    expect(view.querySelector('ol')?.getAttribute('start')).toBe('3');
    expect(view.querySelectorAll('li')).toHaveLength(3);
  });

  it('renders tables', () => {
    const view = html('| a | b |\n|:--|--:|\n| 1 | 2 |');
    expect(view.querySelectorAll('th')).toHaveLength(2);
    expect(view.querySelectorAll('tbody td')).toHaveLength(2);
    expect(view.querySelector('[align]')).toBeNull();
  });

  it('renders code without a class', () => {
    const view = html('`x` \n\n```js\nconst a = 1 < 2;\n```');
    expect(view.querySelector('pre code')?.textContent).toBe('const a = 1 < 2;\n');
    expect(view.querySelector('[class]')).toBeNull();
  });

  it('renders task list boxes as characters', () => {
    const view = html('- [ ] a\n- [x] b\n\n- [ ] c');
    expect([...view.querySelectorAll('li')].map((li) => li.textContent?.trim())).toEqual([
      '☐ a',
      '☑ b',
      '☐ c',
    ]);
    expect(view.querySelector('input')).toBeNull();
  });

  it('turns bare addresses into external links', () => {
    const result = renderMarkdown('voir https://a.example/p?a=1&b=2 et www.b.example', context());
    expect(links(result).map((l) => l.kind === 'external' && l.url)).toEqual([
      'https://a.example/p?a=1&b=2',
      'http://www.b.example/',
    ]);
  });

  it.each(['mailto:a@b.example', '<a@b.example>', 'a@b.example', '[m](mailto:a@b.example)'])(
    'renders %s as text',
    (source) => {
      const result = renderMarkdown(source, context());
      assertSafe(result);
      expect(links(result)).toEqual([]);
      expect(dom(result).querySelector('a')).toBeNull();
      expect(dom(result).textContent?.trim()).not.toBe('');
    },
  );
});

describe('attributes left on kept elements', () => {
  const FORBIDDEN =
    'src="https://evil.example/a.png" srcset="https://evil.example/a.png 2x" id="i" name="n" ' +
    'ping="https://evil.example/" data-x="1" aria-label="a" class="c" style="color:red" ' +
    'target="_blank" onclick="alert(1)"';

  it('is exactly the list of the finishing', () => {
    const result = sanitizeRendered(
      `<p ${FORBIDDEN}>p</p>` +
        `<a href="https://a.example/" ${FORBIDDEN}>e</a>` +
        `<a data-hb-article="${U1}" ${FORBIDDEN}>i</a>` +
        `<img alt="m" data-hb-image="${U1}" ${FORBIDDEN}>` +
        `<ul ${FORBIDDEN}><li ${FORBIDDEN}>l</li></ul>`,
      context(),
    );
    const attributes = [...dom(result).querySelectorAll('*')].map((element) => [
      element.localName,
      element.getAttributeNames().sort(),
    ]);
    expect(attributes).toEqual([
      ['p', []],
      ['a', ['role', 'tabindex', 'title']],
      ['a', ['role', 'tabindex', 'title']],
      ['img', ['alt', 'data-hb-image', 'height', 'width']],
      ['ul', []],
      ['li', []],
    ]);
  });
});

describe('user text stays text', () => {
  const PAYLOAD = '<img src=x onerror=alert(1)>';

  it('in the label of a missing image', () => {
    const result = renderMarkdown(`![${PAYLOAD}](a)`, context());
    const span = dom(result).querySelector(`span.${MISSING_CLASS}`);
    expect(span?.childElementCount).toBe(0);
    expect(span?.textContent).toBe(`[image ${PAYLOAD}]`);
  });

  it('in an article title used as link text', () => {
    const result = renderMarkdown(
      `[](resources/${U1})`,
      context({ articleTitles: new Map([[U1, PAYLOAD]]) }),
    );
    const anchor = dom(result).querySelector('a');
    expect(anchor?.childElementCount).toBe(0);
    expect(anchor?.textContent).toBe(PAYLOAD);
  });
});

describe('visible text of an external link', () => {
  const textOf = (source: string) => {
    const [link] = links(renderMarkdown(source, context()));
    return link.kind === 'external' ? link.text : undefined;
  };

  it('includes the label of a missing image', () => {
    expect(textOf('[![https://banque.example/](x)](https://evil.example/)')).toBe(
      '[image https://banque.example/]',
    );
  });

  it('includes the alt of a kept image, in reading order', () => {
    expect(textOf(`[a ![b](images/${U1}.webp) c](https://evil.example/)`)).toBe('a b c');
  });

  it('shows the address when the text is only invisible characters', () => {
    const result = renderMarkdown('[\u200B\u202E](https://evil.example/)', context());
    expect(dom(result).querySelector('a')?.textContent).toBe('https://evil.example/');
    expect(links(result)).toEqual([
      { kind: 'external', url: 'https://evil.example/', text: 'https://evil.example/' },
    ]);
  });
});

describe('inputs that would freeze the application', () => {
  // A frozen clock: only the cell budget is under test, whatever the speed of the machine.
  beforeEach(() => vi.spyOn(performance, 'now').mockReturnValue(0));
  afterEach(() => vi.restoreAllMocks());

  const table = (columns: number, rows: number) =>
    `|${'a|'.repeat(columns)}\n|${'-|'.repeat(columns)}\n${'|\n'.repeat(rows)}`;
  const cells = (source: string) =>
    renderMarkdown(source, context()).fragment.querySelectorAll('th, td').length;

  it.each([
    [1_000, 1_000],
    [3_000, 43_000],
  ])('renders a %i x %i table as text', (columns, rows) => {
    expect(cells(table(columns, rows))).toBe(0);
  });

  it('bounds the cells of many medium tables together', () => {
    const source = `${table(90, 220)}\n`.repeat(100);
    const total = cells(source);
    expect(total).toBe(90 * 221);
    expect(total).toBeLessThanOrEqual(20_000);
  });

  it('counts tables nested in quotes in the same budget', () => {
    const quoted = table(90, 220).trimEnd().replace(/^/gm, '> ');
    expect(cells(`${quoted}\n\n${quoted}`)).toBe(90 * 221);
  });

  it('renders a 5 x 300 table', () => {
    expect(cells(table(5, 300))).toBe(5 * 301);
  });

  it('starts each rendering with a full budget', () => {
    const source = table(50, 300);
    expect(cells(source)).toBe(50 * 301);
    expect(cells(source)).toBe(50 * 301);
  });
});

describe('parsing deadline', () => {
  afterEach(() => vi.restoreAllMocks());

  const tick = () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 100));
  };

  it('stops a nested emphasis', () => {
    tick();
    const source = '*a '.repeat(50) + ' a*'.repeat(50);
    expect(() => renderMarkdown(source, context())).toThrow(/too slow/);
  });

  it('stops a series of tables', () => {
    tick();
    expect(() => renderMarkdown('\\*|\\*\n-|-\n\n'.repeat(50), context())).toThrow(/too slow/);
  });
});

describe('headings', () => {
  const headings = (source: string) =>
    renderMarkdown(source, context()).headings.map((h) => [h.level, h.text]);

  it('lists the top level ones in order, with the level of their element', () => {
    expect(headings('# Un\n\ntexte\n\n## *Deux*\n\n## Deux')).toEqual([
      [2, 'Un'],
      [3, 'Deux'],
      [3, 'Deux'],
    ]);
  });

  it('ignores an empty title, and one in a quote or a list', () => {
    expect(headings('##\n\n> ## Cité\n\n- ## Liste\n\n## Seul')).toEqual([[3, 'Seul']]);
  });

  it('reads the text once the images are resolved', () => {
    expect(headings(`# ![logo](images/${U1}.webp) Nom\n\n# ![x](images/nope.webp)`)).toEqual([
      [2, 'logo Nom'],
      [2, '[image x]'],
    ]);
  });

  it('keeps the element of the fragment, without identifier', () => {
    const result = renderMarkdown('# Un', context());
    expect(result.headings[0]!.element).toBe(result.fragment.firstElementChild);
    expect(result.headings[0]!.element.attributes).toHaveLength(0);
  });
});

describe('code blocks', () => {
  const ctx: MarkdownContext = {
    images: [],
    articleTitles: null,
    missingImage: String,
    missingArticle: String,
  };
  const blocks = (source: string) =>
    renderMarkdown(source, ctx).codeBlocks.map(({ element, language }) => ({
      text: element.textContent,
      language,
    }));

  it('adds exactly one line end, so that empty lines are kept', () => {
    expect(blocks('~~~\n\n\ta < b && c > "é"\n\n~~~')).toEqual([
      { text: '\n\ta < b && c > "é"\n\n', language: null },
    ]);
    expect(blocks('    indented\n')).toEqual([{ text: 'indented\n', language: null }]);
  });

  it('gives each block its own language, lists and quotes included', () => {
    const source = '- a\n\n  ~~~ts title\n  x\n  ~~~\n\n> ~~~\n> y\n> ~~~\n\n~~~ sh\nz\n~~~';
    expect(blocks(source).map((block) => block.language)).toEqual(['ts', null, 'sh']);
    // Nothing is left over for the next rendering.
    expect(blocks('~~~\nw\n~~~')).toEqual([{ text: 'w\n', language: null }]);
  });

  it('cleans and shortens a hostile language', () => {
    const [hostile] = renderMarkdown('~~~<img/onerror=alert(1)>\nx\n~~~', ctx).codeBlocks;
    expect(hostile.language).toBe('<img/onerror=alert(1)>');
    expect(blocks('~~~\u200B \u202Ej\u200Bs\u2066\nx\n~~~')[0].language).toBe('js');
    expect(blocks('~~~' + '😀'.repeat(60) + '\nx\n~~~')[0].language).toBe('😀'.repeat(40));
  });

  it('shows no language when their number differs from the blocks', () => {
    const markup = '<pre><code>a</code></pre><pre><code>b</code></pre>';
    for (const languages of [['js'], ['js', 'ts', 'sh']]) {
      expect(
        sanitizeRendered(markup, ctx, languages).codeBlocks.map((block) => block.language),
      ).toEqual([null, null]);
    }
  });

  it('keeps the markup of a button, a bar or a class as text', () => {
    const html = '<div class="hb-code-bar"><button class="hb-code-copy">Copier</button></div>';
    const result = renderMarkdown(html + '\n\n~~~\n' + html + '\n~~~', ctx);
    const holder = dom(result);
    expect(holder.querySelector('button, div, [class]')).toBeNull();
    expect(holder.querySelector('pre')?.textContent).toBe(html + '\n');
  });
});
