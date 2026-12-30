import { TestBed } from '@angular/core/testing';
import { DataError } from '../../data';
import type { ResourceSearchPage } from '../../data/resources';
import { RESOURCE_REPOSITORY } from '../../data/resources.tokens';
import { FakeResourceRepository, fakeResourceId } from '../testing/fake-resource.repository';
import { ManualClock } from '../time/testing/manual-clock';
import { ResourceChanges } from './resource-changes';
import { ResourceSearch } from './resource-search';
import { ResourceStore } from './resource.store';

interface Gate {
  /** Resolves once the held call has read its answer. */
  readonly reached: Promise<void>;
  release(): void;
}

/** Pages of `pageSize` documents; a call can be held after it has read its answer. */
class PagedRepository extends FakeResourceRepository {
  pageSize = 2;
  private readonly gates = new Map<string, (() => Promise<void>)[]>();

  hold(method: 'searchPage' | 'getArticle'): Gate {
    let release!: () => void;
    let reach!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const reached = new Promise<void>((resolve) => (reach = resolve));
    const queue = this.gates.get(method) ?? [];
    queue.push(() => {
      reach();
      return released;
    });
    this.gates.set(method, queue);
    return { reached, release };
  }

  override async searchPage(after: string | null): Promise<ResourceSearchPage> {
    const all = (await super.searchPage(after)).documents;
    const documents = all.slice(0, this.pageSize);
    const next = all.length > documents.length ? (documents.at(-1)?.id ?? null) : null;
    await this.gates.get('searchPage')?.shift()?.();
    return { documents, next };
  }

  override async getArticle(id: string) {
    const article = await super.getArticle(id);
    await this.gates.get('getArticle')?.shift()?.();
    return article;
  }
}

