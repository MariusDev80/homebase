import { ApplicationInitStatus, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { DataError, SETTINGS_REPOSITORY, type DataErrorKind } from '../../../data';
import type { ResourceImage } from '../../../data/resources';
import { RESOURCE_REPOSITORY } from '../../../data/resources.tokens';
import { provideAppI18n } from '../../../core/i18n';
import {
  FakeResourceRepository,
  fakeResourceId,
} from '../../../core/testing/fake-resource.repository';
import { FakeSettingsRepository } from '../../../core/testing/fake-settings.repository';
import { SYSTEM_TIME_ZONE_READER } from '../../../core/time';
import { MarkdownViewComponent } from '../markdown/markdown-view.component';
import { RESOURCE_ROUTES } from '../resources.routes';
import { ArticleImages } from './article-images';
import { CanvasImageNormalizer } from './canvas-image-normalizer';
import { IMAGE_DOM, type ImageDom } from './image-dom';
import { ImageImportError } from './image-normalizer';

const A = fakeResourceId(101);
const B = fakeResourceId(102);

describe('article images', () => {
  let repository: FakeResourceRepository;
  let harness: RouterTestingHarness;
  let el: HTMLElement;
  let main: HTMLElement;
  let created: { url: string; type: string }[];
  let revoked: string[];
  const normalize = vi.fn<(file: Blob) => Promise<Uint8Array>>();

  const dom: ImageDom = {
    createObjectUrl: (blob) => {
      const url = `blob:test/${created.length + 1}`;
      created.push({ url, type: blob.type });
      return url;
    },
    revokeObjectUrl: (url) => void revoked.push(url),
    createImage: () => document.createElement('img'),
    createCanvas: () => document.createElement('canvas'),
  };

  const query = <T extends Element = HTMLElement>(selector: string): T | null =>
    el.querySelector<T>(selector);
  const find = <T extends HTMLElement = HTMLElement>(testId: string): T | null =>
    query<T>(`[data-testid="${testId}"]`);
  const one = <T extends HTMLElement = HTMLElement>(testId: string): T => {
    const found = find<T>(testId);
    if (!found) throw new Error(`missing ${testId}`);
    return found;
  };
  const area = () => query<HTMLTextAreaElement>('#article-body') as HTMLTextAreaElement;
  const images = () => [...el.querySelectorAll<HTMLImageElement>('.hb-markdown img')];
  const stored = (id: string) => repository.articles.find((a) => a.id === id);
  /** The addresses that exist now. */
  const alive = () => created.map((c) => c.url).filter((url) => !revoked.includes(url));
  const file = (name: string) => new File(['x'], name, { type: 'image/png' });

  async function flush(): Promise<void> {
    for (let i = 0; i < 4; i++) {
      harness.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    }
  }

  async function navigate(path: string): Promise<void> {
    await TestBed.inject(Router).navigateByUrl(path);
    await flush();
  }

  async function render(path: string): Promise<void> {
    await TestBed.inject(ApplicationInitStatus).donePromise;
    harness = await RouterTestingHarness.create(path);
    el = harness.fixture.nativeElement as HTMLElement;
    main = document.createElement('main');
    main.appendChild(el);
    document.body.appendChild(main);
    await flush();
  }

  async function choose(...files: File[]): Promise<void> {
    const input = one<HTMLInputElement>('image-input');
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    input.dispatchEvent(new Event('change'));
    await flush();
  }

  async function paste(types: string[], files: File[]): Promise<Event> {
    const event = new Event('paste', { cancelable: true });
    const items = files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f }));
    Object.defineProperty(event, 'clipboardData', { value: { types, items } });
    area().dispatchEvent(event);
    await flush();
    return event;
  }

  function type(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    harness.detectChanges();
  }

  /**
   * A refused departure shows "Quitter sans enregistrer", the only one that does not wait for the
   * images being added.
   */
  async function blockedDeparture(path: string): Promise<() => Promise<void>> {
    vi.spyOn(repository, 'updateArticle').mockRejectedValue(new Error('disk'));
    type(area(), 'x');
    await navigate(path);
    return async () => {
      one('editor-blocked-leave').click();
      await flush();
    };
  }

  /** Replaces a repository method by one that waits to be released. */
  function hold(method: 'addImage' | 'readImage') {
    const original = repository[method].bind(repository) as (...args: unknown[]) => Promise<never>;
    const held: (() => void)[] = [];
    vi.spyOn(repository, method as 'readImage').mockImplementation(
      ((...args: unknown[]) =>
        new Promise<never>((resolve, reject) => {
          held.push(() => void original(...args).then(resolve, reject));
        })) as never,
    );
    return held;
  }

  /** Gives an article images, and a body that cites them. */
  async function withImages(id: string, extensions: ('webp' | 'gif')[]): Promise<void> {
    for (const extension of extensions) {
      const image = await repository.addImage(id, new Uint8Array([1, 2, 3]));
      const path = `images/${image.id}.${extension}`;
      repository.articles = repository.articles.map((a) =>
        a.id === id
          ? {
              ...a,
              body: `${a.body}![photo](${path})`,
              images: a.images.map((i) => (i.id === image.id ? { ...i, path } : i)),
            }
          : a,
      );
    }
  }

  beforeEach(async () => {
    created = [];
    revoked = [];
    normalize.mockReset().mockResolvedValue(new Uint8Array([9]));
    repository = new FakeResourceRepository();
    await repository.createArticle({ id: A, title: 'Alpha', categoryId: null });
    await repository.createArticle({ id: B, title: 'Bravo', categoryId: null });
    TestBed.configureTestingModule({
      providers: [
        provideAppI18n(),
        provideRouter([
          { path: 'resources', children: RESOURCE_ROUTES },
          { path: '**', children: [] },
        ]),
        { provide: RESOURCE_REPOSITORY, useValue: repository },
        { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
        { provide: SYSTEM_TIME_ZONE_READER, useValue: () => 'Europe/Paris' },
        { provide: IMAGE_DOM, useValue: dom },
        { provide: CanvasImageNormalizer, useValue: { normalize } },
      ],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    main?.remove();
  });

  describe('adding in the editor', () => {
    const edit = () => render(`/resources/${A}/edit`);
    const cited = () => stored(A)!.images.map((i) => `![](${i.path})`);
    const save = async () => {
      area().dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      await flush();
    };

    it('adds the chosen files one after the other, with their escaped names', async () => {
      await edit();
      expect(one<HTMLInputElement>('image-input').accept).toBe(
        'image/png,image/jpeg,image/webp,image/gif,image/avif',
      );
      type(area(), 'ab');
      area().setSelectionRange(1, 1);
      await choose(file('mon_[1].png'), file('deux.tar.jpg'));
      const [first, second] = stored(A)!.images;
      expect(area().value).toBe(`a![mon\\_\\[1\\]](${first!.path})![deux.tar](${second!.path})b`);
      await save();
      expect(stored(A)!.body).toBe(area().value);
      expect(document.activeElement).toBe(area());
    });

    it('shows the added image in the preview', async () => {
      await edit();
      await choose(file('a.png'));
      one('tab-preview').click();
      await flush();
      expect(images().map((i) => i.getAttribute('src'))).toEqual(alive());
      expect(alive()).toHaveLength(1);
      one('tab-write').click();
      await flush();
      expect(alive()).toEqual([]);
      expect(revoked).toHaveLength(created.length);
    });

    it('adds a pasted image, with an empty alt', async () => {
      await edit();
      const event = await paste(['Files'], [file('image.png')]);
      expect(event.defaultPrevented).toBe(true);
      expect(area().value).toBe(cited()[0]);
    });

    it('leaves a paste with text, or without image, to the browser', async () => {
      await edit();
      expect((await paste(['text/plain', 'Files'], [file('a.png')])).defaultPrevented).toBe(false);
      expect((await paste(['text/html'], [])).defaultPrevented).toBe(false);
      expect(normalize).not.toHaveBeenCalled();
      expect(area().value).toBe('');
    });

    it('names the files that failed, and goes on with the next ones', async () => {
      await edit();
      const denied = (kind: DataErrorKind) => new DataError(kind, 'failed');
      for (const kind of ['unsupported', 'unreadable', 'too_large'] as const) {
        normalize.mockRejectedValueOnce(new ImageImportError(kind));
      }
      const add = vi.spyOn(repository, 'addImage');
      for (const kind of ['forbidden', 'storage', 'unavailable', 'not_found'] as const) {
        add.mockRejectedValueOnce(denied(kind));
      }
      await choose(...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => file(`f${n}.png`)));
      const lines = [...one('image-errors').querySelectorAll('li')].map((li) =>
        li.textContent!.replace(/\s+/g, ' ').trim(),
      );
      expect(lines).toHaveLength(7);
      [
        'format non accepté',
        'image illisible',
        'trop lourde',
        'limite',
        'disque plein',
        'hors Homebase',
        "n'existe plus",
      ].forEach((text, i) => {
        expect(lines[i]).toContain(`f${i + 1}.png :`);
        expect(lines[i]).toContain(text);
      });
      expect(area().value).toContain('![f8](images/');
      normalize.mockClear();
      await choose(file('ok.png'));
      expect(find('image-errors')).toBeNull();
    });

    it('announces the addition without taking the focus or blocking the typing', async () => {
      await edit();
      const held = hold('addImage');
      await choose(file('a.png'));
      expect(one('image-adding').getAttribute('role')).toBe('status');
      expect(one('image-adding').textContent).toContain('Ajout');
      const title = query<HTMLInputElement>('#article-title')!;
      title.focus();
      type(area(), 'tapé');
      held[0]!();
      await flush();
      expect(document.activeElement).toBe(title);
      expect(area().value).toMatch(/^tapé!\[a\]\(images\//);
      expect(one('image-adding').textContent!.trim()).toBe('');
    });

    it('does not overwrite what was selected during the addition', async () => {
      await edit();
      const held = hold('addImage');
      await choose(file('a.png'));
      type(area(), 'important');
      area().setSelectionRange(0, 9);
      held[0]!();
      await flush();
      expect(area().value).toMatch(/^important!\[a\]/);
    });

    it('inserts while the preview is shown, and displays the image there', async () => {
      await edit();
      const held = hold('addImage');
      await choose(file('a.png'));
      one('tab-preview').click();
      await flush();
      expect(one('image-adding').textContent).toContain('Ajout');
      held[0]!();
      await flush();
      expect(area().value).toContain('![a](images/');
      expect(images().map((i) => i.getAttribute('src'))).toEqual(alive());
      expect(alive()).toHaveLength(1);
    });

    it('inserts nothing once the page is left', async () => {
      await edit();
      const held = hold('addImage');
      const leave = await blockedDeparture('/resources');
      await choose(file('a.png'), file('b.png'));
      await leave();
      held[0]!();
      await flush();
      expect(stored(A)!.body).toBe('');
      expect(held).toHaveLength(1);
      expect(normalize).toHaveBeenCalledTimes(1);
    });

    it('sends nothing to another article', async () => {
      await edit();
      let ready!: (bytes: Uint8Array) => void;
      normalize.mockReturnValueOnce(new Promise((resolve) => (ready = resolve)));
      const add = vi.spyOn(repository, 'addImage');
      const leave = await blockedDeparture(`/resources/${B}/edit`);
      await choose(file('a.png'));
      await leave();
      ready(new Uint8Array([1]));
      await flush();
      expect(add).not.toHaveBeenCalled();
      expect(area().value).toBe('');
      expect(one('image-adding').textContent!.trim()).toBe('');
    });
  });

  describe('side by side editor', () => {
    afterEach(() => {
      delete (document.defaultView as unknown as Record<string, unknown>)['matchMedia'];
    });

    it('does not read again an image shown twice, and leaves no address', async () => {
      Object.defineProperty(document.defaultView, 'matchMedia', {
        configurable: true,
        value: () => ({
          matches: true,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }),
      });
      await withImages(A, ['webp']);
      const body = stored(A)!.body;
      repository.articles = repository.articles.map((a) =>
        a.id === A ? { ...a, body: `${body} ${body}` } : a,
      );
      const read = vi.spyOn(repository, 'readImage');
      await render(`/resources/${A}/edit`);
      const shown = images().map((i) => i.getAttribute('src'));
      expect(new Set(shown).size).toBe(2);
      const reads = read.mock.calls.length;
      type(area(), `${area().value} suite`);
      await new Promise((resolve) => setTimeout(resolve, 400));
      await flush();
      expect(query('.hb-markdown')!.textContent).toContain('suite');
      expect(new Set(images().map((i) => i.getAttribute('src')))).toEqual(new Set(shown));
      expect(read).toHaveBeenCalledTimes(reads);
      expect(alive()).toHaveLength(2);
      await navigate('/resources');
      expect(alive()).toEqual([]);
    });
  });

  describe('reading page', () => {
    it('watches the images against the scrolling <main> of the page', async () => {
      const roots: unknown[] = [];
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          constructor(_callback: unknown, init: IntersectionObserverInit) {
            roots.push(init.root);
          }
          observe = () => undefined;
          unobserve = () => undefined;
          disconnect = () => undefined;
        },
      );
      await withImages(A, ['webp']);
      // The page is in <main> before the article is shown.
      await render('/resources');
      await navigate(`/resources/${A}`);
      expect(roots.at(-1)).toBe(main);
    });

    it('gives each image an address of the type of its path, revoked when leaving', async () => {
      await withImages(A, ['webp', 'gif']);
      await render(`/resources/${A}`);
      expect(created.map((c) => c.type)).toEqual(['image/webp', 'image/gif']);
      expect(images().map((i) => i.getAttribute('src'))).toEqual(alive());
      await navigate('/resources');
      expect(revoked).toEqual(created.map((c) => c.url));
    });

    it('revokes the former addresses on another article', async () => {
      await withImages(A, ['webp']);
      await withImages(B, ['webp']);
      await render(`/resources/${A}`);
      await navigate(`/resources/${B}`);
      expect(created).toHaveLength(2);
      expect(revoked).toEqual([created[0]!.url]);
    });

    it('creates nothing for a read that ends after the article is left', async () => {
      await withImages(A, ['webp']);
      const held = hold('readImage');
      await render(`/resources/${A}`);
      await navigate(`/resources/${B}`);
      held[0]!();
      await flush();
      expect(created).toEqual([]);
    });

    it('creates nothing for a read that ends after the view is destroyed', async () => {
      await withImages(A, ['webp']);
      const held = hold('readImage');
      await render(`/resources/${A}`);
      await navigate('/resources');
      held[0]!();
      await flush();
      expect(created).toEqual([]);
    });

    it('shows a frame with the alt, as text, when the image cannot be read or decoded', async () => {
      await withImages(A, ['webp', 'webp']);
      repository.imageBytes.delete(stored(A)!.images[0]!.id);
      await render(`/resources/${A}`);
      expect(images()).toHaveLength(1);
      images()[0]!.dispatchEvent(new Event('error'));
      await flush();
      expect(images()).toHaveLength(0);
      expect(alive()).toEqual([]);
      const frames = [...el.querySelectorAll('.hb-markdown-missing')];
      expect(frames.map((f) => f.textContent)).toEqual([
        'photo (image introuvable)',
        'photo (image introuvable)',
      ]);
    });
  });

  describe('view', () => {
    @Component({
      imports: [MarkdownViewComponent, ArticleImages],
      template: `<app-markdown-view
        appArticleImages
        #articleImages="articleImages"
        [source]="source()"
        [images]="list"
        (rendered)="articleImages.show($event)"
      />`,
    })
    class Host {
      list: ResourceImage[] = [];
      readonly source = signal('');
    }

    async function host() {
      const image = await repository.addImage(A, new Uint8Array([1]));
      await TestBed.inject(ApplicationInitStatus).donePromise;
      const fixture = TestBed.createComponent(Host);
      fixture.componentInstance.list = [image];
      fixture.componentInstance.source.set(`![a](${image.path})`);
      const settle = async () => {
        for (let i = 0; i < 3; i++) {
          fixture.detectChanges();
          await new Promise((resolve) => setTimeout(resolve));
        }
      };
      await settle();
      return { fixture, settle, image };
    }

    // The view may render once more when the article titles arrive: only the live addresses count.
    it('keeps the address of an image still cited, and revokes it otherwise', async () => {
      const { fixture, settle, image } = await host();
      const [former] = alive();
      const read = vi.spyOn(repository, 'readImage');
      fixture.componentInstance.source.set(`encore ![a](${image.path})`);
      await settle();
      expect(alive()).toEqual([former]);
      expect(fixture.nativeElement.querySelector('img').getAttribute('src')).toBe(former);
      expect(read).not.toHaveBeenCalled();
      fixture.componentInstance.source.set('sans image');
      await settle();
      expect(revoked).toContain(former);
      expect(alive()).toEqual([]);
    });

    it('gives each element of a repeated image its own address', async () => {
      const { fixture, settle, image } = await host();
      const sources = () =>
        [...fixture.nativeElement.querySelectorAll('img')].map((i: Element) =>
          i.getAttribute('src'),
        );
      const cited = `![a](${image.path})`;
      fixture.componentInstance.source.set(`${cited} ${cited}`);
      await settle();
      const two = alive();
      expect(two).toHaveLength(2);
      expect(new Set(sources())).toEqual(new Set(two));
      const read = vi.spyOn(repository, 'readImage');
      fixture.componentInstance.source.set(`${cited} texte ${cited}`);
      await settle();
      expect(alive()).toEqual(two);
      expect(read).not.toHaveBeenCalled();
      fixture.componentInstance.source.set(cited);
      await settle();
      expect(alive()).toHaveLength(1);
      expect(sources()).toEqual(alive());
      fixture.destroy();
      expect(alive()).toEqual([]);
    });

    it('creates one address when a rendering overtakes a read', async () => {
      const held = hold('readImage');
      const { fixture, settle, image } = await host();
      fixture.componentInstance.source.set(`encore ![a](${image.path})`);
      await settle();
      expect(held.length).toBeGreaterThan(1);
      for (const release of held) release();
      await settle();
      expect(created).toHaveLength(1);
      expect([fixture.nativeElement.querySelector('img').getAttribute('src')]).toEqual(alive());
    });

    it('revokes when the view falls back to plain text, which emits nothing', async () => {
      const { fixture, settle } = await host();
      expect(alive()).toHaveLength(1);
      const before = created.length;
      fixture.componentInstance.source.set('>'.repeat(99_000));
      await settle();
      expect(fixture.nativeElement.querySelector('img')).toBeNull();
      expect(created).toHaveLength(before);
      expect(alive()).toEqual([]);
    });

    it('reads an image only when it comes near the screen', async () => {
      let notify!: (seen: Partial<IntersectionObserverEntry>[]) => void;
      let options: IntersectionObserverInit | undefined;
      let observed: Element[] = [];
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          constructor(callback: (seen: unknown[]) => void, init: IntersectionObserverInit) {
            notify = callback;
            options = init;
          }
          observe = (element: Element) => void observed.push(element);
          unobserve = (element: Element) => {
            observed = observed.filter((other) => other !== element);
          };
          disconnect = () => (observed = []);
        },
      );
      const read = vi.spyOn(repository, 'readImage');
      const { settle } = await host();
      expect(options?.rootMargin).toBe('600px');
      expect(observed).toHaveLength(1);
      const target = observed[0]!;
      notify([{ isIntersecting: false, target }]);
      expect(read).not.toHaveBeenCalled();
      notify([{ isIntersecting: true, target }]);
      await settle();
      expect(read).toHaveBeenCalledTimes(1);
      expect(observed).toEqual([]);
      expect([target.getAttribute('src')]).toEqual(alive());
    });
  });
});
