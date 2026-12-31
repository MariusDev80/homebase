import type { IdGenerator } from '../clock';
import { DataError } from '../data-error';
import type {
  ResourceArticle,
  ResourceArticleInput,
  ResourceArticleSummary,
  ResourceCategory,
  ResourceCategoryInput,
  ResourceImage,
  ResourceRepository,
  ResourceSearchPage,
} from '../resources';
import { invokeCommand } from './invoke-command';
import { invokeRaw } from './invoke-raw';
import {
  parseResourceArticle,
  parseResourceArticleSummary,
  parseResourceArticleSummaryList,
  parseResourceCategory,
  parseResourceCategoryList,
  parseResourceImage,
  parseResourceImageBytes,
  parseResourceSearchPage,
} from './resource-wire';

const nfc = (text: string): string => text.normalize('NFC');

/** Exact wire shape of ResourceCategoryInputDto (deny_unknown_fields on the Rust side). */
function wireCategory(input: ResourceCategoryInput): Record<string, unknown> {
  return { parentId: input.parentId, name: nfc(input.name) };
}

/** ResourceRepository over the `resource_*` Rust commands; every response is revalidated. */
export class TauriResourceRepository implements ResourceRepository {
  constructor(private readonly newId: IdGenerator) {}

  async listCategories(): Promise<ResourceCategory[]> {
    return parseResourceCategoryList(await invokeCommand<unknown>('resource_category_list', {}));
  }

  async createCategory(input: ResourceCategoryInput): Promise<ResourceCategory> {
    return parseResourceCategory(
      await invokeCommand<unknown>('resource_category_create', {
        input: { id: this.newId(), ...wireCategory(input) },
      }),
    );
  }

  async updateCategory(id: string, input: ResourceCategoryInput): Promise<ResourceCategory> {
    return parseResourceCategory(
      await invokeCommand<unknown>('resource_category_update', { id, input: wireCategory(input) }),
    );
  }

  removeCategory(id: string): Promise<boolean> {
    return invokeCommand<boolean>('resource_category_delete', { id });
  }

  async listArticles(): Promise<ResourceArticleSummary[]> {
    return parseResourceArticleSummaryList(
      await invokeCommand<unknown>('resource_article_list', {}),
    );
  }

  async getArticle(id: string): Promise<ResourceArticle | null> {
    try {
      return parseResourceArticle(await invokeCommand<unknown>('resource_article_get', { id }));
    } catch (error) {
      if (error instanceof DataError && error.kind === 'not_found') return null;
      throw error;
    }
  }

  async createArticle(input: {
    readonly id: string;
    readonly title: string;
    readonly categoryId: string | null;
  }): Promise<ResourceArticleSummary> {
    return parseResourceArticleSummary(
      await invokeCommand<unknown>('resource_article_create', {
        input: { id: input.id, title: nfc(input.title), categoryId: input.categoryId },
      }),
    );
  }

  async updateArticle(id: string, input: ResourceArticleInput): Promise<ResourceArticleSummary> {
    return parseResourceArticleSummary(
      await invokeCommand<unknown>('resource_article_update', {
        id,
        input: {
          title: nfc(input.title),
          body: input.body,
          categoryId: input.categoryId,
          tags: input.tags.map(nfc),
        },
      }),
    );
  }

  removeArticle(id: string): Promise<boolean> {
    return invokeCommand<boolean>('resource_article_delete', { id });
  }

  async setPinned(id: string, view: string, pinned: boolean): Promise<ResourceArticleSummary> {
    return parseResourceArticleSummary(
      await invokeCommand<unknown>('resource_article_pin', { id, view, pinned }),
    );
  }

  async searchPage(after: string | null): Promise<ResourceSearchPage> {
    return parseResourceSearchPage(await invokeCommand<unknown>('resource_search_page', { after }));
  }

  async addImage(articleId: string, bytes: Uint8Array): Promise<ResourceImage> {
    return parseResourceImage(
      await invokeRaw<unknown>('resource_image_add', bytes, {
        'x-hb-image-id': this.newId(),
        'x-hb-article-id': articleId,
      }),
    );
  }

  async readImage(id: string): Promise<ArrayBuffer> {
    return parseResourceImageBytes(await invokeCommand<unknown>('resource_image_read', { id }));
  }
}
