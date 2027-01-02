// Markdown of a resource article to a safe DOM fragment (spec resources section 4). Nothing here
// returns markup: `marked` output only goes through DOMPurify, then the fragment is finished by hand.
// No link keeps an `href` and no image gets a `src`, so the WebView can neither navigate nor load.
import DOMPurify, { type Config } from 'dompurify';
import { Marked } from 'marked';
import type { ResourceImage } from '../../../data/resources';
import { parseWebUrl } from '../../../core/system/web-url';
import { REMOVED_TEXT_CHARS } from '../../../core/text';

export type ResourceLink =
  | { readonly kind: 'external'; readonly url: string; readonly text: string }
  | { readonly kind: 'article'; readonly id: string };

export interface MarkdownContext {
  readonly images: readonly ResourceImage[];
  /** Titles by id; null = list not read yet: the internal link stays active. */
  readonly articleTitles: ReadonlyMap<string, string> | null;
  readonly missingImage: (alt: string) => string;
  readonly missingArticle: (text: string) => string;
}

export interface RenderedHeading {
  readonly element: HTMLElement;
  /** 2 to 6: the level of the element. */
  readonly level: number;
  readonly text: string;
}

export interface RenderedCodeBlock {
  readonly element: HTMLPreElement;
  readonly language: string | null;
}

export interface RenderedMarkdown {
  readonly fragment: DocumentFragment;
  readonly links: ReadonlyMap<Element, ResourceLink>;
  readonly images: readonly { readonly element: HTMLImageElement; readonly imageId: string }[];
  /** Top level headings with a text, in order: one in a quote or a list is not a section. */
  readonly headings: readonly RenderedHeading[];
  /** In document order, those inside a list or a quote included. */
  readonly codeBlocks: readonly RenderedCodeBlock[];
}

/** Class of the text that stands for a missing image or article. */
export const MISSING_CLASS = 'hb-markdown-missing';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const EXACT_UUID = new RegExp(`^${UUID}$`);
const ARTICLE_HREF = new RegExp(`^resources/(${UUID})$`);
const IMAGE_HREF = new RegExp(`^images/(${UUID})\\.(?:webp|gif)$`);

const ENTITIES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Shows raw markup as text. */
function escapeText(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ENTITIES[char]);
}

