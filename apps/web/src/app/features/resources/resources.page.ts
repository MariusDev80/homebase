import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { CATEGORY_COLLATOR, buildCategoryTree } from '../../core/resources/category-tree';
import { ResourceSearch } from '../../core/resources/resource-search';
import { ResourceStore } from '../../core/resources/resource.store';
import { TimeDisplay } from '../../core/time/time-display';
import { DataError } from '../../data';
import { RESOURCE_LIMITS, type ResourceArticleSummary } from '../../data/resources';
import { CategoryManagerComponent } from './category-manager.component';
import {
  UNCATEGORIZED,
  filterArticles,
  isPinned,
  pinView,
  pinnedFirst,
  resolveFilters,
  tagKey,
} from './resource-filters';

interface TagEntry {
  readonly key: string;
  readonly label: string;
  readonly count: number;
}

interface ArticleRow {
  readonly article: ResourceArticleSummary;
  readonly path: string;
  readonly date: string;
  readonly pinned: boolean;
}

/** Result of the last pin action; the view is the one it was asked in. */
interface PinNotice {
  readonly title: string;
  readonly pinned: boolean;
  readonly view: string;
  readonly categoryName: string;
}

type PinError = 'limit' | 'unavailable' | 'gone' | 'pinFailed' | 'unpinFailed';

function pinError(error: unknown, pinned: boolean): PinError {
  const kind = error instanceof DataError ? error.kind : 'unknown';
  if (kind === 'forbidden') return 'limit';
  if (kind === 'unavailable') return 'unavailable';
  if (kind === 'not_found') return 'gone';
  return pinned ? 'pinFailed' : 'unpinFailed';
}

/** What a text search depends on: a pin changes none of it. */
function sameSearchedContent(
  a: readonly ResourceArticleSummary[],
  b: readonly ResourceArticleSummary[],
): boolean {
  return (
    a.length === b.length &&
    a.every((article, i) => {
      const other = b[i];
      return (
        article.id === other.id &&
        article.updatedAt === other.updatedAt &&
        article.title === other.title &&
        article.categoryId === other.categoryId &&
        article.tags.join('\n') === other.tags.join('\n')
      );
    })
  );
}

const QUERY_MAX_LENGTH = 200;

