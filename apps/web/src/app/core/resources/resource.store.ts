import { Injectable, Signal, computed, inject, signal } from '@angular/core';
import { DataError } from '../../data';
import type {
  ResourceArticle,
  ResourceArticleInput,
  ResourceArticleSummary,
  ResourceCategory,
  ResourceCategoryInput,
  ResourceSearchPage,
} from '../../data/resources';
import { RESOURCE_REPOSITORY } from '../../data/resources.tokens';
import { ResourceChanges, type ResourceChange } from './resource-changes';

export type ResourceStatus = 'loading' | 'ready' | 'error';

function asDataError(error: unknown): DataError {
  return error instanceof DataError
    ? error
    : new DataError('unknown', 'Unexpected resource error', { cause: error });
}

/** Same order as `resource_article_list`: updated_at DESC, id. */
function byRecency(a: ResourceArticleSummary, b: ResourceArticleSummary): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Only caller of the repository for categories and articles (spec resources section 3). Both lists
 * are read at first use; each write applies the answer of Rust, the only writer. A write that changes
 * an article is then announced once on ResourceChanges; creating, renaming or moving a category
 * changes none. A failed write changes nothing and announces nothing. There is no optimistic write.
 */
@Injectable({ providedIn: 'root' })
export class ResourceStore {
  private readonly repository = inject(RESOURCE_REPOSITORY);
  private readonly changes = inject(ResourceChanges);

  private readonly categoriesState = signal<readonly ResourceCategory[]>([]);
  private readonly articlesState = signal<readonly ResourceArticleSummary[]>([]);
  private readonly statusState = signal<ResourceStatus>('loading');
  private readonly errorState = signal<DataError | null>(null);
  private readonly loaded = signal(false);
  private sequence = 0;
  private activeReads = 0;
  private activeArticleWrites = 0;
  private startedArticleWrites = 0;

  readonly categories: Signal<readonly ResourceCategory[]> = this.categoriesState.asReadonly();
  readonly articles: Signal<readonly ResourceArticleSummary[]> = this.articlesState.asReadonly();
  /** `loading` until a first read has succeeded or failed; `error`: the last read failed. */
  readonly status: Signal<ResourceStatus> = this.statusState.asReadonly();
  /** Failure of the last read; writes never set it. */
  readonly error: Signal<DataError | null> = this.errorState.asReadonly();
  /** Titles by article id; null as long as the list has never been read. */
  readonly articleTitles: Signal<ReadonlyMap<string, string> | null> = computed(() =>
    this.loaded()
      ? new Map(this.articlesState().map((article) => [article.id, article.title]))
      : null,
  );

  constructor() {
    void this.reload();
  }

  /** Re-reads both lists. Never rejects: a failure is exposed in `status` and `error`. */
  async reload(): Promise<void> {
    const mine = ++this.sequence;
    if (!this.loaded()) this.statusState.set('loading');
    this.activeReads++;
    try {
      const [categories, articles] = await Promise.all([
        this.repository.listCategories(),
        this.repository.listArticles(),
      ]);
      if (mine !== this.sequence) return;
      this.categoriesState.set(categories);
      this.articlesState.set(articles);
      this.loaded.set(true);
      this.errorState.set(null);
      this.statusState.set('ready');
    } catch (error) {
      if (mine !== this.sequence) return;
      this.errorState.set(asDataError(error));
      this.statusState.set('error');
    } finally {
      this.activeReads--;
    }
  }

  async createCategory(input: ResourceCategoryInput): Promise<ResourceCategory> {
    const category = await this.run(() => this.repository.createCategory(input));
    this.upsertCategory(category);
    this.rereadIfReading();
    return category;
  }

  async updateCategory(id: string, input: ResourceCategoryInput): Promise<ResourceCategory> {
    const category = await this.run(() => this.repository.updateCategory(id, input));
    this.upsertCategory(category);
    this.rereadIfReading();
    return category;
  }

  /** Rust moves the articles to the parent category: both lists are read again. */
  async removeCategory(id: string): Promise<boolean> {
    const removed = await this.run(() => this.repository.removeCategory(id));
    await this.reload();
    this.changes.notify({ kind: 'reset' });
    return removed;
  }

  /** Full article, not kept by the store. */
  getArticle(id: string): Promise<ResourceArticle | null> {
    return this.run(() => this.repository.getArticle(id));
  }

  searchPage(after: string | null): Promise<ResourceSearchPage> {
    return this.run(() => this.repository.searchPage(after));
  }

  async createArticle(input: {
    readonly id: string;
    readonly title: string;
    readonly categoryId: string | null;
  }): Promise<ResourceArticleSummary> {
    const article = await this.run(() => this.repository.createArticle(input));
    this.upsertArticle(article);
    this.written({ kind: 'saved', id: article.id });
    return article;
  }

  async updateArticle(id: string, input: ResourceArticleInput): Promise<ResourceArticleSummary> {
    const article = await this.writeArticle(() => this.repository.updateArticle(id, input));
    this.written({ kind: 'saved', id: article.id });
    return article;
  }

  async removeArticle(id: string): Promise<boolean> {
    const removed = await this.run(() => this.repository.removeArticle(id));
    this.articlesState.update((all) => all.filter((article) => article.id !== id));
    this.written({ kind: 'removed', id });
    return removed;
  }

  /** A pin changes no article content: nothing is announced on ResourceChanges. */
  async setPinned(id: string, view: string, pinned: boolean): Promise<ResourceArticleSummary> {
    const article = await this.writeArticle(() => this.repository.setPinned(id, view, pinned));
    this.rereadIfReading();
    return article;
  }

  private async run<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      throw asDataError(error);
    }
  }

  /**
   * Applies the whole summary answered by Rust. The answers of two overlapping writes (autosave
   * and pin) can arrive in any order, the last one being the older: the list is then read again.
   */
  private async writeArticle(
    action: () => Promise<ResourceArticleSummary>,
  ): Promise<ResourceArticleSummary> {
    const started = ++this.startedArticleWrites;
    const alone = this.activeArticleWrites++ === 0;
    try {
      const article = await this.run(action);
      this.upsertArticle(article);
      if (!alone || started !== this.startedArticleWrites) void this.reload();
      return article;
    } finally {
      this.activeArticleWrites--;
    }
  }

  private written(change: ResourceChange): void {
    this.changes.notify(change);
    this.rereadIfReading();
  }

  /** A read still in flight may have been answered before the commit: read again. */
  private rereadIfReading(): void {
    if (this.activeReads > 0) void this.reload();
  }

  private upsertCategory(category: ResourceCategory): void {
    this.categoriesState.update((all) => [...all.filter((c) => c.id !== category.id), category]);
  }

  private upsertArticle(article: ResourceArticleSummary): void {
    this.articlesState.update((all) =>
      [...all.filter((a) => a.id !== article.id), article].sort(byRecency),
    );
  }
}
