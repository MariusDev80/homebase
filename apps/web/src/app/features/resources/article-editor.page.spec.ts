import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { SETTINGS_REPOSITORY } from '../../data';
import { RESOURCE_REPOSITORY } from '../../data/resources.tokens';
import { provideAppI18n } from '../../core/i18n';
import {
  FakeResourceRepository,
  fakeResourceId,
} from '../../core/testing/fake-resource.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { SYSTEM_TIME_ZONE_READER } from '../../core/time';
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
});
