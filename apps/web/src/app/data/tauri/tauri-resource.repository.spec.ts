import { invoke, isTauri } from '@tauri-apps/api/core';
import { TauriResourceRepository } from './tauri-resource.repository';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

const ID = '00000000-0000-4000-8000-000000000001';
const ARTICLE_ID = '00000000-0000-4000-8000-000000000002';
const AT = '2026-12-30T10:00:00.000Z';
const CATEGORY = { id: ID, parentId: null, name: 'Été', createdAt: AT, updatedAt: AT };
const HEAD = {
  id: ARTICLE_ID,
  title: 'Été',
  categoryId: null,
  tags: ['été'],
  createdAt: AT,
  updatedAt: AT,
};
const SUMMARY = { ...HEAD, pins: [{ view: 'all', pinnedAt: AT }] };
const ARTICLE = { ...HEAD, body: 'b', images: [] };
const IMAGE = { id: ID, path: `images/${ID}.webp`, width: 2, height: 3, byteSize: 4 };
// Decomposed (NFD) input, composed (NFC) expectation.
const NFD = 'Été'.normalize('NFD');
const NFC = 'Été'.normalize('NFC');

describe('TauriResourceRepository', () => {
  let repo: TauriResourceRepository;

  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(isTauri).mockReturnValue(true);
    repo = new TauriResourceRepository(() => ID);
  });

  const answer = (value: unknown) => vi.mocked(invoke).mockResolvedValue(value);

  it('category commands send exact arguments, names in NFC', async () => {
    answer([CATEGORY]);
    expect(await repo.listCategories()).toEqual([CATEGORY]);
    expect(invoke).toHaveBeenLastCalledWith('resource_category_list', {});

    answer(CATEGORY);
    await repo.createCategory({ parentId: null, name: NFD });
    expect(invoke).toHaveBeenLastCalledWith('resource_category_create', {
      input: { id: ID, parentId: null, name: NFC },
    });
    await repo.updateCategory(ID, { parentId: ARTICLE_ID, name: NFD });
    expect(invoke).toHaveBeenLastCalledWith('resource_category_update', {
      id: ID,
      input: { parentId: ARTICLE_ID, name: NFC },
    });

    answer(false);
    expect(await repo.removeCategory(ID)).toBe(false);
    expect(invoke).toHaveBeenLastCalledWith('resource_category_delete', { id: ID });
  });

  it('article commands send exact arguments, titles and tags in NFC, body as typed', async () => {
    answer([SUMMARY]);
    expect(await repo.listArticles()).toEqual([SUMMARY]);
    expect(invoke).toHaveBeenLastCalledWith('resource_article_list', {});

    answer(SUMMARY);
    await repo.createArticle({ id: ARTICLE_ID, title: NFD, categoryId: null });
    expect(invoke).toHaveBeenLastCalledWith('resource_article_create', {
      input: { id: ARTICLE_ID, title: NFC, categoryId: null },
    });
    const extra = { title: NFD, body: NFD, categoryId: ID, tags: [NFD], extra: 1 };
    await repo.updateArticle(ARTICLE_ID, extra);
    expect(invoke).toHaveBeenLastCalledWith('resource_article_update', {
      id: ARTICLE_ID,
      input: { title: NFC, body: NFD, categoryId: ID, tags: [NFC] },
    });

    answer(true);
    expect(await repo.removeArticle(ARTICLE_ID)).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith('resource_article_delete', { id: ARTICLE_ID });
  });

  it('getArticle returns the article, or null when it does not exist', async () => {
    answer(ARTICLE);
    expect(await repo.getArticle(ARTICLE_ID)).toEqual(ARTICLE);
    expect(invoke).toHaveBeenLastCalledWith('resource_article_get', { id: ARTICLE_ID });
    vi.mocked(invoke).mockRejectedValue({ kind: 'not_found' });
    expect(await repo.getArticle(ARTICLE_ID)).toBeNull();
    vi.mocked(invoke).mockRejectedValue({ kind: 'busy' });
    await expect(repo.getArticle(ARTICLE_ID)).rejects.toMatchObject({ kind: 'busy' });
  });

  it('setPinned sends the view and the wanted state', async () => {
    answer(SUMMARY);
    expect(await repo.setPinned(ARTICLE_ID, 'all', true)).toEqual(SUMMARY);
    expect(invoke).toHaveBeenLastCalledWith('resource_article_pin', {
      id: ARTICLE_ID,
      view: 'all',
      pinned: true,
    });
    await repo.setPinned(ARTICLE_ID, ID, false);
    expect(invoke).toHaveBeenLastCalledWith('resource_article_pin', {
      id: ARTICLE_ID,
      view: ID,
      pinned: false,
    });
    vi.mocked(invoke).mockRejectedValue({ kind: 'limit_reached' });
    await expect(repo.setPinned(ARTICLE_ID, 'none', true)).rejects.toMatchObject({
      kind: 'forbidden',
    });
  });

  it('searchPage', async () => {
    answer({ documents: [], next: null });
    expect(await repo.searchPage(null)).toEqual({ documents: [], next: null });
    expect(invoke).toHaveBeenLastCalledWith('resource_search_page', { after: null });
  });

  it('addImage sends the raw bytes with the two headers', async () => {
    answer(IMAGE);
    const bytes = new Uint8Array([9, 8]);
    expect(await repo.addImage(ARTICLE_ID, bytes)).toEqual(IMAGE);
    expect(invoke).toHaveBeenLastCalledWith('resource_image_add', bytes, {
      headers: { 'x-hb-image-id': ID, 'x-hb-article-id': ARTICLE_ID },
    });
  });

  it('readImage returns the raw bytes', async () => {
    const buffer = new Uint8Array([1, 2]).buffer;
    answer(buffer);
    expect(await repo.readImage(ID)).toBe(buffer);
    expect(invoke).toHaveBeenLastCalledWith('resource_image_read', { id: ID });
  });

  it('revalidates responses and translates storage errors', async () => {
    answer({ ...SUMMARY, extra: 1 });
    await expect(repo.updateArticle(ARTICLE_ID, ARTICLE)).rejects.toMatchObject({
      kind: 'corrupt_data',
    });
    vi.mocked(invoke).mockRejectedValue({ kind: 'storage' });
    await expect(repo.readImage(ID)).rejects.toMatchObject({ kind: 'storage' });
  });

  it('is unavailable outside Tauri', async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    await expect(repo.listArticles()).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(repo.addImage(ARTICLE_ID, new Uint8Array())).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});
