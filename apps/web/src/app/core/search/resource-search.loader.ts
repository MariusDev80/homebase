import { InjectionToken } from '@angular/core';

/** What the resources source needs from `core/resources`. */
export interface ResourceSearchModules {
  readonly ResourceSearch: typeof import('../resources/resource-search').ResourceSearch;
  readonly ResourceStore: typeof import('../resources/resource.store').ResourceStore;
  readonly buildCategoryTree: typeof import('../resources/category-tree').buildCategoryTree;
}

/**
 * Loads `core/resources` (and MiniSearch with it) at the first search only, to keep them out of the
 * initial bundle. A token so that a loading failure can be tested.
 */
export const RESOURCE_SEARCH_LOADER = new InjectionToken<() => Promise<ResourceSearchModules>>(
  'RESOURCE_SEARCH_LOADER',
  {
    providedIn: 'root',
    factory: () => async () => {
      const [search, store, tree] = await Promise.all([
        import('../resources/resource-search'),
        import('../resources/resource.store'),
        import('../resources/category-tree'),
      ]);
      return {
        ResourceSearch: search.ResourceSearch,
        ResourceStore: store.ResourceStore,
        buildCategoryTree: tree.buildCategoryTree,
      };
    },
  },
);
