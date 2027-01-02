import { Location } from '@angular/common';
import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { DataError, SETTINGS_REPOSITORY } from '../../data';
import { RESOURCE_REPOSITORY } from '../../data/resources.tokens';
import { provideAppI18n } from '../../core/i18n';
import {
  FakeResourceRepository,
  fakeResourceId,
} from '../../core/testing/fake-resource.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { SYSTEM_TIME_ZONE_READER } from '../../core/time';
import { PendingWrites } from '../../core/widgets';
import { ArticleEditorPage, PREVIEW_DELAY_MS } from './article-editor.page';
import { CanvasImageNormalizer } from './images/canvas-image-normalizer';
import { RESOURCE_ROUTES } from './resources.routes';

const A = fakeResourceId(101);
const B = fakeResourceId(102);
const C = fakeResourceId(103);
const TRICKY = 'a]b *c* <d>';

describe('article editor', () => {
  let repository: FakeResourceRepository;
  let harness: RouterTestingHarness;
  let el: HTMLElement;
  let main: HTMLElement;
  const normalize = vi.fn<(file: Blob) => Promise<Uint8Array>>();

  const query = <T extends Element = HTMLElement>(selector: string): T | null =>
    el.querySelector<T>(selector);
  /** The dialog is appended to the body. */
  const find = <T extends HTMLElement = HTMLElement>(testId: string): T | null =>
    document.querySelector<T>(`[data-testid="${testId}"]`);
  const one = <T extends HTMLElement = HTMLElement>(testId: string): T => {
    const found = find<T>(testId);
    if (!found) throw new Error(`missing ${testId}`);
    return found;
  };
  const area = () => query<HTMLTextAreaElement>('#article-body') as HTMLTextAreaElement;
  const selection = () => [area().selectionStart, area().selectionEnd];
  const stored = (id: string) => repository.articles.find((a) => a.id === id);
  const results = () => [
    ...document.querySelectorAll<HTMLButtonElement>('[data-testid="article-picker-result"]'),
  ];
  const file = (name: string) => new File(['x'], name, { type: 'image/png' });

  async function flush(): Promise<void> {
    for (let i = 0; i < 4; i++) {
      harness.detectChanges();
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    }
  }

  async function click(target: HTMLElement): Promise<void> {
    target.focus();
    target.click();
    await flush();
  }

  async function navigate(path: string): Promise<boolean> {
    const done = await TestBed.inject(Router).navigateByUrl(path);
    await flush();
    return done;
  }

  async function edit(id = A): Promise<void> {
    await TestBed.inject(ApplicationInitStatus).donePromise;
    harness = await RouterTestingHarness.create(`/resources/${id}/edit`);
    el = harness.fixture.nativeElement as HTMLElement;
    main = document.createElement('main');
    main.appendChild(el);
    document.body.appendChild(main);
    await flush();
  }

  function write(value: string, start = value.length, end = start): void {
    area().value = value;
    area().dispatchEvent(new Event('input'));
    area().focus();
    area().setSelectionRange(start, end);
    harness.detectChanges();
  }

  const open = () => click(one('insert-article-link'));
  const pick = async (title: string) => {
    const result = results().find((r) => r.querySelector('bdi')?.textContent === title);
    await click(result as HTMLButtonElement);
  };
  const escape = async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await flush();
  };

  async function choose(...files: File[]): Promise<void> {
    const input = one<HTMLInputElement>('image-input');
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    input.dispatchEvent(new Event('change'));
    await flush();
  }

  beforeEach(async () => {
    normalize.mockReset().mockResolvedValue(new Uint8Array([9]));
    repository = new FakeResourceRepository();
    await repository.createArticle({ id: A, title: 'Alpha', categoryId: null });
    await repository.createArticle({ id: B, title: 'Bravo', categoryId: null });
    await repository.createArticle({ id: C, title: TRICKY, categoryId: null });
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
        { provide: CanvasImageNormalizer, useValue: { normalize } },
      ],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    main?.remove();
    document.querySelectorAll('p-dialog, .p-dialog-mask').forEach((node) => node.remove());
  });

  it('opens the picker on demand, without the article being edited', async () => {
    await edit();
    expect(find('article-picker-dialog')).toBeNull();
    await open();
    expect(document.activeElement).toBe(one('article-picker-search'));
    expect(results().map((r) => r.querySelector('bdi')?.textContent)).toEqual([TRICKY, 'Bravo']);
  });

  it('uses the selection as the text, with its formatting', async () => {
    await edit();
    write('voir x*y ici', 5, 8);
    await open();
    await pick('Bravo');
    expect(area().value).toBe(`voir [x*y](resources/${B}) ici`);
    expect(document.activeElement).toBe(area());
    expect(find('article-picker-search')).toBeNull();
  });

  it('uses the title without a selection', async () => {
    await edit();
    write('voir ', 5);
    await open();
    await pick('Bravo');
    expect(area().value).toBe(`voir [Bravo](resources/${B})`);
    expect(selection()).toEqual([area().value.length, area().value.length]);
  });

  it('keeps a selection of two lines, with the link after it', async () => {
    await edit();
    write('un\ndeux fin', 0, 7);
    await open();
    await pick('Bravo');
    expect(area().value).toBe(`un\ndeux[Bravo](resources/${B}) fin`);
  });

  it('keeps a title full of Markdown intact once rendered', async () => {
    await edit();
    write('', 0);
    await open();
    await pick(TRICKY);
    await click(one('tab-preview'));
    const links = [...el.querySelectorAll<HTMLElement>('.hb-markdown [role="link"]')];
    expect(links.map((l) => l.textContent)).toEqual([TRICKY]);
    expect(query('.hb-markdown em')).toBeNull();
  });

  it('gives back focus and selection on Escape, by keyboard only', async () => {
    await edit();
    write('un deux trois', 3, 7);
    await open();
    expect(document.activeElement).toBe(one('article-picker-search'));
    await escape();
    expect(find('article-picker-search')).toBeNull();
    expect(document.activeElement).toBe(area());
    expect(selection()).toEqual([3, 7]);
    expect(area().value).toBe('un deux trois');
  });

  it('gives back focus and selection on "Annuler"', async () => {
    await edit();
    write('un deux trois', 3, 7);
    await open();
    await click(one('article-picker-cancel'));
    expect(document.activeElement).toBe(area());
    expect(selection()).toEqual([3, 7]);
    expect(area().value).toBe('un deux trois');
  });

  it('saves the inserted link automatically', async () => {
    await edit();
    write('', 0);
    await open();
    await pick('Bravo');
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    await flush();
    expect(stored(A)?.body).toBe(`[Bravo](resources/${B})`);
  });

  it('keeps the selection when images arrive while the picker is open', async () => {
    let release!: () => void;
    normalize.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve(new Uint8Array([9])))),
    );
    await edit();
    write('un deux trois', 3, 7);
    await choose(file('a.png'), file('b.png'));
    await open();
    release();
    await flush();
    const [first, second] = stored(A)!.images;
    await pick('Bravo');
    expect(area().value).toBe(
      `un [deux](resources/${B})![a](${first!.path})![b](${second!.path}) trois`,
    );
  });

  it('closes the picker and inserts nothing when the article changes', async () => {
    await edit();
    write('de Alpha', 0);
    await open();
    await navigate(`/resources/${B}/edit`);
    expect(find('article-picker-search')).toBeNull();
    expect(area().value).toBe('');
    expect(stored(A)?.body).toBe('de Alpha');
  });

  it('closes the picker when the departure is refused', async () => {
    await edit();
    vi.spyOn(repository, 'updateArticle').mockRejectedValue(new Error('disk'));
    write('précieux', 0);
    await open();
    expect(await navigate('/resources')).toBe(false);
    expect(find('article-picker-search')).toBeNull();
    expect(find('editor-blocked')).not.toBeNull();
  });

  describe('leaving while an image is being added', () => {
    const tick = () => new Promise((resolve) => setTimeout(resolve));
    const url = () => TestBed.inject(Router).url;
    const cited = () =>
      stored(A)!
        .images.map((i) => `![a](${i.path})`)
        .join('');
    // The application is not stable while a guard is pending: no `whenStable` until it is over.
    const leave = (path = '/resources') => TestBed.inject(Router).navigateByUrl(path);

    /** An addition that waits to be released, or refused. */
    async function adding(): Promise<{ release: () => void; fail: () => void }> {
      const held = { release: (): void => undefined, fail: (): void => undefined };
      normalize.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            held.release = () => resolve(new Uint8Array([9]));
            held.fail = () => reject(new Error('broken'));
          }),
      );
      await edit();
      await choose(file('a.png'));
      return held;
    }

    it('waits, then saves the text that cites the image', async () => {
      const held = await adding();
      let left = false;
      const leaving = leave().then((done) => (left = done));
      await tick();
      expect(left).toBe(false);
      expect(url()).toBe(`/resources/${A}/edit`);
      held.release();
      await leaving;
      expect(url()).toBe('/resources');
      expect(stored(A)!.body).toBe(cited());
      expect(stored(A)!.images).toHaveLength(1);
    });

    it('waits for the images added during the wait', async () => {
      const held = await adding();
      const leaving = leave();
      await tick();
      const input = one<HTMLInputElement>('image-input');
      Object.defineProperty(input, 'files', { configurable: true, value: [file('a.png')] });
      input.dispatchEvent(new Event('change'));
      held.release();
      expect(await leaving).toBe(true);
      expect(stored(A)!.images).toHaveLength(2);
      expect(stored(A)!.body).toBe(cited());
    });

    it('refuses this departure once when the addition fails, keeping the rest saved', async () => {
      const held = await adding();
      write('gardé', 5);
      const leaving = leave();
      await tick();
      held.fail();
      expect(await leaving).toBe(false);
      await flush();
      expect(url()).toBe(`/resources/${A}/edit`);
      expect(find('image-errors')).not.toBeNull();
      expect(find('editor-blocked')).toBeNull();
      expect(stored(A)!.body).toBe('gardé');
      expect(await navigate('/resources')).toBe(true);
    });

    it('takes two attempts during the same addition', async () => {
      const held = await adding();
      const first = leave();
      await tick();
      const second = leave(`/resources/${B}`);
      await tick();
      held.release();
      expect(await first).toBe(false);
      expect(await second).toBe(true);
      expect(url()).toBe(`/resources/${B}`);
      expect(stored(A)!.body).toBe(cited());
      expect(stored(A)!.images).toHaveLength(1);
    });

    it('never waits to leave without saving', async () => {
      const writes = vi.spyOn(repository, 'updateArticle').mockRejectedValue(new Error('disk'));
      const held = { release: (): void => undefined };
      normalize.mockImplementationOnce(
        () => new Promise((resolve) => (held.release = () => resolve(new Uint8Array([9])))),
      );
      await edit();
      write('abandonné', 9);
      expect(await navigate('/resources')).toBe(false);
      await choose(file('a.png'));
      const upload = vi.spyOn(repository, 'addImage');
      writes.mockClear();
      await click(one('editor-blocked-leave'));
      expect(url()).toBe('/resources');
      held.release();
      await tick();
      expect(upload).not.toHaveBeenCalled();
      expect(writes).not.toHaveBeenCalled();
    });
  });

  /** The members the template uses, for what cannot be reached through it. */
  const page = () =>
    harness.fixture.debugElement.query(By.directive(ArticleEditorPage))
      .componentInstance as unknown as {
      insertAtSelection(text: string): void;
      canLeave(url: string): Promise<boolean>;
      retryLeave(): Promise<void>;
      load(id: string): Promise<void>;
    };
  const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
  const failingWrites = () =>
    vi.spyOn(repository, 'updateArticle').mockRejectedValue(new Error('disk'));
  /** A normalisation that never ends by itself. */
  function hanging(): { release: () => void } {
    const held = { release: (): void => undefined };
    normalize.mockImplementationOnce(
      () => new Promise((resolve) => (held.release = () => resolve(new Uint8Array([9])))),
    );
    return held;
  }

  describe('article trail', () => {
    const trail = () =>
      (TestBed.inject(Location).getState() as { articleTrail?: string[] }).articleTrail;
    const url = () => TestBed.inject(Router).url;

    /** The editor of Alpha, reached from Charlie. */
    async function editFromTrail(): Promise<void> {
      await edit();
      await navigate('/resources');
      await TestBed.inject(Router).navigateByUrl(`/resources/${A}/edit`, {
        state: { articleTrail: [C] },
      });
      await flush();
    }

    async function blockedDeparture(): Promise<void> {
      vi.spyOn(repository, 'updateArticle').mockRejectedValue(new DataError('storage', 'failed'));
      write('précieux');
      await click(one('editor-back'));
      expect(url()).toBe(`/resources/${A}/edit`);
      expect(find('editor-blocked')).not.toBeNull();
    }

    it('adds the article edited to the trail of a preview link', async () => {
      await editFromTrail();
      write(`[aller](resources/${B})`);
      await click(one('tab-preview'));
      await click(query<HTMLElement>('.hb-markdown [role="link"]') as HTMLElement);
      expect(url()).toBe(`/resources/${B}`);
      expect(trail()).toEqual([C, A]);
    });

    it('keeps the trail of a refused departure that is retried', async () => {
      await editFromTrail();
      await blockedDeparture();
      vi.mocked(repository.updateArticle).mockRestore();
      await click(one('editor-blocked-retry'));
      expect(url()).toBe(`/resources/${A}`);
      expect(trail()).toEqual([C]);
      expect(find('article-back-previous')).not.toBeNull();
    });

    it('keeps the trail when leaving without saving', async () => {
      await editFromTrail();
      await blockedDeparture();
      await click(one('editor-blocked-leave'));
      expect(url()).toBe(`/resources/${A}`);
      expect(trail()).toEqual([C]);
      expect(find('article-back-previous')).not.toBeNull();
    });
  });

  describe('tag field', () => {
    const field = () => query<HTMLInputElement>('#article-tags')!;
    const tags = () =>
      [...el.querySelectorAll('[data-testid="editor-tag"] bdi')].map((t) => t.textContent);
    async function typeKeys(text: string): Promise<void> {
      for (const char of text) {
        field().value += char;
        field().dispatchEvent(new Event('input'));
        await flush();
      }
    }
    async function paste(text: string): Promise<void> {
      field().value += text;
      field().dispatchEvent(new Event('input'));
      await flush();
    }

    it('empties the field after a pasted list, and takes what is typed next alone', async () => {
      await edit();
      field().focus();
      await paste('linux, docker,');
      expect(field().value).toBe('');
      await typeKeys('web');
      expect(tags()).toEqual(['linux', 'docker']);
      expect(field().value).toBe('web');
      await navigate('/resources');
      expect(stored(A)!.tags).toEqual(['linux', 'docker', 'web']);
    });

    it('does not turn each letter after a lone comma into a tag', async () => {
      await edit();
      field().focus();
      await typeKeys(',rust');
      expect(tags()).toEqual([]);
      expect(field().value).toBe('rust');
    });

    it('keeps a refused tag in the field', async () => {
      await edit();
      field().focus();
      const long = 'x'.repeat(33);
      await paste(`ok,${long},`);
      expect(tags()).toEqual(['ok']);
      expect(field().value).toBe(long);
    });

    it.each([
      ['Entrée', () => field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))],
      ['the focus leaving', () => field().blur()],
      ['a flush of the application', () => TestBed.inject(PendingWrites).flushAll()],
    ])('empties the field on %s', async (_name, commit) => {
      await edit();
      field().focus();
      await paste('seul');
      await commit();
      await flush();
      expect(tags()).toEqual(['seul']);
      expect(field().value).toBe('');
    });
  });

  describe('leaving', () => {
    const url = () => TestBed.inject(Router).url;
    const leave = () => TestBed.inject(Router).navigateByUrl('/resources');

    it('offers to leave without an image that never ends, and saves the text', async () => {
      hanging();
      await edit();
      await choose(file('a.png'), file('b.png'));
      write('le texte');
      const add = vi.spyOn(repository, 'addImage');
      const leaving = leave();
      await pause(100);
      harness.detectChanges();
      expect(find('editor-image-wait')).toBeNull();
      await pause(550);
      harness.detectChanges();
      expect(one('editor-image-wait').getAttribute('role')).toBe('alert');
      one('editor-image-wait-leave').focus();
      one('editor-image-wait-leave').click();
      expect(await leaving).toBe(true);
      expect(url()).toBe('/resources');
      expect(stored(A)!.body).toBe('le texte');
      expect(add).not.toHaveBeenCalled();
    });

    it('gives the focus back to the text when the waited image arrives', async () => {
      const held = hanging();
      await edit();
      await choose(file('a.png'));
      vi.spyOn(repository, 'updateArticle').mockRejectedValue(new Error('disk'));
      const leaving = leave();
      await pause(650);
      harness.detectChanges();
      one('editor-image-wait-leave').focus();
      held.release();
      expect(await leaving).toBe(false);
      await flush();
      expect(find('editor-image-wait')).toBeNull();
      expect(document.activeElement).toBe(one('editor-blocked-retry'));
    });

    it('takes an image added while the departure is saving', async () => {
      await edit();
      write('texte');
      let release!: () => void;
      const save = repository.updateArticle.bind(repository);
      vi.spyOn(repository, 'updateArticle').mockImplementationOnce(async (id, input) => {
        await new Promise<void>((resolve) => (release = resolve));
        return save(id, input);
      });
      const leaving = leave();
      await pause();
      normalize.mockImplementationOnce(() => pause(30).then(() => new Uint8Array([9])));
      await Promise.resolve();
      const input = one<HTMLInputElement>('image-input');
      Object.defineProperty(input, 'files', { configurable: true, value: [file('late.png')] });
      input.dispatchEvent(new Event('change'));
      release();
      expect(await leaving).toBe(true);
      expect(stored(A)!.images).toHaveLength(1);
      expect(stored(A)!.body).toContain(`](${stored(A)!.images[0]!.path})`);
    });

    it('refuses when the article changed while waiting', async () => {
      const held = hanging();
      await edit();
      await choose(file('a.png'));
      write('de Alpha');
      const answer = page().canLeave('/resources');
      await page().load(B);
      held.release();
      expect(await answer).toBe(false);
      await flush();
    });

    it('enables the banner again after a navigation that failed', async () => {
      await edit();
      const writes = failingWrites();
      write('un');
      await navigate('/resources');
      writes.mockRestore();
      const router = TestBed.inject(Router);
      vi.spyOn(router, 'navigateByUrl').mockRejectedValueOnce(new Error('chunk'));
      await expect(page().retryLeave()).rejects.toThrow('chunk');
      failingWrites();
      write('deux');
      await navigate('/resources');
      expect(one<HTMLButtonElement>('editor-blocked-retry').disabled).toBe(false);
      expect(one<HTMLButtonElement>('editor-blocked-leave').disabled).toBe(false);
    });

    it('drops the refusal once everything is saved, keeping the focus', async () => {
      await edit();
      const writes = failingWrites();
      write('un');
      await navigate('/resources');
      expect(document.activeElement).toBe(one('editor-blocked-retry'));
      writes.mockRestore();
      await TestBed.inject(PendingWrites).flushAll();
      await flush();
      expect(find('editor-blocked')).toBeNull();
      expect(document.activeElement).toBe(area());
      write('deux');
      area().blur();
      await flush();
      expect(stored(A)!.body).toBe('deux');
    });

    it('writes what was typed when the page is destroyed', async () => {
      await edit();
      write('juste avant');
      harness.fixture.destroy();
      await pause();
      expect(stored(A)!.body).toBe('juste avant');
      expect(TestBed.inject(PendingWrites).count).toBe(0);
    });
  });

  describe('reload of the window', () => {
    const unload = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    it('is not held when everything is saved', async () => {
      await edit();
      expect(unload()).toBe(false);
    });

    it('is held, and the text written, when something is unsaved', async () => {
      await edit();
      write('avant');
      expect(unload()).toBe(true);
      await flush();
      expect(stored(A)!.body).toBe('avant');
      expect(unload()).toBe(false);
    });

    it('is held while an image is being added', async () => {
      hanging();
      await edit();
      await choose(file('a.png'));
      expect(unload()).toBe(true);
    });
  });

  describe('insertion', () => {
    afterEach(() => {
      delete (document as { execCommand?: unknown }).execCommand;
    });

    /** jsdom has no `execCommand`: inserts as Chromium does, with its `input` event. */
    function stubExecCommand(result = true) {
      const exec = vi.fn((_command: string, _ui: boolean, text: string) => {
        if (!result) return false;
        const target = document.activeElement as HTMLTextAreaElement;
        target.setRangeText(text, target.selectionStart, target.selectionEnd, 'end');
        target.dispatchEvent(new Event('input'));
        return true;
      });
      Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
      return exec;
    }

    it('goes through the undo history of the focused text, once', async () => {
      const exec = stubExecCommand();
      await edit();
      write('ab', 1);
      await click(one('insert-heading'));
      expect(exec).toHaveBeenCalledExactlyOnceWith('insertText', false, '\n# ');
      expect(area().value).toBe('a\n# b');
      await navigate('/resources');
      expect(stored(A)!.body).toBe('a\n# b');
    });

    it('falls back when the command is refused', async () => {
      stubExecCommand(false);
      await edit();
      write('ab', 1);
      await click(one('insert-heading'));
      expect(area().value).toBe('a\n# b');
    });

    it('does not take the focus for an image that arrives', async () => {
      const held = hanging();
      await edit();
      await choose(file('a.png'));
      const exec = stubExecCommand();
      const title = query<HTMLInputElement>('#article-title')!;
      title.focus();
      held.release();
      await flush();
      expect(area().value).toContain('![a](images/');
      expect(document.activeElement).toBe(title);
      expect(exec).not.toHaveBeenCalled();
    });

    it('inserts nothing into an article that was deleted', async () => {
      await edit();
      await repository.removeArticle(A);
      write('à copier', 0);
      area().blur();
      await flush();
      expect(find('editor-missing')).not.toBeNull();
      page().insertAtSelection('ajout');
      expect(area().value).toBe('à copier');
    });
  });

  describe('side by side', () => {
    type Listener = (event: { matches: boolean }) => void;
    const listeners = new Set<Listener>();
    const queries: string[] = [];

    function screen(wide: boolean): void {
      Object.defineProperty(document.defaultView, 'matchMedia', {
        configurable: true,
        value: (media: string) => {
          queries.push(media);
          return {
            matches: wide,
            addEventListener: (_: string, listener: Listener) => listeners.add(listener),
            removeEventListener: (_: string, listener: Listener) => listeners.delete(listener),
          };
        },
      });
    }

    async function resize(wide: boolean): Promise<void> {
      for (const listener of listeners) listener({ matches: wide });
      await flush();
    }

    const panel = (name: 'write' | 'preview') => query(`#article-panel-${name}`)!;
    const preview = () => query('.hb-markdown')?.textContent?.trim();

    beforeEach(() => {
      listeners.clear();
      queries.length = 0;
    });

    afterEach(() => {
      vi.useRealTimers();
      delete (document.defaultView as unknown as Record<string, unknown>)['matchMedia'];
    });

    it('shows the text and the preview as two named regions, without tabs', async () => {
      screen(true);
      await edit();
      expect(queries).toEqual(['(min-width: 1100px)']);
      expect(query('[role="tablist"]')).toBeNull();
      expect(panel('write').hidden).toBe(false);
      expect(panel('preview').hidden).toBe(false);
      for (const [name, label] of [
        ['write', 'Écrire'],
        ['preview', 'Aperçu'],
      ] as const) {
        expect(panel(name).getAttribute('role')).toBe('region');
        expect(panel(name).getAttribute('aria-label')).toBe(label);
        expect(panel(name).hasAttribute('aria-labelledby')).toBe(false);
      }
      expect(query('app-markdown-view')).not.toBeNull();
    });

    it('keeps the same text field, its value and its selection across widths and tabs', async () => {
      screen(false);
      await edit();
      const field = area();
      write('un deux trois', 3, 7);
      for (const wide of [true, false, true, false]) {
        await resize(wide);
        expect(area()).toBe(field);
        expect(field.value).toBe('un deux trois');
        expect(selection()).toEqual([3, 7]);
      }
      expect(panel('write').getAttribute('role')).toBe('tabpanel');
      expect(panel('write').getAttribute('aria-labelledby')).toBe('article-tab-write');
      expect(panel('write').hasAttribute('aria-label')).toBe(false);
      await click(one('tab-preview'));
      await click(one('tab-write'));
      expect(area()).toBe(field);
      expect(selection()).toEqual([3, 7]);
    });

    it('goes on with an image being added while the width changes', async () => {
      let release!: () => void;
      normalize.mockImplementationOnce(
        () => new Promise((resolve) => (release = () => resolve(new Uint8Array([9])))),
      );
      screen(true);
      await edit();
      const field = area();
      await choose(file('a.png'));
      await resize(false);
      await click(one('tab-preview'));
      await resize(true);
      await resize(false);
      expect(one('image-adding').textContent).toContain('Ajout');
      // The focus was outside the preview: back to the text, then hidden again.
      await click(one('tab-preview'));
      release();
      await flush();
      expect(panel('write').hidden).toBe(true);
      expect(area()).toBe(field);
      expect(field.value).toBe(`![a](${stored(A)!.images[0]!.path})`);
    });

    it('selects the tab that had the focus when becoming narrow', async () => {
      screen(true);
      await edit();
      write('[Bravo](resources/x) [ici](https://example.org)');
      await resize(true);
      await new Promise((resolve) => setTimeout(resolve, PREVIEW_DELAY_MS + 50));
      await flush();
      const link = query<HTMLElement>('.hb-markdown [role="link"]')!;
      link.focus();
      await resize(false);
      expect(one('tab-preview').getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(link);
      await resize(true);
      query<HTMLInputElement>('#article-title')!.focus();
      await resize(false);
      expect(one('tab-write').getAttribute('aria-selected')).toBe('true');
    });

    it('moves the focus of a tab to the text when becoming wide', async () => {
      screen(false);
      await edit();
      await click(one('tab-preview'));
      expect(document.activeElement).toBe(one('tab-preview'));
      await resize(true);
      expect(document.activeElement).toBe(area());

      await resize(false);
      const title = query<HTMLInputElement>('#article-title')!;
      title.focus();
      await resize(true);
      expect(document.activeElement).toBe(title);
    });

    it('updates the preview only after a pause in the typing', async () => {
      screen(true);
      await edit();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const pause = async (ms: number) => {
        await vi.advanceTimersByTimeAsync(ms);
        harness.detectChanges();
      };
      write('un');
      await pause(PREVIEW_DELAY_MS - 1);
      expect(preview()).toBe('');
      write('un deux');
      await pause(PREVIEW_DELAY_MS - 1);
      expect(preview()).toBe('');
      await pause(1);
      expect(preview()).toBe('un deux');
      expect(PREVIEW_DELAY_MS).toBe(300);
    });

    it('shows the text at once on loading and on becoming wide', async () => {
      await repository.updateArticle(A, {
        title: 'Alpha',
        body: 'déjà là',
        categoryId: null,
        tags: [],
      });
      screen(false);
      await edit();
      write('tapé à l’étroit');
      await resize(true);
      expect(preview()).toBe('tapé à l’étroit');
    });

    it('shows the stored text at once when loading wide', async () => {
      await repository.updateArticle(A, {
        title: 'Alpha',
        body: 'déjà là',
        categoryId: null,
        tags: [],
      });
      screen(true);
      await edit();
      expect(preview()).toBe('déjà là');
    });

    it('never shows a pending text of the former article', async () => {
      await repository.updateArticle(B, {
        title: 'Bravo',
        body: 'texte de Bravo',
        categoryId: null,
        tags: [],
      });
      screen(true);
      await edit();
      write('tapé dans Alpha');
      await navigate(`/resources/${B}/edit`);
      expect(preview()).toBe('texte de Bravo');
      await new Promise((resolve) => setTimeout(resolve, PREVIEW_DELAY_MS + 50));
      await flush();
      expect(preview()).toBe('texte de Bravo');
    });

    it('stops listening to the width when the page is left', async () => {
      screen(true);
      await edit();
      expect(listeners.size).toBe(1);
      await navigate('/resources');
      expect(listeners.size).toBe(0);
    });
  });
});
