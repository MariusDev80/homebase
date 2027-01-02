import { ApplicationInitStatus } from '@angular/core';
import {
  ComponentFixture,
  DeferBlockBehavior,
  DeferBlockState,
  TestBed,
} from '@angular/core/testing';
import { provideAppI18n } from '../../../core/i18n';
import { LinkTrust, RESOURCES_CONTEXT } from '../../../core/resources/link-trust';
import { ResourceStore } from '../../../core/resources/resource.store';
import { UrlOpener } from '../../../core/system';
import { FakeResourceLinkRepository } from '../../../core/testing/fake-resource-link.repository';
import {
  FakeResourceRepository,
  fakeResourceId,
} from '../../../core/testing/fake-resource.repository';
import { DataError } from '../../../data/data-error';
import type { ResourceImage } from '../../../data/resources';
import { RESOURCE_LINK_REPOSITORY, RESOURCE_REPOSITORY } from '../../../data/resources.tokens';
import { OPEN_ARM_DELAY_MS } from '../links/external-link-dialog.component';
import { renderMarkdown, type RenderedMarkdown } from './markdown-renderer';
import {
  ANNOUNCE_DELAY_MS,
  COPIED_LABEL_MS,
  COPY_FAILED_LABEL_MS,
  MarkdownViewComponent,
} from './markdown-view.component';

const TARGET = fakeResourceId(100);
const IMAGE_ID = fakeResourceId(200);
const IMAGE: ResourceImage = {
  id: IMAGE_ID,
  path: `images/${IMAGE_ID}.webp`,
  width: 10,
  height: 20,
  byteSize: 1,
};

