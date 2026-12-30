import { Location } from '@angular/common';
import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { DataError, SETTINGS_REPOSITORY } from '../../data';
import type { ResourceSearchPage } from '../../data/resources';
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
