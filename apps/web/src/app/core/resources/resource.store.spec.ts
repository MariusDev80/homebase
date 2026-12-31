import { TestBed } from '@angular/core/testing';
import { DataError } from '../../data';
import { RESOURCE_REPOSITORY } from '../../data/resources.tokens';
import { FakeResourceRepository, fakeResourceId } from '../testing/fake-resource.repository';
import { ManualClock } from '../time/testing/manual-clock';
import { ResourceChanges, type ResourceChange } from './resource-changes';
import { ResourceStore } from './resource.store';

const ARTICLE = fakeResourceId(900);

describe('ResourceStore (CA-R4-3)', () => {
  let clock: ManualClock;
  let repo: FakeResourceRepository;
  let published: ResourceChange[];

  const flush = () => new Promise<void>((resolve) => setTimeout(resolve));

  function inject(): ResourceStore {
    TestBed.configureTestingModule({
      providers: [{ provide: RESOURCE_REPOSITORY, useValue: repo }],
    });
    TestBed.inject(ResourceChanges).subscribe((change) => published.push(change));
    return TestBed.inject(ResourceStore);
  }

  async function create(): Promise<ResourceStore> {
    const store = inject();
    await flush();
    return store;
  }

  const titles = (store: ResourceStore) => [...(store.articleTitles()?.entries() ?? [])];

  beforeEach(() => {
    clock = new ManualClock('2026-12-30T10:00:00.000Z');
    repo = new FakeResourceRepository(clock);
    published = [];
  });

  it('reads both lists at first use; titles are null until then', async () => {
    await repo.createArticle({ id: ARTICLE, title: 'A', categoryId: null });
    const store = inject();
    expect(store.status()).toBe('loading');
    expect(store.articleTitles()).toBeNull();
    await flush();
    expect(store.status()).toBe('ready');
    expect(titles(store)).toEqual([[ARTICLE, 'A']]);
    expect(published).toEqual([]);
  });

  it('exposes a failed read without rejecting, and recovers', async () => {
    repo.failNext(new DataError('unavailable', 'no'));
    const store = await create();
    expect(store.status()).toBe('error');
    expect(store.error()?.kind).toBe('unavailable');
    expect(store.articleTitles()).toBeNull();
    await store.reload();
    expect(store.status()).toBe('ready');
    expect(store.error()).toBeNull();
  });

  it('applies category writes without announcing them: no article changes', async () => {
    const store = await create();
    const category = await store.createCategory({ parentId: null, name: 'A' });
    expect(store.categories()).toEqual([category]);
    await store.updateCategory(category.id, { parentId: null, name: 'B' });
    expect(store.categories().map((c) => c.name)).toEqual(['B']);
    expect(published).toEqual([]);
  });

  it('re-reads both lists after a category removal, and publishes once', async () => {
    const store = await create();
    const category = await store.createCategory({ parentId: null, name: 'A' });
    await store.createArticle({ id: ARTICLE, title: 'T', categoryId: category.id });
    published.length = 0;
    const reads = { ...repo.calls };
    expect(await store.removeCategory(category.id)).toBe(true);
    expect(repo.calls.listCategories).toBe((reads.listCategories ?? 0) + 1);
    expect(repo.calls.listArticles).toBe((reads.listArticles ?? 0) + 1);
    expect(store.categories()).toEqual([]);
    expect(store.articles()[0].categoryId).toBeNull();
    expect(published).toEqual([{ kind: 'reset' }]);
  });

  it('applies article writes, titles included, most recent first, and publishes each once', async () => {
    const store = await create();
    const other = fakeResourceId(901);
    await store.createArticle({ id: ARTICLE, title: 'One', categoryId: null });
    clock.set('2026-12-30T11:00:00.000Z');
    await store.createArticle({ id: other, title: 'Two', categoryId: null });
    expect(store.articles().map((a) => a.id)).toEqual([other, ARTICLE]);
    clock.set('2026-12-30T12:00:00.000Z');
    await store.updateArticle(ARTICLE, { title: 'New', body: 'b', categoryId: null, tags: ['t'] });
    expect(store.articles().map((a) => a.id)).toEqual([ARTICLE, other]);
    expect(store.articleTitles()?.get(ARTICLE)).toBe('New');
    expect((await store.getArticle(ARTICLE))?.body).toBe('b');
    expect((await store.searchPage(null)).documents).toHaveLength(2);
    expect(await store.removeArticle(ARTICLE)).toBe(true);
    expect(store.articles().map((a) => a.id)).toEqual([other]);
    expect(store.articleTitles()?.has(ARTICLE)).toBe(false);
    expect(published).toEqual([
      { kind: 'saved', id: ARTICLE },
      { kind: 'saved', id: other },
      { kind: 'saved', id: ARTICLE },
      { kind: 'removed', id: ARTICLE },
    ]);
  });

  it('a failed write changes nothing and publishes nothing', async () => {
    const store = await create();
    const category = await store.createCategory({ parentId: null, name: 'A' });
    await store.createArticle({ id: ARTICLE, title: 'T', categoryId: null });
    published.length = 0;
    const categories = store.categories();
    const articles = store.articles();
    const input = { title: 'X', body: '', categoryId: null, tags: [] };
    const writes = [
      () => store.createCategory({ parentId: null, name: 'Z' }),
      () => store.updateCategory(category.id, { parentId: null, name: 'Z' }),
      () => store.removeCategory(category.id),
      () => store.createArticle({ id: fakeResourceId(902), title: 'Z', categoryId: null }),
      () => store.updateArticle(ARTICLE, input),
      () => store.removeArticle(ARTICLE),
    ];
    for (const write of writes) {
      repo.failNext(new DataError('storage', 'disk'));
      await expect(write()).rejects.toMatchObject({ kind: 'storage' });
    }
    expect(store.categories()).toBe(categories);
    expect(store.articles()).toBe(articles);
    expect(store.status()).toBe('ready');
    expect(published).toEqual([]);
  });

  it('applies a pin without announcing any change of article', async () => {
    const store = await create();
    await store.createArticle({ id: ARTICLE, title: 'T', categoryId: null });
    published.length = 0;
    await store.setPinned(ARTICLE, 'all', true);
    expect(store.articles()[0].pins).toEqual([{ view: 'all', pinnedAt: clock.nowIso() }]);
    await store.setPinned(ARTICLE, 'all', false);
    expect(store.articles()[0].pins).toEqual([]);
    const articles = store.articles();
    repo.failNext(new DataError('storage', 'disk'));
    await expect(store.setPinned(ARTICLE, 'all', true)).rejects.toMatchObject({ kind: 'storage' });
    expect(store.articles()).toBe(articles);
    expect(published).toEqual([]);
  });

  it('reads again when a pin lands during a read', async () => {
    await repo.createArticle({ id: ARTICLE, title: 'T', categoryId: null });
    const store = await create();
    const before = await repo.listArticles();
    let answer!: () => void;
    const late = new Promise<typeof before>((resolve) => (answer = () => resolve(before)));
    const list = vi.spyOn(repo, 'listArticles').mockReturnValueOnce(late);
    const reading = store.reload();
    await store.setPinned(ARTICLE, 'all', true);
    answer();
    await reading;
    await flush();
    expect(list).toHaveBeenCalledTimes(2);
    expect(store.articles()[0].pins).toHaveLength(1);
  });

  it('reads again when a save and a pin overlap: the older answer can come last', async () => {
    const store = await create();
    await store.createArticle({ id: ARTICLE, title: 'T', categoryId: null });
    const real = repo.updateArticle.bind(repo);
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    vi.spyOn(repo, 'updateArticle').mockImplementationOnce(async (...args) => {
      const saved = await real(...args);
      await held;
      return saved;
    });
    const saving = store.updateArticle(ARTICLE, {
      title: 'New',
      categoryId: null,
      tags: [],
      body: '',
    });
    await store.setPinned(ARTICLE, 'all', true);
    answer();
    await saving;
    await flush();
    expect(store.articles()[0].title).toBe('New');
    expect(store.articles()[0].pins).toHaveLength(1);
  });

  it('turns an unexpected failure into a DataError', async () => {
    const store = await create();
    repo.failNext(new Error('boom'));
    await expect(store.removeArticle(ARTICLE)).rejects.toMatchObject({
      name: 'DataError',
      kind: 'unknown',
    });
  });

  it('reads again when a write lands during a read', async () => {
    // The first article read is answered late, with what it saw before the write.
    let answer!: () => void;
    const late = new Promise<[]>((resolve) => (answer = () => resolve([])));
    const list = vi.spyOn(repo, 'listArticles').mockReturnValueOnce(late);
    const store = inject();
    await store.createArticle({ id: ARTICLE, title: 'T', categoryId: null });
    await flush();
    answer();
    await flush();
    expect(list).toHaveBeenCalledTimes(2);
    expect(store.articles().map((a) => a.id)).toEqual([ARTICLE]);
  });
});
