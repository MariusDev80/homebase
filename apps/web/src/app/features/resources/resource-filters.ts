import type { CategoryTree } from '../../core/resources/category-tree';
import type { ResourceArticleSummary } from '../../data/resources';

/** Value of the `category` query parameter for the articles without a category. */
export const UNCATEGORIZED = 'none';

export interface ResourceFilters {
  /** UNCATEGORIZED, a category id, or null (every category). */
  readonly category: string | null;
  /** Tag key (see `tagKey`), or null. */
  readonly tag: string | null;
}

/** Pin view of the list without a category filter (spec resource-pins). */
export const ALL_VIEW = 'all';

/** Pin view shown for a category filter: UNCATEGORIZED is already the view name. */
export const pinView = (category: string | null): string => category ?? ALL_VIEW;

export const isPinned = (article: ResourceArticleSummary, view: string): boolean =>
  article.pins.some((pin) => pin.view === view);

/** The pins of this view first, most recently pinned first; the others keep their order. */
export function pinnedFirst(
  articles: readonly ResourceArticleSummary[],
  view: string,
): readonly ResourceArticleSummary[] {
  const pinned: { article: ResourceArticleSummary; at: string }[] = [];
  const others: ResourceArticleSummary[] = [];
  for (const article of articles) {
    const pin = article.pins.find((p) => p.view === view);
    if (pin) pinned.push({ article, at: pin.pinnedAt });
    else others.push(article);
  }
  pinned.sort((a, b) => (a.at === b.at ? 0 : a.at > b.at ? -1 : 1));
  return [...pinned.map((entry) => entry.article), ...others];
}

/** Tags are compared without case, like `tag_key` in the database. */
export const tagKey = (tag: string): string => tag.toLowerCase();

/** Turns the query parameters into filters: an unknown value is ignored. */
export function resolveFilters(
  category: string | null,
  tag: string | null,
  tree: CategoryTree,
  articles: readonly ResourceArticleSummary[],
): ResourceFilters {
  const key = tag === null ? null : tagKey(tag);
  return {
    category:
      category !== null && (category === UNCATEGORIZED || tree.categoryPath(category).length > 0)
        ? category
        : null,
    tag:
      key !== null && articles.some((article) => article.tags.some((t) => tagKey(t) === key))
        ? key
        : null,
  };
}

/** Both filters apply together; a category includes its descendants. */
export function filterArticles(
  articles: readonly ResourceArticleSummary[],
  filters: ResourceFilters,
  tree: CategoryTree,
): readonly ResourceArticleSummary[] {
  const { category, tag } = filters;
  const wanted =
    category === null || category === UNCATEGORIZED
      ? null
      : new Set([category, ...tree.descendantIds(category)]);
  return articles.filter((article) => {
    if (category === UNCATEGORIZED) {
      const id = article.categoryId;
      if (id !== null && tree.categoryPath(id).length > 0) return false;
    } else if (wanted !== null) {
      if (article.categoryId === null || !wanted.has(article.categoryId)) return false;
    }
    return tag === null || article.tags.some((t) => tagKey(t) === tag);
  });
}
