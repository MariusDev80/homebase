import { Location } from '@angular/common';
import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { DataError, SETTINGS_REPOSITORY } from '../../data';
import type { ResourceArticleSummary, ResourceSearchPage } from '../../data/resources';
import { RESOURCE_REPOSITORY } from '../../data/resources.tokens';
import { ResourceStore } from '../../core/resources/resource.store';
import { provideAppI18n } from '../../core/i18n';
import { AppLock } from '../../core/lock';
import {
  fakeResourceId,
  FakeResourceRepository,
} from '../../core/testing/fake-resource.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { SYSTEM_TIME_ZONE_READER } from '../../core/time';
import { RESOURCE_ROUTES } from './resources.routes';

describe('ResourcesPage', () => {
  let repository: FakeResourceRepository;
  let harness: RouterTestingHarness;
  let el: HTMLElement;

  const all = <T extends HTMLElement = HTMLElement>(testId: string): T[] =>
    Array.from(el.querySelectorAll<T>(`[data-testid="${testId}"]`));
  const one = <T extends HTMLElement = HTMLElement>(testId: string): T => {
    const found = all<T>(testId)[0];
    if (!found) throw new Error(`missing ${testId}`);
    return found;
  };
  const byId = <T extends HTMLElement = HTMLInputElement>(id: string): T =>
    el.querySelector<T>(`#${id}`) as T;
  const titles = (): string[] => all('article-link').map((a) => a.textContent?.trim() ?? '');
  const url = (): string => TestBed.inject(Router).url;

  async function flush(): Promise<void> {
    for (let i = 0; i < 3; i++) {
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

  async function type(input: HTMLInputElement | HTMLSelectElement, value: string): Promise<void> {
    input.value = value;
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input'));
    await flush();
  }

  async function submit(testId: string): Promise<void> {
    one(testId).dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
  }

  /** dev > web > css, home; one article in dev, css, home and one without category. */
  async function seed(): Promise<void> {
    const dev = await repository.createCategory({ name: 'Dev', parentId: null });
    const web = await repository.createCategory({ name: 'Web', parentId: dev.id });
    const css = await repository.createCategory({ name: 'CSS', parentId: web.id });
    const home = await repository.createCategory({ name: 'Maison', parentId: null });
    const rows: [string, string | null, string[]][] = [
      ['Alpha', dev.id, ['outil']],
      ['Bravo', css.id, []],
      ['Charlie', home.id, ['outil']],
      ['Delta', null, ['outil']],
    ];
    for (const [index, [title, categoryId, tags]] of rows.entries()) {
      const id = fakeResourceId(100 + index);
      await repository.createArticle({ id, title, categoryId });
      await repository.updateArticle(id, { title, body: '', categoryId, tags });
    }
  }

  const categoryId = (name: string): string =>
    repository.categories.find((c) => c.name === name)?.id ?? '';
  const filterLink = (name: string): HTMLElement =>
    el.querySelector<HTMLElement>(`[data-category-id="${categoryId(name)}"]`) as HTMLElement;
  const row = (name: string): HTMLElement =>
    el.querySelector<HTMLElement>(`[data-category-row="${categoryId(name)}"]`) as HTMLElement;
  const inRow = <T extends HTMLElement = HTMLButtonElement>(name: string, testId: string): T =>
    row(name).querySelector<T>(`[data-testid="${testId}"]`) as T;

  async function render(path = '/resources'): Promise<void> {
    await TestBed.inject(ApplicationInitStatus).donePromise;
    harness = await RouterTestingHarness.create(path);
    // Set up by the initial navigation in the application: needed for the browser back.
    TestBed.inject(Router).setUpLocationChangeListener();
    el = harness.fixture.nativeElement as HTMLElement;
    document.body.appendChild(el);
    await flush();
  }

  beforeEach(() => {
    repository = new FakeResourceRepository();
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

  afterEach(() => el?.remove());

  describe('list and filters', () => {
    beforeEach(seed);

    it('shows the articles with their path, tags and date, and the counts', async () => {
      await render();
      expect(titles()).toHaveLength(4);
      const bravo = all('article-row').find((r) => r.textContent?.includes('Bravo'));
      expect(bravo?.querySelector('[data-testid="article-path"]')?.textContent).toBe(
        'Dev › Web › CSS',
      );
      expect(bravo?.querySelector('[data-testid="article-date"]')?.textContent).toContain(
        'Modifié',
      );
      expect(filterLink('Dev').textContent?.replace(/\s+/g, ' ').trim()).toBe('Dev2');
      expect(one('filter-uncategorized').textContent?.replace(/\s+/g, '')).toBe('Sanscatégorie1');
      expect(one('filter-tag').textContent?.replace(/\s+/g, '')).toBe('outil3');
      expect(one('filter-all').getAttribute('aria-current')).toBe('page');
      expect(one('article-link').getAttribute('href')).toContain('/resources/');
      expect(el.querySelector('[role="tree"]')).toBeNull();
    });

    it('combines the filters, keeps them in the URL and follows the browser back', async () => {
      await render();
      await click(filterLink('Dev'));
      expect(url()).toBe(`/resources?category=${categoryId('Dev')}`);
      expect(titles().sort()).toEqual(['Alpha', 'Bravo']);
      expect(filterLink('Dev').getAttribute('aria-current')).toBe('page');
      expect(document.activeElement).toBe(filterLink('Dev'));
      expect(one('resources-new').getAttribute('href')).toBe(
        `/resources/new?category=${categoryId('Dev')}`,
      );

      await click(one('filter-tag'));
      expect(titles()).toEqual(['Alpha']);
      expect(url()).toContain('tag=outil');
      expect(url()).toContain('category=');

      TestBed.inject(Location).back();
      await flush();
      expect(titles().sort()).toEqual(['Alpha', 'Bravo']);
      TestBed.inject(Location).back();
      await flush();
      expect(titles()).toHaveLength(4);
    });

    it('removes a tag by following it again, and the category with "Tous"', async () => {
      await render(`/resources?category=none&tag=outil`);
      expect(titles()).toEqual(['Delta']);
      await click(one('filter-tag'));
      expect(url()).toBe('/resources?category=none');
      await click(one('filter-all'));
      expect(url()).toBe('/resources');
    });

    it('ignores unknown values, with "Tous" selected', async () => {
      await render('/resources?category=nope&tag=nope');
      expect(titles()).toHaveLength(4);
      expect(one('filter-all').getAttribute('aria-current')).toBe('page');
      expect(one('resources-new').getAttribute('href')).toBe('/resources/new');
      expect(one('resources-new').classList).toContain('btn');
      expect(one('resources-new').classList).not.toContain('btn-primary');
    });

    it('says that nothing matches, and offers every article again', async () => {
      await render(`/resources?category=${categoryId('Web')}&tag=outil`);
      expect(one('resources-no-result').textContent).toContain('Aucun article ne correspond');
      await click(one('resources-show-all'));
      expect(titles()).toHaveLength(4);
      expect(document.activeElement).toBe(el.querySelector('h1'));
    });

    it('refuses every navigation under the lock, filters included', async () => {
      await render();
      TestBed.inject(AppLock).lock('restore');
      await click(filterLink('Dev'));
      expect(url()).toBe('/resources');
      await click(one('filter-tag'));
      expect(url()).toBe('/resources');
      await TestBed.inject(Router).navigateByUrl('/elsewhere');
      expect(url()).toBe('/resources');
    });
  });

  describe('pins', () => {
    beforeEach(seed);

    const rowOf = (title: string): HTMLElement => {
      const found = all('article-row').find(
        (r) => r.querySelector('[data-testid="article-link"]')?.textContent?.trim() === title,
      );
      if (!found) throw new Error(`no row ${title}`);
      return found;
    };
    const pin = (title: string): HTMLButtonElement =>
      rowOf(title).querySelector<HTMLButtonElement>('[data-testid="article-pin"]')!;
    const status = (): string => one('resources-pin-status').textContent?.trim() ?? '';
    const pinnedTitles = (): string[] =>
      titles().filter((t) => rowOf(t).querySelector('[data-testid="article-pinned"]'));
    const id = (n: number): string => fakeResourceId(100 + n);

    it('pins in "Tous": first, marked, focused and announced; then unpins', async () => {
      await render();
      const before = titles();
      const last = before[before.length - 1];
      expect(pin(last).getAttribute('aria-label')).toBe(`Épingler ${last} dans Tous`);
      expect(pin(last).getAttribute('aria-pressed')).toBe('false');
      await click(pin(last));
      expect(titles()).toEqual([last, ...before.slice(0, -1)]);
      expect(pinnedTitles()).toEqual([last]);
      expect(pin(last).getAttribute('aria-pressed')).toBe('true');
      expect(pin(last).getAttribute('aria-label')).toBe(`Désépingler ${last} de Tous`);
      expect(document.activeElement).toBe(pin(last));
      expect(status()).toBe(`${last} épinglé dans Tous`);

      await click(pin(last));
      expect(titles()).toEqual(before);
      expect(pinnedTitles()).toEqual([]);
      expect(document.activeElement).toBe(pin(last));
      expect(status()).toBe(`${last} désépinglé de Tous`);
    });

    it('keeps the views independent, a subcategory article included', async () => {
      await render(`/resources?category=${categoryId('Dev')}`);
      const before = titles();
      const second = before[1];
      await click(pin(second));
      expect(titles()).toEqual([second, before[0]]);
      expect(status()).toBe(`${second} épinglé dans Dev`);
      expect(pin('Bravo').getAttribute('aria-label')).toContain('Dev');
      await click(filterLink('Dev'));
      await click(one('filter-all'));
      expect(pinnedTitles()).toEqual([]);
      expect(status()).toBe('');
      await click(one('filter-uncategorized'));
      expect(pinnedTitles()).toEqual([]);
      await click(pin('Delta'));
      expect(status()).toBe('Delta épinglé dans Sans catégorie');
      await click(one('filter-all'));
      expect(pinnedTitles()).toEqual([]);
      await click(filterLink('Dev'));
      expect(titles()[0]).toBe(second);
      expect(pinnedTitles()).toEqual([second]);
    });

    it('puts a subcategory article first in the parent only', async () => {
      await render(`/resources?category=${categoryId('Dev')}`);
      await click(pin('Bravo'));
      expect(titles()[0]).toBe('Bravo');
      expect(repository.articles.find((a) => a.title === 'Bravo')?.categoryId).toBe(
        categoryId('CSS'),
      );
      await click(filterLink('CSS'));
      expect(pinnedTitles()).toEqual([]);
    });

    it('applies the tag and search filters to the pinned rows too', async () => {
      await repository.setPinned(id(1), 'all', true); // Bravo, without tag
      await render('/resources?tag=outil');
      expect(titles()).not.toContain('Bravo');
      await click(one('filter-tag'));
      expect(titles()[0]).toBe('Bravo');
      await type(one<HTMLInputElement>('resources-search'), 'alpha');
      expect(titles()).toEqual(['Alpha']);
    });

    it('does not search again for a pin', async () => {
      await render('/resources?q=alpha');
      const search = vi.spyOn(repository, 'searchPage');
      const spy = vi.spyOn(TestBed.inject(ResourceStore), 'setPinned');
      await click(pin('Alpha'));
      expect(spy).toHaveBeenCalledWith(id(0), 'all', true);
      expect(search).not.toHaveBeenCalled();
      expect(all('resources-searching')).toHaveLength(0);
    });

    it('runs one command at a time per article', async () => {
      await render();
      let answer!: (article: ResourceArticleSummary) => void;
      const spy = vi
        .spyOn(repository, 'setPinned')
        .mockReturnValue(new Promise((resolve) => (answer = resolve)));
      await click(pin('Alpha'));
      expect(pin('Alpha').getAttribute('aria-disabled')).toBe('true');
      expect(document.activeElement).toBe(pin('Alpha'));
      await click(pin('Alpha'));
      expect(spy).toHaveBeenCalledTimes(1);
      answer((await repository.listArticles()).find((a) => a.id === id(0))!);
      await flush();
      expect(pin('Alpha').getAttribute('aria-disabled')).toBeNull();
    });

    it('ignores the second click of a double click, on whichever row it lands', async () => {
      await render();
      const before = titles();
      await click(pin(before[2]));
      for (const title of [before[1], before[2]]) {
        pin(title).dispatchEvent(new MouseEvent('click', { detail: 2, bubbles: true }));
        await flush();
      }
      expect(pinnedTitles()).toEqual([before[2]]);
    });

    it('ignores the pin of a moved category until it comes back (P-D7)', async () => {
      await render(`/resources?category=${categoryId('Dev')}`);
      await click(pin('Bravo'));
      const store = TestBed.inject(ResourceStore);
      const web = repository.categories.find((c) => c.name === 'Web')!;
      await store.updateCategory(web.id, { name: 'Web', parentId: null });
      await flush();
      expect(titles()).toEqual(['Alpha']);
      await store.updateCategory(web.id, { name: 'Web', parentId: web.parentId });
      await flush();
      expect(pinnedTitles()).toEqual(['Bravo']);
    });

    it('leaves the focus alone when it moved elsewhere meanwhile', async () => {
      await render();
      await click(pin('Delta'));
      const heading = el.querySelector('h1')!;
      const real = repository.setPinned.bind(repository);
      vi.spyOn(repository, 'setPinned').mockImplementationOnce(async (...args) => {
        heading.focus();
        return real(...args);
      });
      await click(pin('Alpha'));
      expect(document.activeElement).toBe(heading);
    });

    it('refuses the 21st pin of a view with its number, until the next action', async () => {
      for (let i = 0; i < 20; i++) {
        const other = fakeResourceId(200 + i);
        await repository.createArticle({ id: other, title: `Extra ${i}`, categoryId: null });
        await repository.setPinned(other, 'all', true);
      }
      await render();
      await click(pin('Alpha'));
      expect(one('resources-pin-error').textContent).toContain('Limite de 20');
      expect(pinnedTitles()).not.toContain('Alpha');
      expect(document.activeElement).toBe(pin('Alpha'));
      await click(pin('Extra 0'));
      expect(all('resources-pin-error')).toHaveLength(0);
    });

    it.each([
      ['unavailable', 'hors Homebase'],
      ['storage', "L'épinglage a échoué"],
    ] as const)('reports %s, cleared by a change of view', async (kind, text) => {
      await render();
      repository.failNext(new DataError(kind, 'boom'));
      await click(pin('Alpha'));
      expect(one('resources-pin-error').textContent).toContain(text);
      expect(status()).toBe('');
      await click(filterLink('Dev'));
      expect(all('resources-pin-error')).toHaveLength(0);
      await click(one('filter-all'));
      expect(all('resources-pin-error')).toHaveLength(0);
    });

    it('reads the list again when the article is gone', async () => {
      await render();
      await repository.removeArticle(id(0));
      await click(pin('Alpha'));
      expect(titles()).not.toContain('Alpha');
      expect(one('resources-pin-error').textContent).toContain("n'existe plus");
      expect(document.activeElement).toBe(el.querySelector('h1'));
    });

    it('shows no error and moves no focus once the view has changed', async () => {
      await render();
      let fail!: (error: unknown) => void;
      vi.spyOn(repository, 'setPinned').mockReturnValue(
        new Promise((_, reject) => (fail = reject)),
      );
      await click(pin('Alpha'));
      await click(filterLink('Dev'));
      fail(new DataError('storage', 'disk'));
      await flush();
      expect(all('resources-pin-error')).toHaveLength(0);
      expect(document.activeElement).toBe(filterLink('Dev'));
    });
  });

  describe('search field', () => {
    beforeEach(seed);
    const field = (): HTMLInputElement => one<HTMLInputElement>('resources-search');

    it('filters from the URL, together with the category and the tag', async () => {
      await render(`/resources?q=alpha&category=${categoryId('Dev')}&tag=outil`);
      expect(field().value).toBe('alpha');
      expect(titles()).toEqual(['Alpha']);
      await type(field(), 'bravo');
      expect(titles()).toEqual([]);
      expect(all('resources-no-result')).toHaveLength(1);
      expect(url()).toContain('tag=outil');
      expect(url()).toContain('category=');
      await click(one('resources-show-all'));
      expect(url()).toBe('/resources');
      expect(field().value).toBe('');
      expect(titles()).toHaveLength(4);
    });

    it('adds no history entry per keystroke and keeps q across filters', async () => {
      await render();
      await click(filterLink('Dev'));
      for (const value of ['b', 'br', 'bra']) await type(field(), value);
      expect(url()).toBe(`/resources?category=${categoryId('Dev')}&q=bra`);
      expect(titles()).toEqual(['Bravo']);
      await click(one('filter-all'));
      expect(url()).toBe('/resources?q=bra');
      TestBed.inject(Location).back();
      await flush();
      expect(url()).toBe(`/resources?category=${categoryId('Dev')}&q=bra`);
      TestBed.inject(Location).back();
      await flush();
      expect(url()).toBe('/resources');
      expect(field().value).toBe('');
    });

    it('keeps the filter and the field under the lock', async () => {
      await render();
      TestBed.inject(AppLock).lock('restore');
      await type(field(), 'alpha');
      expect(url()).toBe('/resources');
      expect(field().value).toBe('');
      expect(titles()).toHaveLength(4);
    });

    it('waits without saying that nothing matches', async () => {
      let answer: (page: ResourceSearchPage) => void = () => undefined;
      vi.spyOn(repository, 'searchPage').mockReturnValue(
        new Promise<ResourceSearchPage>((resolve) => (answer = resolve)),
      );
      await render('/resources?q=alpha');
      expect(one('resources-searching').textContent).toContain('Recherche');
      expect(all('resources-no-result')).toHaveLength(0);
      answer({ documents: [], next: null });
      await flush();
      expect(all('resources-searching')).toHaveLength(0);
      expect(all('resources-no-result')).toHaveLength(1);
    });

    it('says that the search failed, keeps the list and retries', async () => {
      vi.spyOn(repository, 'searchPage').mockRejectedValueOnce(new DataError('unknown', 'boom'));
      await render('/resources?q=alpha');
      expect(one('resources-search-error').textContent).toContain('a échoué');
      expect(titles()).toHaveLength(4);
      await click(one('resources-search-retry'));
      expect(all('resources-search-error')).toHaveLength(0);
      expect(titles()).toEqual(['Alpha']);
      expect(document.activeElement).toBe(field());
    });

    it('follows a written article', async () => {
      await render('/resources?q=alpha');
      await TestBed.inject(ResourceStore).removeArticle(fakeResourceId(100));
      await flush();
      expect(titles()).toEqual([]);
    });
  });

  describe('states', () => {
    it('shows the empty state', async () => {
      await render();
      expect(one('resources-empty').textContent).toContain('Aucun article');
    });

    it('shows an error with a retry that gives the focus back', async () => {
      repository.failNext(new DataError('unknown', 'boom'));
      await render();
      expect(one('resources-error').textContent).toContain('Impossible de lire');
      expect(all('resources-new')).toHaveLength(0);
      await click(one('resources-retry'));
      expect(all('resources-error')).toHaveLength(0);
      expect(all('resources-empty')).toHaveLength(1);
      expect(document.activeElement).toBe(el.querySelector('h1'));
    });

    it('explains that the application is needed, without retry', async () => {
      repository.failNext(new DataError('unavailable', 'no Tauri'));
      await render();
      expect(one('resources-error').textContent).toContain('hors Homebase');
      expect(all('resources-retry')).toHaveLength(0);
    });
  });

  describe('category manager', () => {
    beforeEach(async () => {
      await seed();
      await render();
      await click(one('resources-manage'));
    });

    it('takes the focus, and gives it back on close and on Escape', async () => {
      expect(document.activeElement).toBe(one('category-back'));
      expect(one('resources-manage').getAttribute('aria-expanded')).toBe('true');
      await click(one('category-back'));
      expect(all('category-back')).toHaveLength(0);
      expect(document.activeElement).toBe(one('resources-manage'));

      await click(one('resources-manage'));
      one('category-back').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await flush();
      expect(all('category-back')).toHaveLength(0);
      expect(document.activeElement).toBe(one('resources-manage'));
    });

    it('adds a category under a permitted parent and keeps the focus on the name', async () => {
      const options = Array.from(byId<HTMLSelectElement>('category-add-parent').options).map((o) =>
        o.textContent?.trim(),
      );
      expect(options).toEqual([
        'Aucune (premier niveau)',
        'Dev',
        'Dev › Web',
        'Dev › Web › CSS',
        'Maison',
      ]);
      await type(byId('category-add-name'), '  Git  ');
      await type(byId<HTMLSelectElement>('category-add-parent'), categoryId('Dev'));
      await submit('category-add-form');
      expect(repository.categories.find((c) => c.name === 'Git')?.parentId).toBe(categoryId('Dev'));
      expect(byId('category-add-name').value).toBe('');
      expect(document.activeElement).toBe(byId('category-add-name'));
      expect(one('category-status').textContent).toContain('Git');
    });

    it('refuses an empty name and reports a duplicate', async () => {
      await type(byId('category-add-name'), '   ');
      await submit('category-add-form');
      expect(one('category-add-error').textContent).toContain('1 à 60');
      expect(repository.calls.createCategory).toBe(4);

      await type(byId('category-add-name'), 'dev');
      await submit('category-add-form');
      expect(one('category-add-error').textContent).toContain('porte déjà ce nom');
      expect(document.activeElement).toBe(byId('category-add-name'));
    });

    it('offers only the permitted parents to a moved category', async () => {
      await click(inRow('Web', 'category-edit'));
      expect(document.activeElement).toBe(byId('category-edit-name'));
      const options = (): (string | undefined)[] =>
        Array.from(byId<HTMLSelectElement>('category-edit-parent').options).map((o) =>
          o.textContent?.trim(),
        );
      // Itself and its descendant CSS are excluded.
      expect(options()).toEqual(['Aucune (premier niveau)', 'Dev', 'Maison']);
      expect(byId<HTMLSelectElement>('category-edit-parent').value).toBe(categoryId('Dev'));
    });

    it('keeps the depth at 4 levels, subtree included', async () => {
      await type(byId('category-add-name'), 'Cave');
      await type(byId<HTMLSelectElement>('category-add-parent'), categoryId('Maison'));
      await submit('category-add-form');
      // Maison now has a subtree of 2 levels: it cannot go under CSS, which is at depth 3.
      await click(inRow('Maison', 'category-edit'));
      const labels = Array.from(byId<HTMLSelectElement>('category-edit-parent').options).map((o) =>
        o.textContent?.trim(),
      );
      expect(labels).toEqual(['Aucune (premier niveau)', 'Dev', 'Dev › Web']);
    });

    it('renames and moves, then focuses the row again; cancel and Escape too', async () => {
      await click(inRow('Web', 'category-edit'));
      await type(byId('category-edit-name'), 'Internet');
      await type(byId<HTMLSelectElement>('category-edit-parent'), categoryId('Maison'));
      await submit('category-edit-form');
      expect(repository.categories.find((c) => c.name === 'Internet')?.parentId).toBe(
        categoryId('Maison'),
      );
      expect(document.activeElement).toBe(inRow('Internet', 'category-edit'));

      await click(inRow('Internet', 'category-edit'));
      await click(one('category-edit-cancel'));
      expect(document.activeElement).toBe(inRow('Internet', 'category-edit'));

      await click(inRow('Internet', 'category-edit'));
      byId('category-edit-name').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await flush();
      expect(all('category-edit-form')).toHaveLength(0);
      expect(all('category-back')).toHaveLength(1);
      expect(document.activeElement).toBe(inRow('Internet', 'category-edit'));
    });

    it('disables and explains the deletion of a category with subcategories', async () => {
      const button = inRow('Dev', 'category-remove');
      expect(button.disabled).toBe(true);
      const hint = byId<HTMLElement>(button.getAttribute('aria-describedby') ?? '');
      expect(hint.textContent).toContain('sous-catégories');
      expect(inRow('CSS', 'category-remove').disabled).toBe(false);
    });

    it('confirms with the number of articles moved and their destination', async () => {
      await click(inRow('CSS', 'category-remove'));
      expect(one('category-confirm').textContent).toContain('Son article');
      expect(one('category-confirm').textContent).toContain('« Web »');
      expect(document.activeElement).toBe(one('category-confirm-cancel'));
      await click(one('category-confirm-cancel'));
      expect(document.activeElement).toBe(inRow('CSS', 'category-remove'));

      await click(inRow('Maison', 'category-remove'));
      expect(one('category-confirm').textContent).toContain('« Sans catégorie »');
    });

    it('deletes, moves the articles up and focuses the next row', async () => {
      await click(inRow('CSS', 'category-remove'));
      await click(one('category-confirm-remove'));
      expect(categoryId('CSS')).toBe('');
      expect(repository.articles.find((a) => a.title === 'Bravo')?.categoryId).toBe(
        categoryId('Web'),
      );
      expect(document.activeElement).toBe(inRow('Maison', 'category-edit'));
      expect(one('category-status').textContent).toContain('CSS');
    });

    it('reports a failed deletion and keeps the focus in the confirmation', async () => {
      await click(inRow('CSS', 'category-remove'));
      repository.failNext(new DataError('storage', 'disk'));
      await click(one('category-confirm-remove'));
      expect(one('category-error').textContent).toContain('a échoué');
      expect(document.activeElement).toBe(one('category-confirm-cancel'));
      expect(categoryId('CSS')).not.toBe('');
    });
  });
});
