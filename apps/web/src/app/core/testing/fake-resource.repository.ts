import { DataError, type Clock, type DataErrorKind } from '../../data';
import {
  RESOURCE_LIMITS,
  type ResourceArticle,
  type ResourceArticleInput,
  type ResourceArticleSummary,
  type ResourceCategory,
  type ResourceCategoryInput,
  type ResourceImage,
  type ResourcePin,
  type ResourceRepository,
  type ResourceSearchPage,
} from '../../data/resources';
import { ManualClock } from '../time/testing/manual-clock';

/** Deterministic lowercase UUID for the n-th fake row. */
export function fakeResourceId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function failure(kind: DataErrorKind): DataError {
  return new DataError(kind, 'Command failed', { cause: { kind } });
}

/**
 * In-memory ResourceRepository with the main semantics of the Rust commands (spec resources 2.5).
 * Bounds (the pin limit apart) and tag spelling are not reproduced.
 */
export class FakeResourceRepository implements ResourceRepository {
  categories: ResourceCategory[] = [];
  articles: ResourceArticle[] = [];
  readonly imageBytes = new Map<string, Uint8Array>();
  /** Number of calls per method. */
  readonly calls: Partial<Record<keyof ResourceRepository, number>> = {};
  /** Pins by article id (spec resource-pins). */
  private readonly pins = new Map<string, readonly ResourcePin[]>();
  private counter = 0;
  private nextFailure: unknown;

  constructor(private readonly clock: Clock = new ManualClock()) {}

  /** The next call rejects with `error`. */
  failNext(error: unknown): void {
    this.nextFailure = error;
  }

  async listCategories(): Promise<ResourceCategory[]> {
    this.enter('listCategories');
    return [...this.categories];
  }

  async createCategory(input: ResourceCategoryInput): Promise<ResourceCategory> {
    this.enter('createCategory');
    this.checkSibling(input, null);
    const now = this.clock.nowIso();
    const category: ResourceCategory = {
      id: fakeResourceId(++this.counter),
      parentId: input.parentId,
      name: input.name,
      createdAt: now,
      updatedAt: now,
    };
    this.categories.push(category);
    return category;
  }

  async updateCategory(id: string, input: ResourceCategoryInput): Promise<ResourceCategory> {
    this.enter('updateCategory');
    const existing = this.categories.find((c) => c.id === id);
    if (!existing) throw failure('not_found');
    this.checkSibling(input, id);
    const next = { ...existing, ...input, updatedAt: this.clock.nowIso() };
    this.categories = this.categories.map((c) => (c.id === id ? next : c));
    return next;
  }

  async removeCategory(id: string): Promise<boolean> {
    this.enter('removeCategory');
    const existing = this.categories.find((c) => c.id === id);
    if (!existing) return false;
    if (this.categories.some((c) => c.parentId === id)) throw failure('conflict');
    this.articles = this.articles.map((a) =>
      a.categoryId === id ? { ...a, categoryId: existing.parentId } : a,
    );
    this.categories = this.categories.filter((c) => c.id !== id);
    for (const [articleId, pins] of this.pins) {
      this.pins.set(
        articleId,
        pins.filter((pin) => pin.view !== id),
      );
    }
    return true;
  }

  async listArticles(): Promise<ResourceArticleSummary[]> {
    this.enter('listArticles');
    return [...this.articles]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
      .map((article) => this.summary(article));
  }

  async getArticle(id: string): Promise<ResourceArticle | null> {
    this.enter('getArticle');
    return this.articles.find((a) => a.id === id) ?? null;
  }

  async createArticle(input: {
    readonly id: string;
    readonly title: string;
    readonly categoryId: string | null;
  }): Promise<ResourceArticleSummary> {
    this.enter('createArticle');
    if (this.articles.some((a) => a.id === input.id)) throw failure('conflict');
    const now = this.clock.nowIso();
    const article: ResourceArticle = {
      ...input,
      body: '',
      tags: [],
      images: [],
      createdAt: now,
      updatedAt: now,
    };
    this.articles.push(article);
    return this.summary(article);
  }

  async updateArticle(id: string, input: ResourceArticleInput): Promise<ResourceArticleSummary> {
    this.enter('updateArticle');
    const existing = this.articles.find((a) => a.id === id);
    if (!existing) throw failure('not_found');
    const next: ResourceArticle = { ...existing, ...input, updatedAt: this.clock.nowIso() };
    this.articles = this.articles.map((a) => (a.id === id ? next : a));
    if (next.categoryId !== existing.categoryId) {
      const kept = (this.pins.get(id) ?? []).filter((pin) =>
        this.contains(pin.view, next.categoryId),
      );
      this.pins.set(id, kept);
    }
    return this.summary(next);
  }

