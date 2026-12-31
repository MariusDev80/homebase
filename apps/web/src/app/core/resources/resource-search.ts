import { DestroyRef, Injectable, inject } from '@angular/core';
import MiniSearch from 'minisearch';
import type { ResourceSearchDoc } from '../../data/resources';
import { foldTerm } from './fold';
import { ResourceChanges, type ResourceChange } from './resource-changes';
import { ResourceStore } from './resource.store';

export interface ResourceHit {
  readonly id: string;
  readonly title: string;
  readonly categoryId: string | null;
}

interface IndexedDoc {
  readonly id: string;
  readonly title: string;
  readonly tags: string;
  readonly body: string;
  readonly categoryId: string | null;
}

/**
 * Destination of a cited image or article, inline `](...)` or reference `]: ...`. Only the
 * destination is matched: the link text and a quoted title stay searchable.
 */
const CITED_TARGET =
  /\](?:\(|:)\s*<?(?:images\/[^\s)>]*|resources\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})>?/g;

/** Markdown syntax and tabs that the default tokenizer does not treat as word separators. */
const EXTRA_SEPARATORS = /[\t`~|<>]+/g;

function toIndexed({ id, title, tags, body, categoryId }: ResourceSearchDoc): IndexedDoc {
  return {
    id,
    title,
    tags: tags.join(' '),
    body: body.replace(CITED_TARGET, '] ').replace(EXTRA_SEPARATORS, ' '),
    categoryId,
  };
}

function createIndex(): MiniSearch<IndexedDoc> {
  return new MiniSearch<IndexedDoc>({
    fields: ['title', 'tags', 'body'],
    storeFields: ['title', 'categoryId'],
    processTerm: foldTerm,
    searchOptions: {
      boost: { title: 3, tags: 2 },
      prefix: (term) => term.length >= 2,
      fuzzy: (term) => (term.length >= 5 ? 0.2 : false),
      combineWith: 'AND',
    },
  });
}

/**
 * Full-text search over the articles (spec resources section 6). The index is built at the first
 * search, then kept up to date from ResourceChanges: a change is only noted, and applied by the next
 * search.
 */
@Injectable({ providedIn: 'root' })
export class ResourceSearch {
  private readonly store = inject(ResourceStore);

  private index: MiniSearch<IndexedDoc> | null = null;
  /** Articles changed since the index, or the build under way, may have read them. */
  private readonly pending = new Map<string, 'saved' | 'removed'>();
  /** Incremented by `reset`: what was read before is obsolete. */
  private generation = 0;
  /** Searches run one after the other, so there is never more than one build. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor() {
    const unsubscribe = inject(ResourceChanges).subscribe((change) => this.note(change));
    inject(DestroyRef).onDestroy(unsubscribe);
  }

  /** Best hits first. Rejects when the articles cannot be read; the next search tries again. */
  search(term: string, limit: number): Promise<ResourceHit[]> {
    if (term.trim() === '') return Promise.resolve([]);
    const hits = this.queue.then(() => this.run(term, limit));
    this.queue = hits.catch(() => undefined);
    return hits;
  }

  private note(change: ResourceChange): void {
    if (change.kind === 'reset') {
      this.generation++;
      this.index = null;
      this.pending.clear();
    } else {
      this.pending.set(change.id, change.kind);
    }
  }

  private async run(term: string, limit: number): Promise<ResourceHit[]> {
    // A `reset` while reading makes the attempt obsolete: start over.
    for (;;) {
      const generation = this.generation;
      const index = this.index ?? (await this.build(generation));
      if (index === null || !(await this.refresh(index, generation))) continue;
      return index
        .search(term)
        .slice(0, Math.max(0, limit))
        .map((hit) => ({
          id: hit.id as string,
          title: hit['title'] as string,
          categoryId: hit['categoryId'] as string | null,
        }));
    }
  }

  /** null when a `reset` happened meanwhile. A failure keeps nothing of the partial index. */
  private async build(generation: number): Promise<MiniSearch<IndexedDoc> | null> {
    // What was noted so far is committed, so the pages will contain it.
    this.pending.clear();
    const index = createIndex();
    let after: string | null = null;
    do {
      const page = await this.store.searchPage(after);
      if (generation !== this.generation) return null;
      await index.addAllAsync(page.documents.map(toIndexed));
      if (generation !== this.generation) return null;
      after = page.next;
    } while (after !== null);
    this.index = index;
    return index;
  }

  /**
   * Re-reads the saved articles and drops the removed ones. A change noted during a re-read stays
   * pending. false when a `reset` happened meanwhile.
   */
  private async refresh(index: MiniSearch<IndexedDoc>, generation: number): Promise<boolean> {
    for (const id of [...this.pending.keys()]) {
      if (this.pending.get(id) !== 'saved') continue;
      this.pending.delete(id);
      let article;
      try {
        article = await this.store.getArticle(id);
      } catch (error) {
        if (generation === this.generation && !this.pending.has(id)) this.pending.set(id, 'saved');
        throw error;
      }
      if (generation !== this.generation) return false;
      if (index.has(id)) index.discard(id);
      if (article !== null) index.add(toIndexed(article));
    }
    if (generation !== this.generation) return false;
    // Last and without any await, so that no removed article is ever returned.
    for (const [id, kind] of this.pending) {
      if (kind !== 'removed') continue;
      if (index.has(id)) index.discard(id);
      this.pending.delete(id);
    }
    return true;
  }
}
