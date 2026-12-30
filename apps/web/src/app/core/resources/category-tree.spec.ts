import type { ResourceCategory } from '../../data/resources';
import { buildCategoryTree, type CategoryNode } from './category-tree';

const AT = '2026-12-30T10:00:00.000Z';
const cat = (id: string, parentId: string | null, name = id): ResourceCategory => ({
  id,
  parentId,
  name,
  createdAt: AT,
  updatedAt: AT,
});

type Shape = [string, Shape[]];
const shape = (nodes: readonly CategoryNode[]): Shape[] =>
  nodes.map((node) => [node.category.id, shape(node.children)]);
const ids = (path: readonly ResourceCategory[]) => path.map((c) => c.id);

describe('buildCategoryTree (CA-R4-2)', () => {
  it('sorts siblings in French order: case, accents and numbers', () => {
    const tree = buildCategoryTree([
      cat('1', null, 'zoo'),
      cat('2', null, 'Étude 10'),
      cat('3', null, 'étude 2'),
      cat('4', null, 'Ecole'),
      cat('5', '1', 'b'),
      cat('6', '1', 'A'),
    ]);
    expect(tree.roots.map((n) => n.category.name)).toEqual(['Ecole', 'étude 2', 'Étude 10', 'zoo']);
    expect(tree.roots[3].children.map((n) => n.category.name)).toEqual(['A', 'b']);
  });

  it('gives paths and descendants', () => {
    const tree = buildCategoryTree([cat('d', 'c'), cat('c', 'a'), cat('a', null), cat('b', 'a')]);
    expect(ids(tree.categoryPath('d'))).toEqual(['a', 'c', 'd']);
    expect(ids(tree.categoryPath('a'))).toEqual(['a']);
    expect([...tree.descendantIds('a')].sort()).toEqual(['b', 'c', 'd']);
    expect(tree.descendantIds('d').size).toBe(0);
    expect(tree.categoryPath('nope')).toEqual([]);
    expect(tree.descendantIds('nope').size).toBe(0);
  });

  it('attaches a category with an absent parent to the root, with its children', () => {
    const tree = buildCategoryTree([cat('a', 'gone'), cat('b', 'a')]);
    expect(shape(tree.roots)).toEqual([['a', [['b', []]]]]);
    expect(ids(tree.categoryPath('b'))).toEqual(['a', 'b']);
  });

  it('attaches a stored cycle and what hangs below it to the root, without looping', () => {
    const tree = buildCategoryTree([
      cat('a', 'b'),
      cat('b', 'a'),
      cat('c', 'b'),
      cat('self', 'self'),
      cat('r', null),
    ]);
    expect(shape(tree.roots)).toEqual([
      ['a', []],
      ['b', []],
      ['c', []],
      ['r', []],
      ['self', []],
    ]);
    expect(ids(tree.categoryPath('a'))).toEqual(['a']);
    expect(tree.descendantIds('a').size).toBe(0);
  });
});
