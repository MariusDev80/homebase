import type { ResourceCategory } from '../../data/resources';

export interface CategoryNode {
  readonly category: ResourceCategory;
  /** Sorted by name. */
  readonly children: readonly CategoryNode[];
}

export interface CategoryTree {
  readonly roots: readonly CategoryNode[];
  /** From the root down to the category itself; empty when the id is unknown. */
  categoryPath(id: string): readonly ResourceCategory[];
  /** Every category below this one, itself excluded. */
  descendantIds(id: string): ReadonlySet<string>;
}

export const CATEGORY_COLLATOR = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });

interface Node {
  readonly category: ResourceCategory;
  readonly children: Node[];
  parent: Node | null;
}

/**
 * Builds the displayed tree. A stored cycle is possible (forged archive): every category that cannot
 * be reached from a root is attached to the root, so nothing disappears and nothing loops. All walks
 * are iterative and visit each node once.
 */
export function buildCategoryTree(
  categories: readonly ResourceCategory[],
  collator: Intl.Collator = CATEGORY_COLLATOR,
): CategoryTree {
  const compare = (a: Node, b: Node): number =>
    collator.compare(a.category.name, b.category.name) ||
    (a.category.id < b.category.id ? -1 : a.category.id > b.category.id ? 1 : 0);

  const nodes = new Map<string, Node>(
    categories.map((category) => [category.id, { category, children: [], parent: null }]),
  );
  const childrenOf = new Map<string, Node[]>();
  const roots: Node[] = [];
  for (const node of nodes.values()) {
    const parentId = node.category.parentId;
    if (parentId === null || !nodes.has(parentId)) {
      roots.push(node);
    } else {
      const siblings = childrenOf.get(parentId);
      if (siblings) siblings.push(node);
      else childrenOf.set(parentId, [node]);
    }
  }

  const reached = new Set<Node>(roots);
  // A Set iterates over what is added during the loop: breadth-first walk from the real roots.
  for (const node of reached) {
    for (const child of childrenOf.get(node.category.id) ?? []) {
      child.parent = node;
      node.children.push(child);
      reached.add(child);
    }
    node.children.sort(compare);
  }
  // Cycle members and what hangs below them: flat, at the root.
  for (const node of nodes.values()) {
    if (!reached.has(node)) roots.push(node);
  }
  roots.sort(compare);

  return {
    roots,
    categoryPath(id) {
      const path: ResourceCategory[] = [];
      for (let node = nodes.get(id) ?? null; node !== null; node = node.parent) {
        path.unshift(node.category);
      }
      return path;
    },
    descendantIds(id) {
      const found = new Set<string>();
      const stack = [...(nodes.get(id)?.children ?? [])];
      for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
        found.add(node.category.id);
        stack.push(...node.children);
      }
      return found;
    },
  };
}
