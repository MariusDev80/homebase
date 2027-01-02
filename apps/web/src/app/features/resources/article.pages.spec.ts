import { Location } from '@angular/common';
import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { DataError, SETTINGS_REPOSITORY, type DataErrorKind } from '../../data';
import { RESOURCE_REPOSITORY } from '../../data/resources.tokens';
import { provideAppI18n } from '../../core/i18n';
import { AppLock } from '../../core/lock';
import {
  FakeResourceRepository,
  fakeResourceId,
} from '../../core/testing/fake-resource.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { SYSTEM_TIME_ZONE_READER } from '../../core/time';
import { PendingWrites } from '../../core/widgets';
import { HEADING_HIGHLIGHT_MS } from './article.page';
import { RESOURCE_ROUTES } from './resources.routes';

const A = fakeResourceId(101);
const B = fakeResourceId(102);
const failure = (kind: DataErrorKind) => new DataError(kind, 'failed');

describe('article pages', () => {
  let repository: FakeResourceRepository;
  let harness: RouterTestingHarness;
  let el: HTMLElement;
  let main: HTMLElement;

  const query = <T extends Element = HTMLElement>(selector: string): T | null =>
    el.querySelector<T>(selector);
  const find = <T extends HTMLElement = HTMLElement>(testId: string): T | null =>
    query<T>(`[data-testid="${testId}"]`);
  const one = <T extends HTMLElement = HTMLElement>(testId: string): T => {
    const found = find<T>(testId);
    if (!found) throw new Error(`missing ${testId}`);
    return found;
  };
  const byId = <T extends HTMLElement = HTMLInputElement>(id: string): T => {
    const found = query<T>(`#${id}`);
    if (!found) throw new Error(`missing #${id}`);
    return found;
  };
  const area = () => byId<HTMLTextAreaElement>('article-body');
  const url = () => TestBed.inject(Router).url;
  const stored = (id: string) => repository.articles.find((a) => a.id === id);
  const heading = () => query<HTMLElement>('h1') as HTMLElement;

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

  function type(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    harness.detectChanges();
  }

  /** The harness is rendered before it is in the document, so nothing has the focus yet. */
  function blur(target: HTMLElement): void {
    target.focus();
    target.blur();
  }

  async function navigate(path: string): Promise<boolean> {
    const done = await TestBed.inject(Router).navigateByUrl(path);
    await flush();
    return done;
  }

  /** With `reloaded`, starts as after a reload: the browser already holds the address and its state. */
  async function render(path: string, reloaded?: object): Promise<void> {
    await TestBed.inject(ApplicationInitStatus).donePromise;
    if (reloaded === undefined) {
      harness = await RouterTestingHarness.create(path);
      TestBed.inject(Router).setUpLocationChangeListener();
    } else {
      harness = await RouterTestingHarness.create();
      TestBed.inject(Location).replaceState(path, '', { ...reloaded, navigationId: 3 });
      TestBed.inject(Router).initialNavigation();
    }
    el = harness.fixture.nativeElement as HTMLElement;
    main = document.createElement('main');
    Object.defineProperty(main, 'scrollTop', { writable: true, value: 0 });
    main.appendChild(el);
    document.body.appendChild(main);
    await flush();
  }

  /** Replaces a repository method by one that waits to be released. */
  function hold<K extends 'getArticle' | 'updateArticle' | 'createArticle'>(method: K) {
    const original = repository[method].bind(repository) as (...args: unknown[]) => Promise<never>;
    const held: { args: unknown[]; release: () => void }[] = [];
    vi.spyOn(repository, method as 'getArticle').mockImplementation(
      ((...args: unknown[]) =>
        new Promise<never>((resolve, reject) => {
          held.push({ args, release: () => void original(...args).then(resolve, reject) });
        })) as never,
    );
    return held;
  }

  const failingWrites = (kind: DataErrorKind = 'storage') =>
    vi.spyOn(repository, 'updateArticle').mockRejectedValue(failure(kind));

  beforeEach(async () => {
    repository = new FakeResourceRepository();
    await repository.createArticle({ id: A, title: 'Alpha', categoryId: null });
    await repository.createArticle({ id: B, title: 'Bravo', categoryId: null });
    await repository.updateArticle(A, {
      title: 'Alpha',
      body: `Voir [la suite](resources/${B}) ou [ici](resources/${A}).`,
      categoryId: null,
      tags: ['outil'],
    });
    await repository.updateArticle(B, {
      title: 'Bravo',
      body: 'Corps de Bravo',
      categoryId: null,
      tags: [],
    });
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
      ],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    main?.remove();
  });

  describe('reading', () => {
    const link = (text: string) =>
      [...el.querySelectorAll<HTMLElement>('[role="link"]')].find(
        (a) => a.textContent === text,
      ) as HTMLElement;

    it('shows the article', async () => {
      await render(`/resources/${A}`);
      expect(heading().textContent?.trim()).toBe('Alpha');
      expect(one('article-tag').textContent?.trim()).toBe('outil');
      expect(one('article-updated').textContent).toContain('Modifié');
      expect(one('article-edit').getAttribute('href')).toBe(`/resources/${A}/edit`);
    });

    it('goes from article to article without rebuilding the page, and back', async () => {
      await render(`/resources/${A}`);
      const page = query('app-article-page');
      main.scrollTop = 300;
      await click(link('la suite'));
      expect(url()).toBe(`/resources/${B}`);
      expect(query('app-article-page')).toBe(page);
      expect(query('.hb-markdown')?.textContent).toContain('Corps de Bravo');
      expect(main.scrollTop).toBe(0);
      expect(document.activeElement).toBe(heading());
      expect(heading().textContent?.trim()).toBe('Bravo');

      TestBed.inject(Location).back();
      await flush();
      expect(url()).toBe(`/resources/${A}`);
      expect(heading().textContent?.trim()).toBe('Alpha');
      expect(query('app-article-page')).toBe(page);
    });

    it('only goes back to the top for a link to the article shown', async () => {
      await render(`/resources/${A}`);
      main.scrollTop = 300;
      const reads = vi.spyOn(repository, 'getArticle');
      const navigations = vi.spyOn(TestBed.inject(Router), 'navigate');
      await click(link('ici'));
      expect(navigations).not.toHaveBeenCalled();
      expect(reads).not.toHaveBeenCalled();
      expect(main.scrollTop).toBe(0);
      expect(document.activeElement).toBe(heading());
    });

    it('ignores an answer that arrives for the former article', async () => {
      const held = hold('getArticle');
      await render(`/resources/${A}`);
      await navigate(`/resources/${B}`);
      held[1]?.release();
      await flush();
      held[0]?.release();
      await flush();
      expect(heading().textContent?.trim()).toBe('Bravo');
    });

    it('says when the article does not exist, and reports a failed read', async () => {
      await render(`/resources/${fakeResourceId(999)}`);
      expect(one('article-missing').textContent).toContain("Cet article n'existe plus");
      repository.failNext(failure('unknown'));
      await navigate(`/resources/${A}`);
      await click(one('article-retry'));
      expect(heading().textContent?.trim()).toBe('Alpha');
    });

    it('deletes after a confirmation naming the article', async () => {
      await render(`/resources/${A}`);
      await click(one('article-remove'));
      expect(one('article-confirm').textContent).toContain('Alpha');
      expect(document.activeElement).toBe(one('article-confirm-cancel'));
      await click(one('article-confirm-cancel'));
      expect(document.activeElement).toBe(one('article-remove'));
      expect(stored(A)).toBeDefined();

      await click(one('article-remove'));
      repository.failNext(failure('unknown'));
      await click(one('article-confirm-remove'));
      expect(one('article-remove-error')).toBeTruthy();
      expect(stored(A)).toBeDefined();

      await click(one('article-confirm-remove'));
      expect(stored(A)).toBeUndefined();
      expect(url()).toBe('/resources');
    });

    it('refuses to navigate under the application lock', async () => {
      await render(`/resources/${A}`);
      TestBed.inject(AppLock).lock('restore');
      await click(link('la suite'));
      expect(url()).toBe(`/resources/${A}`);
    });
  });

  describe('return to the previous article', () => {
    const C = fakeResourceId(103);
    const link = (text: string) =>
      [...el.querySelectorAll<HTMLElement>('[role="link"]')].find(
        (a) => a.textContent === text,
      ) as HTMLElement;
    const previous = () => find('article-back-previous');
    const shown = () => heading().textContent?.trim();
    const history = async (delta: number) => {
      TestBed.inject(Location).historyGo(delta);
      await flush();
    };

    beforeEach(async () => {
      await repository.createArticle({ id: C, title: 'Charlie', categoryId: null });
      await repository.updateArticle(B, {
        title: 'Bravo',
        body: `Puis [la fin](resources/${C}).`,
        categoryId: null,
        tags: [],
      });
    });

    async function followBoth(): Promise<void> {
      await render(`/resources/${A}`);
      await click(link('la suite'));
      await click(link('la fin'));
    }

    it('offers only the list for an article opened directly', async () => {
      await render(`/resources/${A}`);
      expect(previous()).toBeNull();
      expect(one('article-back').textContent).toContain('Retour à la liste');
    });

    it('returns through the articles followed, one at a time', async () => {
      await followBoth();
      expect(shown()).toBe('Charlie');
      expect(previous()?.textContent).toContain("Retour à l'article précédent");
      expect(previous()?.nextElementSibling).toBe(one('article-back'));

      await click(one('article-back-previous'));
      expect(url()).toBe(`/resources/${B}`);
      expect(shown()).toBe('Bravo');
      await click(one('article-back-previous'));
      expect(url()).toBe(`/resources/${A}`);
      expect(shown()).toBe('Alpha');
      expect(previous()).toBeNull();
    });

    it('forgets the trail when the article is opened again from elsewhere', async () => {
      await followBoth();
      await navigate('/resources');
      await navigate(`/resources/${C}`);
      expect(previous()).toBeNull();
    });

    it('follows the browser history back and forward', async () => {
      await followBoth();
      await history(-1);
      expect(shown()).toBe('Bravo');
      expect(previous()).not.toBeNull();
      await history(-1);
      expect(shown()).toBe('Alpha');
      expect(previous()).toBeNull();
      await history(2);
      expect(shown()).toBe('Charlie');
      await click(one('article-back-previous'));
      expect(shown()).toBe('Bravo');
    });

    it('reads the trail of another history entry of the same article', async () => {
      await render(`/resources/${B}`);
      await navigate('/resources');
      await TestBed.inject(Router).navigateByUrl(`/resources/${B}`, {
        state: { articleTrail: [A] },
      });
      await flush();
      expect(previous()).not.toBeNull();
      await history(-2);
      expect(url()).toBe(`/resources/${B}`);
      expect(previous()).toBeNull();
      await history(2);
      expect(previous()).not.toBeNull();
    });

    it('keeps the trail through the editor', async () => {
      await render(`/resources/${A}`);
      await click(link('la suite'));
      await click(one('article-edit'));
      expect(url()).toBe(`/resources/${B}/edit`);
      await click(one('editor-back'));
      expect(url()).toBe(`/resources/${B}`);
      await click(one('article-back-previous'));
      expect(url()).toBe(`/resources/${A}`);
      expect(previous()).toBeNull();
    });

    it('restores the trail after a reload', async () => {
      await render(`/resources/${B}`, { articleTrail: [A] });
      expect(shown()).toBe('Bravo');
      await click(one('article-back-previous'));
      expect(shown()).toBe('Alpha');
    });

    it.each([['text'], [[1]], [['../settings']], [[A, 'nope']]])(
      'ignores a malformed state (%j)',
      async (articleTrail) => {
        await render(`/resources/${B}`, { articleTrail });
        expect(shown()).toBe('Bravo');
        expect(previous()).toBeNull();
      },
    );

    it('stays offered when the previous article was deleted', async () => {
      await render(`/resources/${A}`);
      await click(link('la suite'));
      await repository.removeArticle(A);
      await click(one('article-back-previous'));
      expect(one('article-missing')).toBeTruthy();
      expect(find('article-back')).not.toBeNull();
    });
  });

  describe('creation', () => {
    const create = async () => {
      one('new-form').dispatchEvent(new Event('submit', { cancelable: true }));
      await flush();
    };
    const created = () => repository.articles.filter((a) => a.id !== A && a.id !== B);

    it('creates and opens the editor in place of the form', async () => {
      const category = await repository.createCategory({ name: 'Dev', parentId: null });
      await render(`/resources`);
      await navigate(`/resources/new?category=${category.id}`);
      type(byId('article-new-title'), '  Neuf  ');
      await create();
      expect(created()).toMatchObject([{ title: 'Neuf', categoryId: category.id }]);
      expect(url()).toBe(`/resources/${created()[0]?.id}/edit`);
      expect(document.activeElement).toBe(area());
      TestBed.inject(Location).back();
      await flush();
      expect(url()).toBe('/resources');
    });

    it('requires a title', async () => {
      await render('/resources/new');
      await create();
      expect(one('new-title-error')).toBeTruthy();
      expect(created()).toHaveLength(0);
    });

    it('creates a single article on a double click', async () => {
      const held = hold('createArticle');
      await render('/resources/new');
      type(byId('article-new-title'), 'Neuf');
      await create();
      expect(one<HTMLButtonElement>('new-create').disabled).toBe(true);
      await create();
      expect(held).toHaveLength(1);
      held[0]?.release();
      await flush();
      expect(created()).toHaveLength(1);
    });

    it('recovers a creation whose answer was lost, keeping the last title typed', async () => {
      const original = repository.createArticle.bind(repository);
      vi.spyOn(repository, 'createArticle').mockImplementationOnce(async (input) => {
        await original(input);
        throw failure('unknown');
      });
      await render('/resources/new');
      type(byId('article-new-title'), 'Premier');
      await create();
      expect(one('new-error')).toBeTruthy();
      type(byId('article-new-title'), 'Second');
      await create();
      expect(created()).toMatchObject([{ title: 'Second' }]);
      expect(url()).toBe(`/resources/${created()[0]?.id}/edit`);
    });
  });

  describe('editor', () => {
    const edit = () => render(`/resources/${A}/edit`);
    const blocked = () => find('editor-blocked');

    it('saves one second after the typing stops, and announces it', async () => {
      await edit();
      type(area(), 'nouveau texte');
      expect(stored(A)?.body).not.toBe('nouveau texte');
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      await flush();
      expect(stored(A)?.body).toBe('nouveau texte');
      expect(one('editor-save-state').textContent).toContain('Enregistré');
      expect(one('editor-save-state').getAttribute('role')).toBe('status');
    });

    it('saves when leaving at once, the tag being typed included', async () => {
      await edit();
      type(byId('article-title'), 'Alpha bis');
      type(area(), 'vite');
      type(byId('article-tags'), 'neuf');
      expect(await navigate('/resources')).toBe(true);
      expect(stored(A)).toMatchObject({
        title: 'Alpha bis',
        body: 'vite',
        tags: ['outil', 'neuf'],
      });
    });

    it('waits for the save in progress before leaving', async () => {
      await edit();
      const held = hold('updateArticle');
      type(area(), 'un');
      blur(area());
      await flush();
      type(area(), 'deux');
      // The application is not stable while a guard is pending: no `whenStable` until it is over.
      const tick = () => new Promise((resolve) => setTimeout(resolve));
      let left = false;
      const leaving = TestBed.inject(Router)
        .navigateByUrl('/resources')
        .then(() => (left = true));
      await tick();
      expect(left).toBe(false);
      held[0]?.release();
      await tick();
      expect(left).toBe(false);
      held[1]?.release();
      await leaving;
      expect(stored(A)?.body).toBe('deux');
    });

    it('saves on blur and when the window is hidden', async () => {
      await edit();
      type(area(), 'au flou');
      blur(area());
      await flush();
      expect(stored(A)?.body).toBe('au flou');
      type(area(), 'fenêtre fermée');
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      await flush();
      expect(stored(A)?.body).toBe('fenêtre fermée');
    });

    it('lets an application-wide flush write what is pending', async () => {
      await edit();
      type(area(), 'avant import');
      await TestBed.inject(PendingWrites).flushAll();
      expect(stored(A)?.body).toBe('avant import');
    });

    it('refuses to leave after a failed save, then retries', async () => {
      await edit();
      const spy = failingWrites();
      type(area(), 'précieux');
      expect(await navigate('/resources')).toBe(false);
      expect(url()).toBe(`/resources/${A}/edit`);
      expect(blocked()?.textContent).toContain('Enregistrement impossible');
      expect(document.activeElement).toBe(one('editor-blocked-retry'));
      expect(area().value).toBe('précieux');

      await click(one('editor-blocked-retry'));
      expect(url()).toBe(`/resources/${A}/edit`);
      expect(blocked()).not.toBeNull();

      spy.mockRestore();
      await click(one('editor-blocked-retry'));
      expect(url()).toBe('/resources');
      expect(stored(A)?.body).toBe('précieux');
    });

    it('leaves without saving when asked to', async () => {
      await edit();
      const spy = failingWrites();
      type(area(), 'abandonné');
      await navigate('/resources');
      spy.mockClear();
      await click(one('editor-blocked-leave'));
      expect(url()).toBe('/resources');
      expect(spy).not.toHaveBeenCalled();
    });

    it('keeps saving when the departure without saving is refused', async () => {
      await edit();
      const spy = failingWrites();
      type(area(), 'gardé');
      await navigate('/resources');
      TestBed.inject(AppLock).lock('restore');
      await click(one('editor-blocked-leave'));
      expect(url()).toBe(`/resources/${A}/edit`);
      expect(blocked()).not.toBeNull();
      TestBed.inject(AppLock).unlock();
      spy.mockRestore();
      await TestBed.inject(PendingWrites).flushAll();
      expect(stored(A)?.body).toBe('gardé');
    });

    it('refuses to navigate under the lock without writing', async () => {
      await edit();
      type(area(), 'sous verrou');
      TestBed.inject(AppLock).lock('import');
      const spy = vi.spyOn(repository, 'updateArticle');
      expect(await navigate('/resources')).toBe(false);
      expect(spy).not.toHaveBeenCalled();
      expect(blocked()).toBeNull();
    });

    it('says the restoration is pending and keeps the text', async () => {
      await edit();
      failingWrites('unavailable');
      type(area(), 'en attente');
      blur(area());
      await flush();
      expect(one('editor-save-error').textContent).toContain('restauration en attente');
      expect(area().value).toBe('en attente');
    });

    it('keeps the text on screen when the article was deleted', async () => {
      await edit();
      await repository.removeArticle(A);
      type(area(), 'à copier');
      blur(area());
      await flush();
      expect(one('editor-missing').textContent).toContain("Cet article n'existe plus");
      expect(area().value).toBe('à copier');
      expect(area().readOnly).toBe(true);
      expect(await navigate('/resources')).toBe(false);
      await click(one('editor-blocked-leave'));
      expect(url()).toBe('/resources');
    });

    it('shows the title and length errors', async () => {
      await edit();
      type(byId('article-title'), '');
      expect(one('title-error').textContent).toContain('obligatoire');
      type(area(), 'a'.repeat(90_001));
      expect(one('body-counter').textContent).toContain('90001');
      expect(find('body-error')).toBeNull();
      const spy = vi.spyOn(repository, 'updateArticle');
      type(area(), 'a'.repeat(100_001));
      expect(one('body-error')).toBeTruthy();
      expect(await navigate('/resources')).toBe(false);
      expect(spy).not.toHaveBeenCalled();
    });

    it('computes the preview on demand and switches tabs with the arrows', async () => {
      await edit();
      expect(query('app-markdown-view')).toBeNull();
      type(area(), '**gras**');
      one('tab-write').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
      await flush();
      expect(one('tab-preview').getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(one('tab-preview'));
      expect(query('.hb-markdown strong')?.textContent).toBe('gras');
      const rendered = query('.hb-markdown')?.firstElementChild;
      await TestBed.inject(PendingWrites).flushAll();
      await flush();
      // A save does not rebuild the preview.
      expect(query('.hb-markdown')?.firstElementChild).toBe(rendered);
      one('tab-preview').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      await flush();
      expect(query('app-markdown-view')).toBeNull();
    });

    it('goes through the guard from a link of the preview', async () => {
      await edit();
      const spy = failingWrites();
      type(area(), `[aller](resources/${B})`);
      await click(one('tab-preview'));
      await click(query<HTMLElement>('.hb-markdown [role="link"]') as HTMLElement);
      expect(url()).toBe(`/resources/${A}/edit`);
      expect(blocked()).not.toBeNull();
      spy.mockRestore();
      await click(one('editor-blocked-retry'));
      expect(url()).toBe(`/resources/${B}`);
      expect(stored(A)?.body).toBe(`[aller](resources/${B})`);
    });

    it('saves the former article and loads the other when only the id changes', async () => {
      await edit();
      type(area(), 'de Alpha');
      await navigate(`/resources/${B}/edit`);
      expect(stored(A)?.body).toBe('de Alpha');
      expect(area().value).toBe('Corps de Bravo');
      expect(TestBed.inject(PendingWrites).count).toBe(1);
      expect(stored(B)?.body).toBe('Corps de Bravo');
    });

    it('ignores a late load of the former article', async () => {
      const held = hold('getArticle');
      await edit();
      await navigate(`/resources/${B}/edit`);
      held[1]?.release();
      await flush();
      held[0]?.release();
      await flush();
      expect(area().value).toBe('Corps de Bravo');
      expect(TestBed.inject(PendingWrites).count).toBe(1);
    });

    it('inserts a heading and an external link at the cursor, then saves', async () => {
      await edit();
      type(area(), 'un site ici');
      area().setSelectionRange(3, 7);
      await click(one('insert-link'));
      expect(area().value).toBe('un [site](https://) ici');
      expect(area().selectionStart).toBe(area().value.indexOf(')'));
      area().setSelectionRange(area().value.length, area().value.length);
      await click(one('insert-heading'));
      expect(area().value).toBe('un [site](https://) ici\n# ');
      await navigate('/resources');
      expect(stored(A)?.body).toBe('un [site](https://) ici\n# ');
    });

    it('inserts a subheading into an empty text', async () => {
      await edit();
      type(area(), '');
      area().setSelectionRange(0, 0);
      await click(one('insert-subheading'));
      expect(area().value).toBe('## ');
      await navigate('/resources');
      expect(stored(A)?.body).toBe('## ');
    });

    it('starts a new line for a subheading asked for mid-line', async () => {
      await edit();
      type(area(), 'ab');
      area().setSelectionRange(1, 1);
      await click(one('insert-subheading'));
      expect(area().value).toBe('a\n## b');
    });

    it('keeps the selection as the text of a subheading or of a heading', async () => {
      await edit();
      type(area(), 'Partie');
      area().setSelectionRange(0, 6);
      await click(one('insert-subheading'));
      expect(area().value).toBe('## Partie');
      type(area(), 'Partie');
      area().setSelectionRange(0, 6);
      await click(one('insert-heading'));
      expect(area().value).toBe('# Partie');
    });

    it('edits the category and removes a tag', async () => {
      const category = await repository.createCategory({ name: 'Dev', parentId: null });
      await edit();
      const select = byId<HTMLSelectElement>('article-category');
      select.value = category.id;
      select.dispatchEvent(new Event('change'));
      await click(one('editor-tag-remove'));
      await navigate('/resources');
      expect(stored(A)).toMatchObject({ categoryId: category.id, tags: [] });
    });

    it('says when there is no article to edit', async () => {
      await render(`/resources/${fakeResourceId(999)}/edit`);
      expect(one('editor-absent').textContent).toContain("Cet article n'existe plus");
    });
  });

  describe('table of contents', () => {
    const entries = () => [
      ...el.querySelectorAll<HTMLButtonElement>('[data-testid="article-outline-entry"]'),
    ];
    const listed = () =>
      entries().map((e) => (e.closest('li')!.classList.contains('pl-3') ? '>' : '') + e.title);
    const titles = (selector: string) => [
      ...el.querySelectorAll<HTMLElement>(`.hb-markdown > ${selector}`),
    ];
    const body = (id: string, text: string) =>
      repository.updateArticle(id, {
        title: id === A ? 'Alpha' : 'Bravo',
        body: text,
        categoryId: null,
        tags: [],
      });

    it('lists the sections and the level below, before the article', async () => {
      await body(A, '# Un\n\n## Détail\n\n### Trop bas\n\n# Deux\n\n# Trois');
      await render(`/resources/${A}`);
      expect(listed()).toEqual(['Un', '>Détail', 'Deux', 'Trois']);
      const nav = one('article-outline');
      expect(nav.localName).toBe('nav');
      expect(nav.textContent).toContain('Sommaire');
      expect(
        nav.compareDocumentPosition(query('app-markdown-view')!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it('lists nothing for two sections', async () => {
      await body(A, '## Un\n\n### a\n\n### b\n\n## Deux');
      await render(`/resources/${A}`);
      expect(find('article-outline')).toBeNull();
    });

    it('counts under a lone title, without the empty or quoted ones', async () => {
      await body(A, '# Titre\n\n## Un\n\n##\n\n> ## Cité\n\n## Deux\n\n## Trois');
      await render(`/resources/${A}`);
      expect(listed()).toEqual(['Un', 'Deux', 'Trois']);
    });

    it('gives the focus to the right title, without touching the address or the history', async () => {
      await body(A, '## Même\n\n## Même\n\n## Fin');
      await render(`/resources/${A}`);
      const headings = titles('h3');
      const scrolled: Element[] = [];
      for (const heading of headings) heading.scrollIntoView = () => void scrolled.push(heading);
      const location = TestBed.inject(Location);
      const before = [url(), location.path(), history.length, JSON.stringify(location.getState())];
      const navigations = vi.spyOn(TestBed.inject(Router), 'navigateByUrl');

      await click(entries()[1]!);
      expect(document.activeElement).toBe(headings[1]);
      expect(headings[1]!.getAttribute('tabindex')).toBe('-1');
      await click(entries()[0]!);
      expect(document.activeElement).toBe(headings[0]);
      expect(scrolled).toEqual([headings[1], headings[0]]);
      expect([url(), location.path(), history.length, JSON.stringify(location.getState())]).toEqual(
        before,
      );
      expect(navigations).not.toHaveBeenCalled();
    });

    it('drops the highlight when the page is left', async () => {
      await body(A, '## Un\n\n## Deux\n\n## Trois');
      await render(`/resources/${A}`);
      const heading = titles('h3')[0]!;
      await click(entries()[0]!);
      expect(heading.classList).toContain('hb-heading-target');
      await TestBed.inject(Router).navigateByUrl('/resources');
      expect(heading.classList).not.toContain('hb-heading-target');
    });

    it('highlights the title reached, one at a time, for two seconds', async () => {
      await body(A, '## Un\n\n## Deux\n\n## Trois');
      await render(`/resources/${A}`);
      const headings = titles('h3');
      const lit = () => headings.map((h) => h.classList.contains('hb-heading-target'));
      vi.useFakeTimers();
      try {
        entries()[0]!.click();
        entries()[1]!.click();
        expect(lit()).toEqual([false, true, false]);
        await vi.advanceTimersByTimeAsync(HEADING_HIGHLIGHT_MS - 500);
        // A second click starts the two seconds again.
        const measured: boolean[][] = [];
        Object.defineProperty(headings[1]!, 'offsetWidth', {
          get: () => measured.push(lit()),
        });
        entries()[1]!.click();
        // The style is read without the class: otherwise the animation would not start again.
        expect(measured).toEqual([[false, false, false]]);
        await vi.advanceTimersByTimeAsync(HEADING_HIGHLIGHT_MS - 1);
        expect(lit()).toEqual([false, true, false]);
        await vi.advanceTimersByTimeAsync(1);
        expect(lit()).toEqual([false, false, false]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('drops the highlight when another article is loaded', async () => {
      await body(A, '## Un\n\n## Deux\n\n## Trois');
      await render(`/resources/${A}`);
      const heading = titles('h3')[0]!;
      await click(entries()[0]!);
      expect(heading.classList).toContain('hb-heading-target');
      await navigate(`/resources/${B}`);
      expect(heading.classList).not.toContain('hb-heading-target');
    });

    it('ignores a title that is no longer in the page', async () => {
      await body(A, '## Un\n\n## Deux\n\n## Trois');
      await render(`/resources/${A}`);
      const heading = titles('h3')[0]!;
      heading.remove();
      await click(entries()[0]!);
      expect(heading.hasAttribute('tabindex')).toBe(false);
    });

    it('is emptied when another article is loaded', async () => {
      await body(A, '## Un\n\n## Deux\n\n## Trois');
      await render(`/resources/${A}`);
      expect(entries()).toHaveLength(3);
      const held = hold('getArticle');
      await navigate(`/resources/${B}`);
      expect(find('article-outline')).toBeNull();
      held[0]!.release();
      await flush();
      expect(find('article-outline')).toBeNull();
    });
  });
});
