import type { CategoryNode } from '../../core/resources/category-tree';

export interface CategoryOption {
  readonly id: string;
  /** Names from the root down to the category. */
  readonly path: string;
}

/** Depth first, in the displayed order. */
export function categoryOptions(nodes: readonly CategoryNode[], prefix = ''): CategoryOption[] {
  return nodes.flatMap((node) => {
    const path = prefix + node.category.name;
    return [{ id: node.category.id, path }, ...categoryOptions(node.children, `${path} › `)];
  });
}