  async removeArticle(id: string): Promise<boolean> {
    this.enter('removeArticle');
    const before = this.articles.length;
    this.articles = this.articles.filter((a) => a.id !== id);
    this.pins.delete(id);
    return this.articles.length < before;
  }

  async setPinned(id: string, view: string, pinned: boolean): Promise<ResourceArticleSummary> {
    this.enter('setPinned');
    const article = this.articles.find((a) => a.id === id);
    if (!article) throw failure('not_found');
    if (
      view !== 'all' &&
      view !== 'none' &&
      !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(view)
    ) {
      throw failure('invalid_input');
    }
    const pins = this.pins.get(id) ?? [];
    const present = pins.some((pin) => pin.view === view);
    if (!pinned) {
      this.pins.set(
        id,
        pins.filter((pin) => pin.view !== view),
      );
    } else {
      if (!this.contains(view, article.categoryId)) throw failure('invalid_input');
      if (!present) {
        // Like Rust: the pins of articles that the view no longer contains do not count (P-D7).
        const used = this.articles.filter(
          (a) =>
            this.pins.get(a.id)?.some((pin) => pin.view === view) &&
            this.contains(view, a.categoryId),
        );
        if (used.length >= RESOURCE_LIMITS.maxPinsPerView) {
          throw new DataError('forbidden', 'Command failed', { cause: { kind: 'limit_reached' } });
        }
        this.pins.set(id, [...pins, { view, pinnedAt: this.clock.nowIso() }]);
      }
    }
    return this.summary(article);
  }

  /** A single page with every article. */
  async searchPage(after: string | null): Promise<ResourceSearchPage> {
    this.enter('searchPage');
    const documents = [...this.articles]
      .sort((a, b) => a.id.localeCompare(b.id))
      .filter((a) => after === null || a.id > after)
      .map(({ id, title, body, categoryId, tags }) => ({ id, title, body, categoryId, tags }));
    return { documents, next: null };
  }

  async addImage(articleId: string, bytes: Uint8Array): Promise<ResourceImage> {
    this.enter('addImage');
    const existing = this.articles.find((a) => a.id === articleId);
    if (!existing) throw failure('not_found');
    const id = fakeResourceId(++this.counter);
    const image: ResourceImage = {
      id,
      path: `images/${id}.webp`,
      width: 1,
      height: 1,
      byteSize: bytes.byteLength,
    };
    this.imageBytes.set(id, bytes.slice());
    this.articles = this.articles.map((a) =>
      a.id === articleId ? { ...a, images: [...a.images, image] } : a,
    );
    return image;
  }

  async readImage(id: string): Promise<ArrayBuffer> {
    this.enter('readImage');
    const bytes = this.imageBytes.get(id);
    if (!bytes) throw failure('not_found');
    return bytes.slice().buffer;
  }

  private checkSibling(input: ResourceCategoryInput, id: string | null): void {
    const taken = this.categories.some(
      (c) =>
        c.id !== id &&
        c.parentId === input.parentId &&
        c.name.toLowerCase() === input.name.toLowerCase(),
    );
    if (taken) throw failure('conflict');
  }

  /** Whether the view shows an article of this category. */
  private contains(view: string, categoryId: string | null): boolean {
    if (view === 'all') return true;
    if (view === 'none') return categoryId === null;
    const seen = new Set<string>();
    for (let id = categoryId; id !== null && !seen.has(id);) {
      if (id === view) return true;
      seen.add(id);
      id = this.categories.find((c) => c.id === id)?.parentId ?? null;
    }
    return false;
  }

  private summary(article: ResourceArticle): ResourceArticleSummary {
    const { id, title, categoryId, tags, createdAt, updatedAt } = article;
    const pins = [...(this.pins.get(id) ?? [])].sort(
      (a, b) => b.pinnedAt.localeCompare(a.pinnedAt) || a.view.localeCompare(b.view),
    );
    return { id, title, categoryId, tags, createdAt, updatedAt, pins };
  }

  private enter(method: keyof ResourceRepository): void {
    this.calls[method] = (this.calls[method] ?? 0) + 1;
    if (this.nextFailure !== undefined) {
      const error = this.nextFailure;
      this.nextFailure = undefined;
      throw error;
    }
  }
}