describe('ResourceSearch', () => {
  let repo: PagedRepository;
  let search: ResourceSearch;
  let store: ResourceStore;

  async function add(
    n: number,
    title: string,
    body = '',
    extra: { tags?: string[]; categoryId?: string } = {},
  ): Promise<string> {
    const id = fakeResourceId(n);
    await repo.createArticle({ id, title, categoryId: extra.categoryId ?? null });
    await repo.updateArticle(id, {
      title,
      body,
      categoryId: extra.categoryId ?? null,
      tags: extra.tags ?? [],
    });
    return id;
  }

  const save = (id: string, title: string, body = '') =>
    store.updateArticle(id, { title, body, categoryId: null, tags: [] });

  const ids = async (term: string) => (await search.search(term, 10)).map((hit) => hit.id);

  beforeEach(() => {
    repo = new PagedRepository(new ManualClock('2026-12-30T10:00:00.000Z'));
    TestBed.configureTestingModule({
      providers: [{ provide: RESOURCE_REPOSITORY, useValue: repo }],
    });
    search = TestBed.inject(ResourceSearch);
    store = TestBed.inject(ResourceStore);
  });

  describe('matching (CA-R9-1)', () => {
    it('ignores accents, ligatures and case', async () => {
      const summer = await add(1, 'Été');
      const heart = await add(2, 'Cuisine', 'Un cœur de bœuf');
      expect(await ids('ete')).toEqual([summer]);
      expect(await ids('ÉTÉ')).toEqual([summer]);
      expect(await ids('coeur')).toEqual([heart]);
      expect(await ids('cœur')).toEqual([heart]);
    });

    it('splits words on straight and typographic apostrophes', async () => {
      const straight = await add(1, 'A', "Voir l'article");
      const curly = await add(2, 'B', 'Voir l’article');
      expect((await ids('article')).sort()).toEqual([straight, curly]);
    });

    it('ranks a title before tags, and tags before a body', async () => {
      const inBody = await add(1, 'Un', 'jardin');
      const inTags = await add(2, 'Deux', '', { tags: ['jardin'] });
      const inTitle = await add(3, 'Jardin');
      expect(await ids('jardin')).toEqual([inTitle, inTags, inBody]);
    });

    it('finds link texts and external addresses, not cited identifiers', async () => {
      const image = 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb';
      const target = 'cccccccc-4444-4555-8666-dddddddddddd';
      const id = await add(
        1,
        'Liens',
        [
          `![schéma](images/${image}.webp "légende")`,
          `[voisin](resources/${target}) et [](resources/${target})`,
          `[référence]: images/${image}.gif`,
          '[documentation](https://angular.dev/guide) puis <https://rust-lang.org/learn>',
        ].join('\n'),
      );
      for (const term of [image, 'bbbbbbbbbbbb', target, 'dddddddddddd', 'images', 'resources']) {
        expect(await ids(term), term).toEqual([]);
      }
      for (const term of ['schéma', 'légende', 'voisin', 'documentation', 'angular', 'rust']) {
        expect(await ids(term), term).toEqual([id]);
      }
    });

    it('finds words wrapped in code, table or tab syntax', async () => {
      const id = await add(
        1,
        'Code',
        'Lancer `cargo` puis ~~docker~~\n|colonne|\n\tindente\tsuite',
      );
      for (const term of ['cargo', 'docker', 'colonne', 'indente', 'suite']) {
        expect(await ids(term), term).toEqual([id]);
      }
    });

    it('requires every word, accepts a prefix and a typo', async () => {
      const id = await add(1, 'Sauvegarde automatique');
      expect(await ids('sauv auto')).toEqual([id]);
      expect(await ids('sauvegrade')).toEqual([id]);
      expect(await ids('sauvegarde manuelle')).toEqual([]);
    });

    it('returns title and category, at most `limit` hits', async () => {
      const categoryId = fakeResourceId(500);
      for (let n = 1; n <= 5; n++) await add(n, `Note ${n}`, '', { categoryId });
      const hits = await search.search('note', 3);
      expect(hits).toHaveLength(3);
      expect(hits[0]).toEqual({ id: hits[0].id, title: expect.any(String), categoryId });
    });

    it('reads nothing for a blank term', async () => {
      expect(await search.search('  ', 5)).toEqual([]);
      expect(repo.calls.searchPage).toBeUndefined();
    });
  });

  describe('updates (CA-R9-2)', () => {
    it('builds once from every page, then follows creation, change and removal', async () => {
      for (let n = 1; n <= 5; n++) await add(n, `Ancien ${n}`);
      expect(await ids('ancien')).toHaveLength(5);
      expect(repo.calls.searchPage).toBe(3);

      const created = fakeResourceId(6);
      await store.createArticle({ id: created, title: 'Nouveau', categoryId: null });
      expect(await ids('nouveau')).toEqual([created]);

      await save(fakeResourceId(1), 'Renommé');
      expect(await ids('renomme')).toEqual([fakeResourceId(1)]);
      expect(await ids('ancien')).toHaveLength(4);

      await store.removeArticle(fakeResourceId(2));
      expect(await ids('ancien')).toHaveLength(3);
      expect(repo.calls.searchPage).toBe(3);
      expect(repo.calls.getArticle).toBe(2);
    });

    it('applies changes made during the build', async () => {
      const changed = await add(1, 'Avant');
      const removed = await add(2, 'Condamné');
      await add(3, 'Autre');
      const gate = repo.hold('searchPage');
      const running = search.search('avant', 10);
      await gate.reached;
      await save(changed, 'Après');
      await store.removeArticle(removed);
      await store.createArticle({ id: fakeResourceId(0), title: 'Inséré', categoryId: null });
      gate.release();
      expect(await running).toEqual([]);
      expect(await ids('apres')).toEqual([changed]);
      expect(await ids('condamne')).toEqual([]);
      expect(await ids('insere')).toEqual([fakeResourceId(0)]);
    });

    it('rebuilds when a reset happens during the build', async () => {
      const id = await add(1, 'Avant');
      const gate = repo.hold('searchPage');
      const running = search.search('apres', 10);
      await gate.reached;
      await repo.updateArticle(id, { title: 'Après', body: '', categoryId: null, tags: [] });
      TestBed.inject(ResourceChanges).notify({ kind: 'reset' });
      gate.release();
      expect((await running).map((hit) => hit.id)).toEqual([id]);
      expect(repo.calls.searchPage).toBe(2);
    });

    it('rebuilds after a reset, including one during a re-read', async () => {
      const id = await add(1, 'Avant');
      await ids('avant');
      TestBed.inject(ResourceChanges).notify({ kind: 'reset' });
      await ids('avant');
      expect(repo.calls.searchPage).toBe(2);

      await save(id, 'Milieu');
      const gate = repo.hold('getArticle');
      const running = search.search('apres', 10);
      await gate.reached;
      await repo.updateArticle(id, { title: 'Après', body: '', categoryId: null, tags: [] });
      TestBed.inject(ResourceChanges).notify({ kind: 'reset' });
      gate.release();
      expect((await running).map((hit) => hit.id)).toEqual([id]);
      expect(repo.calls.searchPage).toBe(3);
    });

    it('does not return an article removed during its re-read', async () => {
      const id = await add(1, 'Avant');
      await ids('avant');
      await save(id, 'Après');
      const gate = repo.hold('getArticle');
      const running = search.search('apres', 10);
      await gate.reached;
      await store.removeArticle(id);
      gate.release();
      expect(await running).toEqual([]);
    });

    it('re-reads again an article saved during its re-read', async () => {
      const id = await add(1, 'Avant');
      await ids('avant');
      await save(id, 'Milieu');
      const gate = repo.hold('getArticle');
      const running = search.search('milieu', 10);
      await gate.reached;
      await save(id, 'Après');
      gate.release();
      await running;
      expect(await ids('apres')).toEqual([id]);
      expect(await ids('milieu')).toEqual([]);
    });

    it('drops an article that is gone when re-read', async () => {
      const id = await add(1, 'Fantôme');
      await ids('fantome');
      await repo.removeArticle(id);
      TestBed.inject(ResourceChanges).notify({ kind: 'saved', id });
      expect(await ids('fantome')).toEqual([]);
    });

    it('shares one build between simultaneous searches', async () => {
      const id = await add(1, 'Commun');
      const [first, second] = await Promise.all([ids('commun'), ids('commun')]);
      expect(first).toEqual([id]);
      expect(second).toEqual([id]);
      expect(repo.calls.searchPage).toBe(1);
    });

    it('discards a partial index on failure and builds again next time', async () => {
      for (let n = 1; n <= 3; n++) await add(n, `Essai ${n}`);
      const gate = repo.hold('searchPage');
      const running = search.search('essai', 10);
      const outcome = expect(running).rejects.toMatchObject({ kind: 'unavailable' });
      await gate.reached;
      repo.failNext(new DataError('unavailable', 'no'));
      gate.release();
      await outcome;
      expect(await ids('essai')).toHaveLength(3);
      expect(repo.calls.searchPage).toBe(4);
    });

    it('keeps an article to re-read when the re-read fails', async () => {
      const id = await add(1, 'Avant');
      await ids('avant');
      await save(id, 'Après');
      await new Promise((resolve) => setTimeout(resolve));
      repo.failNext(new DataError('unavailable', 'no'));
      await expect(search.search('apres', 10)).rejects.toMatchObject({ kind: 'unavailable' });
      expect(await ids('apres')).toEqual([id]);
      expect(repo.calls.searchPage).toBe(1);
    });
  });
});