describe('MarkdownViewComponent', () => {
  let repository: FakeResourceRepository;
  let linkRepository: FakeResourceLinkRepository;
  let fixture: ComponentFixture<MarkdownViewComponent>;
  let activated: string[];
  let renders: RenderedMarkdown[];
  let openUrl: ReturnType<typeof vi.spyOn>;
  let windowOpen: ReturnType<typeof vi.spyOn>;

  const host = () => fixture.nativeElement as HTMLElement;
  const content = () => host().querySelector('.hb-markdown') as HTMLElement;
  const anchor = () => content().querySelector('a') as HTMLAnchorElement;

  async function show(source: string, images: readonly ResourceImage[] = []) {
    fixture = TestBed.createComponent(MarkdownViewComponent);
    fixture.componentRef.setInput('source', source);
    fixture.componentRef.setInput('images', images);
    fixture.componentInstance.articleActivated.subscribe((id) => activated.push(id));
    fixture.componentInstance.rendered.subscribe((value) => renders.push(value));
    await fixture.whenStable();
  }

  const find = <T extends HTMLElement>(id: string) =>
    document.body.querySelector<T>(`[data-testid="${id}"]`);
  const text = (id: string) => find(id)?.textContent?.trim();
  const dialogs = () => document.body.querySelectorAll('.p-dialog');

  /** Lets the lookup, the deferred dialog and its first render happen. */
  async function settle(): Promise<void> {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
      await fixture.whenStable();
    }
  }

  async function activate(target: Element = anchor(), detail = 1): Promise<void> {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }));
    await settle();
  }

  async function warn(): Promise<void> {
    await activate();
    await vi.waitFor(() => expect(find('link-address')).not.toBeNull());
    await settle();
  }

  async function press(id: string): Promise<void> {
    find(id)!.click();
    await settle();
  }

  /** "Open" stays disabled for a moment after the dialog appears. */
  async function pressOpen(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, OPEN_ARM_DELAY_MS + 20));
    await settle();
    await press('link-open');
  }

  beforeEach(async () => {
    linkRepository = new FakeResourceLinkRepository();
    repository = new FakeResourceRepository();
    await repository.createArticle({ id: TARGET, title: 'Cible', categoryId: null });
    activated = [];
    renders = [];
    TestBed.configureTestingModule({
      imports: [MarkdownViewComponent],
      providers: [
        provideAppI18n(),
        { provide: RESOURCE_REPOSITORY, useValue: repository },
        { provide: RESOURCE_LINK_REPOSITORY, useValue: linkRepository },
      ],
    });
    await TestBed.compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    openUrl = vi.spyOn(TestBed.inject(UrlOpener), 'open').mockResolvedValue();
    windowOpen = vi.spyOn(window, 'open').mockReturnValue(null);
    document.body.innerHTML = '';
  });

  afterEach(() => {
    fixture?.destroy();
    vi.restoreAllMocks();
  });

  it('marks the paragraphs made of images only, which may be wider than the text', async () => {
    const image = `![i](images/${IMAGE_ID}.webp)`;
    await show(
      [
        image,
        `${image}\n${image}`,
        `[${image}](https://example.org)`,
        `voir ${image}`,
        'texte',
      ].join('\n\n'),
      [IMAGE],
    );
    const wide = [...content().querySelectorAll('p')].map((p) =>
      p.classList.contains('hb-markdown-wide'),
    );
    expect(wide).toEqual([true, true, true, false, false]);
  });

  it('renders into its .hb-markdown element and reports the insertion', async () => {
    await show(`# Titre\n\n![i](images/${IMAGE_ID}.webp)`, [IMAGE]);
    expect(host().classList).not.toContain('hb-markdown');
    expect(content().querySelector('h2')?.textContent).toBe('Titre');
    expect(renders.at(-1)?.images[0].element).toBe(host().querySelector('img'));
  });

  it('replaces the content when the source changes', async () => {
    await show('un');
    fixture.componentRef.setInput('source', 'deux');
    await fixture.whenStable();
    expect(content().textContent?.trim()).toBe('deux');
  });

  it('emits the article id once on click and on Enter, nothing on middle click', async () => {
    await show(`[**lien**](resources/${TARGET})`);
    (host().querySelector('strong') as HTMLElement).click();
    expect(activated).toEqual([TARGET]);

    anchor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(activated).toEqual([TARGET, TARGET]);

    anchor().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, repeat: true }),
    );
    anchor().dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true }));
    anchor().dispatchEvent(new MouseEvent('click', { button: 1, bubbles: true }));
    expect(activated).toHaveLength(2);
  });

  it('shows the current title for a link without text, and the image of a linked image', async () => {
    await show(`[](resources/${TARGET})\n\n[![i](images/${IMAGE_ID}.webp)](resources/${TARGET})`, [
      IMAGE,
    ]);
    const anchors = host().querySelectorAll('a');
    expect(anchors[0].textContent).toBe('Cible');
    expect(anchors[1].querySelector('img')).not.toBeNull();
    (anchors[1].querySelector('img') as HTMLElement).click();
    expect(activated).toEqual([TARGET]);
  });

  it('labels missing images and articles, without interpolating the user text', async () => {
    await show(
      `![{{ a }}](images/x.png) ![](images/x.png) [vieux](resources/${fakeResourceId(999)})`,
    );
    const texts = [...host().querySelectorAll('.hb-markdown-missing')].map((e) => e.textContent);
    expect(texts).toEqual([
      '{{ a }} (image introuvable)',
      'image introuvable',
      'vieux (article introuvable)',
    ]);
  });

  it('renders once more when the titles arrive, then never for a change of the list', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const list = repository.listArticles.bind(repository);
    vi.spyOn(repository, 'listArticles').mockImplementation(async () => {
      await gate;
      return list();
    });
    await show(`[](resources/${TARGET})`);
    expect(renders).toHaveLength(1);

    release();
    await vi.waitFor(() => expect(renders).toHaveLength(2));
    expect(anchor().textContent).toBe('Cible');

    const node = anchor();
    const store = TestBed.inject(ResourceStore);
    await store.updateArticle(TARGET, {
      title: 'Nouveau',
      body: '',
      categoryId: null,
      tags: [],
    });
    await store.createArticle({ id: fakeResourceId(101), title: 'Autre', categoryId: null });
    await fixture.whenStable();
    expect(renders).toHaveLength(2);
    expect(anchor()).toBe(node);
  });

  it('shows the source as text when it cannot be rendered', async () => {
    await show('avant');
    const source = '>'.repeat(99_000) + '<img src=x onerror=alert(1)>';
    // Makes sure that this input does take the fallback.
    expect(() =>
      renderMarkdown(source, {
        images: [],
        articleTitles: null,
        missingImage: String,
        missingArticle: String,
      }),
    ).toThrow();
    fixture.componentRef.setInput('source', source);
    await fixture.whenStable();
    expect(content().textContent).toBe(source);
    expect(content().children).toHaveLength(0);
  });

  it('shows the source as text past the parsing deadline', async () => {
    await show('avant');
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 100));
    const source = '*a '.repeat(50) + ' a*'.repeat(50);
    fixture.componentRef.setInput('source', source);
    await fixture.whenStable();
    expect(content().textContent).toBe(source);
    expect(content().children).toHaveLength(0);
  });

  describe('code blocks', () => {
    const SOURCE = '~~~js\nx\n~~~';
    let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

    const buttons = () => [...content().querySelectorAll<HTMLButtonElement>('button')];
    const button = () => buttons()[0];
    /** Name, once checked that the tooltip says the same and that there is no visible text. */
    const nameOf = (b: HTMLButtonElement) => {
      expect(b.title).toBe(b.getAttribute('aria-label'));
      expect(b.textContent).toBe('');
      return b.title;
    };
    const icon = () => button().querySelector('i[aria-hidden="true"]')?.className;
    const announced = () => {
      fixture.detectChanges();
      return text('code-copy-status');
    };
    const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

    function setClipboard(value: unknown): void {
      Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
    }

    /** Each copy waits to be answered. */
    function holdWrites() {
      const held: { resolve: () => void; reject: () => void }[] = [];
      writeText.mockImplementation(
        () => new Promise<void>((resolve, reject) => held.push({ resolve, reject })),
      );
      return held;
    }

    beforeEach(() => {
      writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue();
      setClipboard({ writeText });
    });

    afterEach(() => {
      // Spies on the fake timers go first, or they would be put back after them.
      vi.restoreAllMocks();
      vi.useRealTimers();
      delete (navigator as unknown as Record<string, unknown>)['clipboard'];
    });

    it('gives each block a bar, its language if any and one button', async () => {
      await show('~~~js\na\n~~~\n\n- item\n\n  ~~~\n  b\n  ~~~');
      const frames = [...content().querySelectorAll('.hb-code-block')];
      expect(frames).toHaveLength(2);
      expect(frames[1].parentElement?.localName).toBe('li');
      for (const frame of frames) {
        expect([...frame.children].map((child) => child.localName)).toEqual(['div', 'pre']);
        expect(frame.querySelectorAll('button[type="button"]')).toHaveLength(1);
      }
      expect(frames[0].querySelector('.hb-code-language')?.textContent).toBe('js');
      expect(frames[1].querySelector('.hb-code-language')).toBeNull();
      expect(buttons().map(nameOf)).toEqual(['Copier le code', 'Copier le code']);
      expect(icon()).toBe('pi pi-clipboard');
      buttons()[1].click();
      expect(writeText).toHaveBeenCalledExactlyOnceWith('b');
    });

    it('inserts a hostile language as text', async () => {
      await show('~~~<img/src=x/onerror=alert(1)>\na\n~~~');
      expect(content().querySelector('img')).toBeNull();
      expect(content().querySelector('.hb-code-language')?.textContent).toBe(
        '<img/src=x/onerror=alert(1)>',
      );
    });

    it('makes no button out of the markup written in an article', async () => {
      await show('<div class="hb-code-bar"><button>Copier</button></div>');
      expect(content().querySelector('button, .hb-code-block, .hb-code-bar')).toBeNull();
      expect(content().textContent).toContain('<button>Copier</button>');
    });

    it('copies the exact text, says so, then puts the label back', async () => {
      await show('~~~js\n\n\tif (a < b && c) "é";\n\n~~~');
      vi.useFakeTimers();
      button().focus();
      button().click();
      expect(writeText).toHaveBeenCalledExactlyOnceWith('\n\tif (a < b && c) "é";\n');
      await wait(ANNOUNCE_DELAY_MS);
      expect(nameOf(button())).toBe('Copié');
      expect(announced()).toBe('Code copié');
      expect(icon()).toBe('pi pi-check text-success');
      expect(document.activeElement).toBe(button());
      await wait(COPIED_LABEL_MS);
      expect(nameOf(button())).toBe('Copier le code');
      expect(icon()).toBe('pi pi-clipboard');

      // Emptied first: the same message is announced again.
      button().click();
      await wait();
      expect(announced()).toBe('');
      await wait(ANNOUNCE_DELAY_MS);
      expect(announced()).toBe('Code copié');
    });

    it.each(['refused', 'missing'])('says that the copy failed when it is %s', async (how) => {
      if (how === 'refused') writeText.mockRejectedValue(new Error('denied'));
      else setClipboard(undefined);
      await show(SOURCE);
      vi.useFakeTimers();
      button().click();
      await wait(ANNOUNCE_DELAY_MS);
      expect(nameOf(button())).toBe('Échec de la copie');
      expect(icon()).toBe('pi pi-exclamation-triangle text-danger');
      expect(announced()).toBe('Impossible de copier le code');
      await wait(COPY_FAILED_LABEL_MS - ANNOUNCE_DELAY_MS - 1);
      expect(nameOf(button())).toBe('Échec de la copie');
      await wait(1);
      expect(nameOf(button())).toBe('Copier le code');
    });

    it('ignores the answer to a copy that a second click replaced', async () => {
      const held = holdWrites();
      await show(SOURCE);
      vi.useFakeTimers();
      button().click();
      button().click();
      expect(held).toHaveLength(2);
      held[1].resolve();
      await wait();
      held[0].reject();
      await wait(ANNOUNCE_DELAY_MS);
      expect(nameOf(button())).toBe('Copié');
      expect(announced()).toBe('Code copié');
    });

    it('ignores a copy answered after a new rendering', async () => {
      const held = holdWrites();
      await show(SOURCE);
      button().click();
      fixture.componentRef.setInput('source', '~~~\ny\n~~~');
      await fixture.whenStable();
      vi.useFakeTimers();
      held[0].resolve();
      await wait(ANNOUNCE_DELAY_MS);
      expect(nameOf(button())).toBe('Copier le code');
      expect(announced()).toBe('');
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each(['rendering', 'destruction'])('cancels its timers at a new %s', async (how) => {
      await show(SOURCE);
      vi.useFakeTimers();
      const clear = vi.spyOn(globalThis, 'clearTimeout');
      const set = vi.spyOn(globalThis, 'setTimeout');
      button().click();
      await wait();
      const old = button();
      const timers = set.mock.results.map((result) => result.value);
      expect(timers.length).toBeGreaterThanOrEqual(2);
      if (how === 'destruction') fixture.destroy();
      else {
        fixture.componentRef.setInput('source', 'autre');
        fixture.detectChanges();
      }
      for (const timer of timers.slice(0, 2)) expect(clear).toHaveBeenCalledWith(timer);
      await wait(COPY_FAILED_LABEL_MS);
      expect(nameOf(old)).toBe('Copié');
    });
  });

  describe('external links', () => {
    const URL_A = 'https://a.example/page?x=1#b';
    const SOURCE = `[un lien](${URL_A})`;

    function expectNothingOpened(): void {
      expect(openUrl).not.toHaveBeenCalled();
      expect(windowOpen).not.toHaveBeenCalled();
    }

    const click = (detail = 1) =>
      anchor().dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
    const enter = (repeat = false) =>
      anchor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, repeat }));

    /** Holds the reading of the stored choices. */
    function gateLookup() {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const list = linkRepository.list.bind(linkRepository);
      const spy = vi.spyOn(linkRepository, 'list').mockImplementation(async () => {
        await gate;
        return list();
      });
      return { spy, release: () => release() };
    }

    it('opens a trusted link without a dialog, on click and on Enter', async () => {
      await linkRepository.set(URL_A, 'trusted');
      await show(SOURCE);
      await activate();
      expect(openUrl).toHaveBeenCalledExactlyOnceWith(RESOURCES_CONTEXT, URL_A);
      enter();
      await settle();
      expect(openUrl).toHaveBeenCalledTimes(2);
      expect(dialogs()).toHaveLength(0);
      expect(windowOpen).not.toHaveBeenCalled();
      expect(anchor().hasAttribute('href')).toBe(false);
    });

    it('says that a trusted link could not be opened, until the next attempt', async () => {
      await linkRepository.set(URL_A, 'trusted');
      await show(SOURCE);
      openUrl.mockRejectedValueOnce(new Error('no browser'));
      await activate();
      expect(text('link-open-failed')).toBe("Impossible d'ouvrir le lien");
      expect(content().querySelector('[data-testid="link-open-failed"]')).toBeNull();
      await activate();
      expect(find('link-open-failed')).toBeNull();
      expect(openUrl).toHaveBeenCalledTimes(2);
    });

    it.each(['click', 'Enter'])('warns about an unknown link on %s', async (how) => {
      await show(SOURCE);
      if (how === 'click') click();
      else enter();
      await vi.waitFor(() => expect(find('link-address')).not.toBeNull());
      expect(dialogs()).toHaveLength(1);
      expect(find('link-open')).not.toBeNull();
      expect(find('link-unreadable')).toBeNull();
      expect(dialogs()[0].closest('.hb-markdown')).toBeNull();
      expectNothingOpened();
    });

    it('never opens a blocked link directly; a change of mind without the box keeps it', async () => {
      await linkRepository.set(URL_A, 'blocked');
      await show(SOURCE);
      await warn();
      expect(find('link-change-mind')).not.toBeNull();
      expect(find('link-open')).toBeNull();
      expectNothingOpened();
      await press('link-change-mind');
      await pressOpen();
      expect(openUrl).toHaveBeenCalledExactlyOnceWith(RESOURCES_CONTEXT, URL_A);
      expect(linkRepository.items.map((item) => item.choice)).toEqual(['blocked']);
      await warn();
      expect(find('link-change-mind')).not.toBeNull();
    });

    it('trusts a blocked link after a change of mind with the box checked', async () => {
      await linkRepository.set(URL_A, 'blocked');
      await show(SOURCE);
      await warn();
      await press('link-change-mind');
      await press('link-remember');
      await pressOpen();
      expect(linkRepository.items.map((item) => item.choice)).toEqual(['trusted']);
      await activate();
      expect(dialogs()).toHaveLength(0);
      expect(openUrl).toHaveBeenCalledTimes(2);
    });

    it('warns when the choices are unreadable, and reads them again at the next click', async () => {
      await linkRepository.set(URL_A, 'trusted');
      await show(SOURCE);
      linkRepository.failNext(new DataError('unavailable', 'restore pending'));
      await warn();
      expect(text('link-unreadable')).toContain('illisibles');
      expectNothingOpened();
      await press('link-cancel');
      await activate();
      expect(dialogs()).toHaveLength(0);
      expect(openUrl).toHaveBeenCalledExactlyOnceWith(RESOURCES_CONTEXT, URL_A);
    });

    it.each([
      // X29: the first "a" is cyrillic.
      ['[x](https://\u0430pple.example/)', 'https://xn--pple-43d.example/', 'x'],
      // X30
      [
        '[https://banque.example/](https://evil.example/)',
        'https://evil.example/',
        'https://banque.example/',
      ],
      // X31
      ['[x](https://evil.example\\@banque.example/)', null, 'x'],
      [
        '[x](https://banque.example.evil.example/#banque.example)',
        'https://banque.example.evil.example/#banque.example',
        'x',
      ],
      // X32
      ['[a\u202Eb\u200Bc](https://evil.example/)', 'https://evil.example/', 'abc'],
    ])('opens exactly the address shown for %s', async (source, expected, linkText) => {
      await show(source);
      // `marked` may refuse a form: then there is no link at all.
      if (anchor() === null) {
        expect(expected).toBeNull();
        return;
      }
      await warn();
      const shown = text('link-address')!;
      if (expected !== null) expect(shown).toBe(expected);
      else expect(new URL(shown).host).toBe('evil.example');
      expect(text('link-host')).toBe(new URL(shown).host);
      expect(text('link-text')).toBe(linkText);
      await pressOpen();
      expect(openUrl).toHaveBeenCalledExactlyOnceWith(RESOURCES_CONTEXT, shown);
    });

    it('gives the focus back to the link', async () => {
      await show(`[**gras**](${URL_A})`);
      await activate(content().querySelector('strong')!);
      await vi.waitFor(() => expect(document.activeElement).toBe(find('link-cancel')));
      await press('link-cancel');
      expect(dialogs()).toHaveLength(0);
      expect(document.activeElement).toBe(anchor());
    });

    it('looks up once and shows one dialog for repeated activations', async () => {
      await show(SOURCE);
      const lookups = vi.spyOn(TestBed.inject(LinkTrust), 'lookup');
      const gate = gateLookup();
      click(1);
      click(2);
      click(1);
      enter(true);
      enter();
      expect(lookups).toHaveBeenCalledOnce();
      gate.release();
      await vi.waitFor(() => expect(find('link-address')).not.toBeNull());
      await activate();
      expect(lookups).toHaveBeenCalledOnce();
      expect(dialogs()).toHaveLength(1);
    });

    it('opens a trusted link once for two quick clicks and for a double click', async () => {
      await linkRepository.set(URL_A, 'trusted');
      await show(SOURCE);
      click();
      click();
      await settle();
      expect(openUrl).toHaveBeenCalledOnce();
      // The second click of a double click, after the opening is over.
      await activate(anchor(), 2);
      expect(openUrl).toHaveBeenCalledOnce();
    });

    it('does nothing on a middle click', async () => {
      await linkRepository.set(URL_A, 'trusted');
      await show(SOURCE);
      const lookups = vi.spyOn(TestBed.inject(LinkTrust), 'lookup');
      anchor().dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true }));
      anchor().dispatchEvent(new MouseEvent('click', { button: 1, bubbles: true }));
      await settle();
      expect(lookups).not.toHaveBeenCalled();
      expectNothingOpened();
    });

    it.each(['trusted', 'blocked'] as const)(
      'drops a %s lookup when the content changes, then handles the new link',
      async (choice) => {
        await linkRepository.set(URL_A, choice);
        await show(SOURCE);
        const gate = gateLookup();
        click();
        fixture.componentRef.setInput('source', '[autre](https://b.example/)');
        await fixture.whenStable();
        click();
        gate.release();
        await vi.waitFor(() => expect(find('link-address')).not.toBeNull());
        await settle();
        expect(dialogs()).toHaveLength(1);
        expect(text('link-address')).toBe('https://b.example/');
        expectNothingOpened();
      },
    );

    it.each(['trusted', 'blocked'] as const)(
      'drops a %s lookup when the view is destroyed',
      async (choice) => {
        await linkRepository.set(URL_A, choice);
        await show(SOURCE);
        const gate = gateLookup();
        click();
        await vi.waitFor(() => expect(gate.spy).toHaveBeenCalled());
        fixture.destroy();
        gate.release();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(dialogs()).toHaveLength(0);
        expectNothingOpened();
      },
    );

    it('withdraws the dialog when the content changes under it', async () => {
      await show(SOURCE);
      await warn();
      fixture.componentRef.setInput('source', 'autre');
      await settle();
      expect(dialogs()).toHaveLength(0);
      expect(document.body.querySelector('.p-dialog-mask')).toBeNull();
      expect(content().textContent?.trim()).toBe('autre');
      expectNothingOpened();
    });

    it('says that the dialog could not be loaded, opens nothing and takes the next click', async () => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        deferBlockBehavior: DeferBlockBehavior.Manual,
        imports: [MarkdownViewComponent],
        providers: [
          provideAppI18n(),
          { provide: RESOURCE_REPOSITORY, useValue: repository },
          { provide: RESOURCE_LINK_REPOSITORY, useValue: linkRepository },
        ],
      });
      await TestBed.compileComponents();
      await TestBed.inject(ApplicationInitStatus).donePromise;
      openUrl = vi.spyOn(TestBed.inject(UrlOpener), 'open').mockResolvedValue();
      await show(SOURCE);
      const lookups = vi.spyOn(TestBed.inject(LinkTrust), 'lookup');
      for (const attempt of [1, 2]) {
        await activate();
        expect(lookups).toHaveBeenCalledTimes(attempt);
        const [block] = await fixture.getDeferBlocks();
        await block.render(DeferBlockState.Error);
        await settle();
        expect(text('link-open-failed')).toBe("Impossible d'ouvrir le lien");
        expectNothingOpened();
      }
    });
  });
});