/** List of the articles with its filters, kept in the URL (spec resources 5.2). */
@Component({
  selector: 'app-resources-page',
  imports: [NgTemplateOutlet, RouterLink, TranslocoPipe, CategoryManagerComponent],
  templateUrl: './resources.page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ResourcesPage {
  protected readonly store = inject(ResourceStore);
  private readonly time = inject(TimeDisplay);
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly search = inject(ResourceSearch);
  private readonly params = toSignal(this.route.queryParamMap, { requireSync: true });
  private readonly searchField = viewChild<ElementRef<HTMLInputElement>>('searchField');
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly manageButton = viewChild<ElementRef<HTMLButtonElement>>('manageButton');

  protected readonly uncategorized = UNCATEGORIZED;
  protected readonly maxPins = RESOURCE_LIMITS.maxPinsPerView;
  protected readonly maxLength = QUERY_MAX_LENGTH;
  protected readonly managing = signal(false);

  private readonly urlQuery = computed(() =>
    (this.params().get('q') ?? '').slice(0, QUERY_MAX_LENGTH),
  );
  /** Content of the search field: ahead of the URL during the navigation. */
  protected readonly typed = linkedSignal(() => this.urlQuery());
  private readonly term = computed(() => this.urlQuery().trim());
  /** Articles matching the last completed search; null without one. */
  private readonly matches = signal<ReadonlySet<string> | null>(null);
  protected readonly searching = signal(false);
  protected readonly searchFailed = signal(false);
  /** A first search is under way: there is nothing to show yet. */
  protected readonly firstSearch = computed(
    () => this.term() !== '' && this.matches() === null && !this.searchFailed(),
  );
  private searchToken = 0;

  protected readonly unavailable = computed(() => this.store.error()?.kind === 'unavailable');
  protected readonly tree = computed(() => buildCategoryTree(this.store.categories()));
  protected readonly filters = computed(() =>
    resolveFilters(
      this.params().get('category'),
      this.params().get('tag'),
      this.tree(),
      this.store.articles(),
    ),
  );

  /** View whose pins are shown (spec resource-pins P-D1). */
  protected readonly view = computed(() => pinView(this.filters().category));
  /** Name of the current view when it is a category, else ''. */
  protected readonly categoryName = computed(
    () => this.tree().categoryPath(this.view()).at(-1)?.name ?? '',
  );
  /** Articles whose pin command is under way. */
  protected readonly pinning = signal<ReadonlySet<string>>(new Set<string>());
  /** Both are cleared by the next pin action and by a change of view. */
  protected readonly pinNotice = linkedSignal<string, PinNotice | null>({
    source: this.view,
    computation: () => null,
  });
  protected readonly pinFailure = linkedSignal<string, PinError | null>({
    source: this.view,
    computation: () => null,
  });
  private readonly searchedArticles = computed(() => this.store.articles(), {
    equal: sameSearchedContent,
  });

  /** Number of articles per category, those of its descendants included. */
  protected readonly counts = computed(() => {
    const tree = this.tree();
    const counts = new Map<string, number>();
    for (const article of this.store.articles()) {
      if (article.categoryId === null) continue;
      for (const { id } of tree.categoryPath(article.categoryId)) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  });
  protected readonly uncategorizedCount = computed(
    () =>
      filterArticles(this.store.articles(), { category: UNCATEGORIZED, tag: null }, this.tree())
        .length,
  );

  protected readonly tags = computed<readonly TagEntry[]>(() => {
    const entries = new Map<string, TagEntry>();
    for (const article of this.store.articles()) {
      for (const tag of article.tags) {
        const key = tagKey(tag);
        const entry = entries.get(key);
        entries.set(key, { key, label: entry?.label ?? tag, count: (entry?.count ?? 0) + 1 });
      }
    }
    return [...entries.values()].sort((a, b) => CATEGORY_COLLATOR.compare(a.label, b.label));
  });

  protected readonly rows = computed<readonly ArticleRow[]>(() => {
    const tree = this.tree();
    const matches = this.matches();
    let articles = filterArticles(this.store.articles(), this.filters(), tree);
    // Order kept (most recent first): `q` is a filter like the others.
    if (this.term() !== '' && !this.searchFailed()) {
      articles = articles.filter((article) => matches?.has(article.id));
    }
    const view = this.view();
    return pinnedFirst(articles, view).map((article) => ({
      article,
      pinned: isPinned(article, view),
      path: tree
        .categoryPath(article.categoryId ?? '')
        .map((category) => category.name)
        .join(' › '),
      date: this.formatDate(article.updatedAt),
    }));
  });

  /** The current category is offered to the new article (spec resources 5.4). */
  protected readonly newArticleParams = computed(() => {
    const category = this.filters().category;
    return category === null || category === UNCATEGORIZED ? {} : { category };
  });

  constructor() {
    effect(() => {
      const term = this.term();
      const ready = this.store.status() === 'ready';
      // A written or removed article changes the matches.
      this.searchedArticles();
      untracked(() => void this.runSearch(ready ? term : ''));
    });
  }

  /** The URL holds the filter, without one history entry per keystroke. */
  protected onSearch(field: HTMLInputElement): void {
    const value = field.value;
    this.typed.set(value);
    void this.router
      .navigate([], {
        relativeTo: this.route,
        queryParams: { q: value === '' ? null : value },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      })
      .then((done) => {
        // Refused (application lock): the field shows the filter in force again.
        if (done === false && this.typed() === value) {
          this.typed.set(this.urlQuery());
          field.value = this.urlQuery();
        }
      });
  }

  /** The retry button disappears: the search field takes the focus. */
  protected retrySearch(): void {
    this.searchField()?.nativeElement.focus();
    void this.runSearch(this.term());
  }

  private async runSearch(term: string): Promise<void> {
    const token = ++this.searchToken;
    this.searchFailed.set(false);
    this.searching.set(term !== '');
    if (term === '') {
      this.matches.set(null);
      return;
    }
    try {
      const hits = await this.search.search(term, Number.POSITIVE_INFINITY);
      if (token !== this.searchToken) return;
      this.matches.set(new Set(hits.map((hit) => hit.id)));
    } catch {
      if (token !== this.searchToken) return;
      this.matches.set(null);
      this.searchFailed.set(true);
    }
    this.searching.set(false);
  }

  protected async togglePin(
    event: MouseEvent,
    row: ArticleRow,
    button: HTMLButtonElement,
  ): Promise<void> {
    // The second click of a double click: the list has moved, it may aim at another row.
    if (event.detail > 1) return;
    const { id, title } = row.article;
    if (this.pinning().has(id)) return;
    const view = this.view();
    const categoryName = this.categoryName();
    const pinned = !row.pinned;
    this.pinNotice.set(null);
    this.pinFailure.set(null);
    this.pinning.update((ids) => new Set(ids).add(id));
    try {
      await this.store.setPinned(id, view, pinned);
      this.keepFocus(button, view);
      this.pinNotice.set({ title, pinned, view, categoryName });
    } catch (error) {
      const failure = pinError(error, pinned);
      const sameView = this.view() === view;
      if (failure === 'gone') {
        const focused = document.activeElement === button;
        await this.store.reload();
        // The row is gone with its button.
        if (focused && this.view() === view) this.focusHeading();
      }
      if (sameView && this.view() === view) this.pinFailure.set(failure);
    } finally {
      this.pinning.update((ids) => new Set([...ids].filter((other) => other !== id)));
    }
  }

  /** Moving the row can take the focus off its button: gives it back. */
  private keepFocus(button: HTMLButtonElement, view: string): void {
    // Read before the list is rendered again.
    if (document.activeElement !== button) return;
    afterNextRender(
      () => {
        const active = document.activeElement;
        if (this.view() === view && (active === null || active === document.body)) button.focus();
      },
      { injector: this.injector },
    );
  }

  protected toggleManager(): void {
    this.managing.update((open) => !open);
  }

  protected closeManager(): void {
    this.managing.set(false);
    this.manageButton()?.nativeElement.focus();
  }

  /** The control that had the focus disappears with the state it belonged to. */
  protected focusHeading(): void {
    afterNextRender(() => this.heading()?.nativeElement.focus(), { injector: this.injector });
  }

  protected async retry(): Promise<void> {
    await this.store.reload();
    this.focusHeading();
  }

  private formatDate(iso: string): string {
    try {
      return this.time.formatInstant(iso, 'date');
    } catch {
      return iso;
    }
  }
}