/** For `alt`: like escapeText, but an entity written in the Markdown stays an entity. */
function escapeAttribute(text: string): string {
  return text.replace(
    /[<>"']|&(?!(?:#\d{1,7}|#[Xx][0-9a-fA-F]{1,6}|\w+);)/g,
    (char) => ENTITIES[char],
  );
}

const INVISIBLE_CHARS = new RegExp(REMOVED_TEXT_CHARS.source, 'gu');

// Guards against inputs that would freeze the application. Both are per call of renderMarkdown,
// which is synchronous.
/** marked pads every row to the width of the header: a few kilobytes can make millions of cells. */
const MAX_TABLE_CELLS = 20_000;
/** Some inline nestings are quadratic; past this, the view falls back to the plain source. */
const MAX_PARSE_MS = 1_000;
const MAX_LANGUAGE_CHARS = 40;
let tableCells = 0;
/** Sanitising drops the `language-…` class: collected while rendering, in document order. */
let codeLanguages: (string | null)[] = [];
let deadline = 0;

function checkDeadline(): void {
  if (performance.now() > deadline) throw new Error('Markdown is too slow to render');
}

// A private instance: the global `marked` is never configured.
const markdown = new Marked({ gfm: true, breaks: false, async: false });
markdown.use({
  tokenizer: {
    // false: the original tokenizer of marked.
    emStrong() {
      checkDeadline();
      return false;
    },
    // Counts the cells before marked builds them. undefined: no table, so a paragraph.
    table(src) {
      checkDeadline();
      const match = this.rules.block.table.exec(src);
      if (match === null) return false;
      const columns = match[2].replace(/^[ \t]*\||\|[ \t]*$/g, '').split('|').length;
      const rows = match[3] ? match[3].replace(/\n[ \t]*$/, '').split('\n').length : 0;
      const cells = columns * (rows + 1);
      if (tableCells + cells > MAX_TABLE_CELLS) return undefined;
      tableCells += cells;
      return false;
    },
  },
  renderer: {
    html({ text, block }) {
      return block ? `<p>${escapeText(text)}</p>\n` : escapeText(text);
    },
    code({ text, lang }) {
      codeLanguages.push(languageOf(lang));
      // The content of the block, then exactly one line end: an empty last line stays. `marked`
      // already ends `text` with a line end when the block ends with empty lines.
      return `<pre><code>${escapeText(text.replace(/\n$/, ''))}\n</code></pre>\n`;
    },
    heading({ tokens, depth }) {
      const level = Math.min(depth + 1, 6);
      return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>\n`;
    },
    link({ href, tokens }) {
      const article = ARTICLE_HREF.exec(href);
      // false: the original rendering of marked.
      if (article === null) return false;
      return `<a data-hb-article="${article[1]}">${this.parser.parseInline(tokens)}</a>`;
    },
    image({ href, text, tokens }) {
      const alt = escapeAttribute(
        tokens ? this.parser.parseInline(tokens, this.parser.textRenderer) : text,
      );
      const image = IMAGE_HREF.exec(href);
      return image === null
        ? `<img alt="${alt}">`
        : `<img alt="${alt}" data-hb-image="${image[1]}">`;
    },
    checkbox({ checked }) {
      return checked ? '☑ ' : '☐ ';
    },
  },
});

/** First word of the info string, without invisible characters. */
function languageOf(info: string | undefined): string | null {
  const word = (info ?? '')
    .split(/[ \t]+/)
    .map((part) => part.replace(INVISIBLE_CHARS, ''))
    .find((part) => part !== '');
  return word === undefined ? null : Array.from(word).slice(0, MAX_LANGUAGE_CHARS).join('');
}

// Exactly the configuration of spec resources 4.1. Never add to it.
const SANITIZE_CONFIG: Config & { RETURN_DOM_FRAGMENT: true } = {
  ALLOWED_TAGS: [
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'p',
    'br',
    'hr',
    'strong',
    'em',
    'del',
    'a',
    'img',
    'ul',
    'ol',
    'li',
    'blockquote',
    'code',
    'pre',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
  ],
  ALLOWED_ATTR: ['href', 'title', 'alt', 'start', 'data-hb-image', 'data-hb-article'],
  ADD_URI_SAFE_ATTR: ['start', 'data-hb-image', 'data-hb-article'],
  ALLOWED_URI_REGEXP: /^https?:\/\//i,
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  RETURN_DOM_FRAGMENT: true,
};

export function renderMarkdown(source: string, context: MarkdownContext): RenderedMarkdown {
  tableCells = 0;
  deadline = performance.now() + MAX_PARSE_MS;
  codeLanguages = [];
  const markup = markdown.parse(source, { async: false });
  return sanitizeRendered(markup, context, codeLanguages);
}

/** Sanitising and finishing only, exported for the tests of spec resources 4.3. */
export function sanitizeRendered(
  markup: string,
  context: MarkdownContext,
  languages: readonly (string | null)[] = [],
): RenderedMarkdown {
  const fragment = DOMPurify.sanitize(markup, SANITIZE_CONFIG);
  // null: input that cannot be parsed (the typing of the XML mode). Fail closed.
  if (fragment === null) throw new Error('Markdown could not be sanitised');
  const links = new Map<Element, ResourceLink>();
  for (const anchor of fragment.querySelectorAll('a')) {
    // A link nested in one that was replaced by a text is gone with it.
    if (fragment.contains(anchor)) finishLink(anchor, context, links);
  }
  // DOMPurify allows these two on every element; only the finishing above may act on them.
  for (const element of fragment.querySelectorAll('*')) {
    element.removeAttribute('href');
    element.removeAttribute('data-hb-article');
  }
  const images: { element: HTMLImageElement; imageId: string }[] = [];
  for (const element of fragment.querySelectorAll('img')) {
    const imageId = element.getAttribute('data-hb-image');
    const image = context.images.find((candidate) => candidate.id === imageId);
    if (image === undefined) {
      const text = context.missingImage(element.getAttribute('alt') ?? '');
      element.replaceWith(missingText(element, text));
    } else {
      element.setAttribute('width', String(image.width));
      element.setAttribute('height', String(image.height));
      images.push({ element, imageId: image.id });
    }
  }
  // Only now: a missing image has become a visible text.
  for (const [element, link] of links) {
    if (link.kind === 'external') links.set(element, { ...link, text: visibleText(element) });
  }
  const codeBlocks = codeBlocksOf(fragment, languages);
  return { fragment, links, images, headings: topHeadings(fragment), codeBlocks };
}

/** A language is shown only when each block can be matched with its own. */
function codeBlocksOf(
  fragment: DocumentFragment,
  languages: readonly (string | null)[],
): RenderedCodeBlock[] {
  const blocks = Array.from(fragment.querySelectorAll('pre'));
  const matched = blocks.length === languages.length;
  return blocks.map((element, index) => ({
    element,
    language: matched ? languages[index] : null,
  }));
}

function topHeadings(fragment: DocumentFragment): RenderedHeading[] {
  const headings: RenderedHeading[] = [];
  for (const element of fragment.children) {
    const level = /^h([2-6])$/.exec(element.localName)?.[1];
    if (level === undefined) continue;
    const text = visibleText(element).replace(INVISIBLE_CHARS, '').trim();
    if (text !== '') {
      headings.push({ element: element as HTMLElement, level: Number(level), text });
    }
  }
  return headings;
}

/** Turns a sanitised `a` into an inert element with a known target, or removes it. */
function finishLink(
  anchor: HTMLAnchorElement,
  context: MarkdownContext,
  links: Map<Element, ResourceLink>,
): void {
  const articleId = anchor.getAttribute('data-hb-article');
  const href = anchor.getAttribute('href');
  anchor.removeAttribute('data-hb-article');
  anchor.removeAttribute('href');
  const empty =
    (anchor.textContent ?? '').replace(INVISIBLE_CHARS, '').trim() === '' &&
    anchor.querySelector('img') === null;

  // The internal marker wins over any address.
  if (articleId !== null) {
    if (!EXACT_UUID.test(articleId)) {
      unwrap(anchor);
      return;
    }
    const title = context.articleTitles?.get(articleId);
    if (context.articleTitles !== null && title === undefined) {
      anchor.replaceWith(
        missingText(anchor, context.missingArticle(empty ? '' : (anchor.textContent ?? ''))),
      );
      return;
    }
    if (title === undefined) {
      anchor.removeAttribute('title');
    } else {
      anchor.setAttribute('title', title);
      if (empty) anchor.textContent = title;
    }
    activate(anchor, { kind: 'article', id: articleId }, links);
    return;
  }

  const parsed = href === null ? null : parseWebUrl(href);
  if (parsed === null || !parsed.ok) {
    unwrap(anchor);
    return;
  }
  // The normalised address is what the tooltip shows (punycode visible) and what will be opened.
  anchor.setAttribute('title', parsed.url);
  if (empty) anchor.textContent = parsed.url;
  // The text is read once the images are resolved.
  activate(anchor, { kind: 'external', url: parsed.url, text: '' }, links);
}

function activate(anchor: Element, link: ResourceLink, links: Map<Element, ResourceLink>): void {
  anchor.setAttribute('role', 'link');
  anchor.setAttribute('tabindex', '0');
  links.set(anchor, link);
}

/** What the reader sees: the text, and the alt of each image that is kept. */
function visibleText(node: Node): string {
  if (node instanceof Element && node.localName === 'img') return node.getAttribute('alt') ?? '';
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  return Array.from(node.childNodes, visibleText).join('');
}

function unwrap(element: Element): void {
  element.replaceWith(...element.childNodes);
}

function missingText(replaced: Element, text: string): HTMLSpanElement {
  const span = replaced.ownerDocument.createElement('span');
  span.className = MISSING_CLASS;
  span.textContent = text;
  return span;
}
