import { buildCategoryTree } from '../../core/resources/category-tree';
import type { ResourceArticleSummary, ResourceCategory } from '../../data/resources';
import { filterArticles, resolveFilters, UNCATEGORIZED } from './resource-filters';

const AT = '2026-01-01T00:00:00.000Z';
const category = (id: string, parentId: string | null): ResourceCategory => ({
  id,
  parentId,
  name: id,
  createdAt: AT,
  updatedAt: AT,
});
const article = (
  id: string,
  categoryId: string | null,
  tags: string[] = [],
): ResourceArticleSummary => ({
  id,
  categoryId,
  tags,
  title: id,
  createdAt: AT,
  updatedAt: AT,
});

const tree = buildCategoryTree([
  category('dev', null),
  category('web', 'dev'),
  category('css', 'web'),
  category('home', null),
]);
const articles = [
  article('a', 'dev', ['Été']),
  article('b', 'css'),
  article('c', 'home', ['été']),
  article('d', null, ['été']),
  article('e', 'gone'),
];
const ids = (category: string | null, tag: string | null): string[] =>
  filterArticles(articles, resolveFilters(category, tag, tree, articles), tree).map((a) => a.id);

describe('resource filters', () => {
  it('includes the descendants of a category', () => {
    expect(ids('dev', null)).toEqual(['a', 'b']);
    expect(ids('web', null)).toEqual(['b']);
  });

  it('keeps the articles without a known category under "none"', () => {
    expect(ids(UNCATEGORIZED, null)).toEqual(['d', 'e']);
  });

  it('compares tags without case and combines them with the category', () => {
    expect(ids(null, 'ÉTÉ')).toEqual(['a', 'c', 'd']);
    expect(ids('dev', 'été')).toEqual(['a']);
    expect(ids(UNCATEGORIZED, 'été')).toEqual(['d']);
    expect(ids('web', 'été')).toEqual([]);
  });

  it('ignores an unknown value', () => {
    expect(resolveFilters('nope', 'nope', tree, articles)).toEqual({ category: null, tag: null });
    expect(ids('nope', 'été')).toEqual(['a', 'c', 'd']);
    expect(ids('home', 'nope')).toEqual(['c']);
  });
});
