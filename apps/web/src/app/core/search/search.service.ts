import { Injectable, Injector, inject } from '@angular/core';
import { NOTE_REPOSITORY, SHORTCUT_REPOSITORY, TODO_REPOSITORY } from '../../data/content.tokens';
import { RESOURCE_SEARCH_LOADER } from './resource-search.loader';

export type SearchKind = 'shortcut' | 'note' | 'todo' | 'resource';

export const SEARCH_GROUP_LIMIT = 5;
export const SEARCH_QUERY_MAX_LENGTH = 200;

export interface ShortcutResult {
  readonly kind: 'shortcut';
  readonly id: string;
  readonly title: string;
  /** The shortcut URL. */
  readonly subtitle: string;
  readonly url: string;
}

export interface NoteResult {
  readonly kind: 'note';
  readonly id: string;
  /** Empty for an untitled note (the caller shows a placeholder). */
  readonly title: string;
  /** Short plain-text excerpt; absent when empty. */
  readonly subtitle?: string;
  readonly widgetInstanceId: string | null;
}

export interface TodoResult {
  readonly kind: 'todo';
  readonly id: string;
  readonly title: string;
  readonly completed: boolean;
  /** Short plain-text excerpt of the description; absent when empty. */
  readonly subtitle?: string;
  readonly widgetInstanceId: string | null;
}

export interface ResourceResult {
  readonly kind: 'resource';
  readonly id: string;
  readonly title: string;
  /** Category path; absent without a category (or when the categories cannot be read). */
  readonly subtitle?: string;
}

export type SearchResult = ShortcutResult | NoteResult | TodoResult | ResourceResult;

export interface SearchGroup {
  readonly kind: SearchKind;
  /** 1 to SEARCH_GROUP_LIMIT results. */
  readonly results: readonly SearchResult[];
}

export interface SearchOutcome {
  /** Non-empty groups only, in the order shortcuts, notes, todos, resources. */
  readonly groups: readonly SearchGroup[];
  /** Sources that failed: the other groups are still valid (partial result). */
  readonly failed: readonly SearchKind[];
}

const EMPTY: SearchOutcome = { groups: [], failed: [] };

function normalize(query: string): string {
  return query.trim().slice(0, SEARCH_QUERY_MAX_LENGTH).trim();
}

/**
 * Multi-source search (shortcuts, notes, todos, resources). Sources are queried in parallel; one
 * failing source never prevents the others. The resources are asked separately (`searchResources`)
 * because building their index takes seconds: they must never delay the other groups.
 * Debouncing is the caller's job.
 */
@Injectable({ providedIn: 'root' })
export class SearchService {
  private readonly shortcuts = inject(SHORTCUT_REPOSITORY);
  private readonly notes = inject(NOTE_REPOSITORY);
  private readonly todos = inject(TODO_REPOSITORY);

  private readonly injector = inject(Injector);
  private readonly loadResources = inject(RESOURCE_SEARCH_LOADER);

  /** Shortcuts, notes and todos. */
  async search(query: string): Promise<SearchOutcome> {
    const term = normalize(query);
    if (term === '') return EMPTY;

    const [shortcuts, notes, todos] = await Promise.allSettled([
      this.shortcuts.search(term, SEARCH_GROUP_LIMIT),
      this.notes.search(term, SEARCH_GROUP_LIMIT),
      this.todos.search(term, SEARCH_GROUP_LIMIT),
    ]);

    const groups: SearchGroup[] = [];
    const failed: SearchKind[] = [];
    const add = (kind: SearchKind, results: readonly SearchResult[]): void => {
      if (results.length > 0) groups.push({ kind, results: results.slice(0, SEARCH_GROUP_LIMIT) });
    };

    if (shortcuts.status === 'fulfilled') {
      add(
        'shortcut',
        shortcuts.value.map((s): ShortcutResult => ({
          kind: 'shortcut',
          id: s.id,
          title: s.label,
          subtitle: s.url,
          url: s.url,
        })),
      );
    } else {
      failed.push('shortcut');
    }
    if (notes.status === 'fulfilled') {
      add(
        'note',
        notes.value.map((n): NoteResult => ({
          kind: 'note',
          id: n.id,
          title: n.title,
          ...(n.excerpt === '' ? {} : { subtitle: n.excerpt }),
          widgetInstanceId: n.widgetInstanceId,
        })),
      );
    } else {
      failed.push('note');
    }
    if (todos.status === 'fulfilled') {
      add(
        'todo',
        todos.value.map((t): TodoResult => ({
          kind: 'todo',
          id: t.id,
          title: t.title,
          completed: t.completedAt !== null,
          ...(t.excerpt === '' ? {} : { subtitle: t.excerpt }),
          widgetInstanceId: t.widgetInstanceId,
        })),
      );
    } else {
      failed.push('todo');
    }
    return { groups, failed };
  }

  /** The resources group alone. Never rejects: any failure is reported in `failed`. */
  async searchResources(query: string): Promise<SearchOutcome> {
    const term = normalize(query);
    if (term === '') return EMPTY;
    try {
      const { ResourceSearch, ResourceStore, buildCategoryTree } = await this.loadResources();
      const hits = await this.injector.get(ResourceSearch).search(term, SEARCH_GROUP_LIMIT);
      if (hits.length === 0) return EMPTY;
      const store = this.injector.get(ResourceStore);
      // The store may still be reading: the paths need the categories. `reload` never rejects.
      if (store.status() !== 'ready' && hits.some((hit) => hit.categoryId !== null)) {
        await store.reload();
      }
      const tree = buildCategoryTree(store.categories());
      const results = hits.map((hit): ResourceResult => {
        const path = tree
          .categoryPath(hit.categoryId ?? '')
          .map((category) => category.name)
          .join(' › ');
        return {
          kind: 'resource',
          id: hit.id,
          title: hit.title,
          ...(path === '' ? {} : { subtitle: path }),
        };
      });
      return { groups: [{ kind: 'resource', results }], failed: [] };
    } catch {
      return { groups: [], failed: ['resource'] };
    }
  }
}
