import { DataError, type Clock, type DataErrorKind } from '../../data';
import type {
  ResourceArticle,
  ResourceArticleInput,
  ResourceArticleSummary,
  ResourceCategory,
  ResourceCategoryInput,
  ResourceImage,
  ResourceRepository,
  ResourceSearchPage,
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
 * Bounds and tag spelling are not reproduced.
 */
export class FakeResourceRepository implements ResourceRepository {
  categories: ResourceCategory[] = [];
  articles: ResourceArticle[] = [];
  readonly imageBytes = new Map<string, Uint8Array>();
  /** Number of calls per method. */
  readonly calls: Partial<Record<keyof ResourceRepository, number>> = {};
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
    return true;
  }

  async listArticles(): Promise<ResourceArticleSummary[]> {
    this.enter('listArticles');
    return [...this.articles]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
      .map(summary);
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
    return summary(article);
  }

  async updateArticle(id: string, input: ResourceArticleInput): Promise<ResourceArticleSummary> {
    this.enter('updateArticle');
    const existing = this.articles.find((a) => a.id === id);
    if (!existing) throw failure('not_found');
    const next: ResourceArticle = { ...existing, ...input, updatedAt: this.clock.nowIso() };
    this.articles = this.articles.map((a) => (a.id === id ? next : a));
    return summary(next);
  }

  async removeArticle(id: string): Promise<boolean> {
    this.enter('removeArticle');
    const before = this.articles.length;
    this.articles = this.articles.filter((a) => a.id !== id);
    return this.articles.length < before;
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

  private enter(method: keyof ResourceRepository): void {
    this.calls[method] = (this.calls[method] ?? 0) + 1;
    if (this.nextFailure !== undefined) {
      const error = this.nextFailure;
      this.nextFailure = undefined;
      throw error;
    }
  }
}

function summary(article: ResourceArticle): ResourceArticleSummary {
  const { id, title, categoryId, tags, createdAt, updatedAt } = article;
  return { id, title, categoryId, tags, createdAt, updatedAt };
}
