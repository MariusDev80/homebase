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
import type { ResourceArticleSummary } from '../../data/resources';
import { CategoryManagerComponent } from './category-manager.component';
import { UNCATEGORIZED, filterArticles, resolveFilters, tagKey } from './resource-filters';

interface TagEntry {
  readonly key: string;
  readonly label: string;
  readonly count: number;
}

interface ArticleRow {
  readonly article: ResourceArticleSummary;
  readonly path: string;
  readonly date: string;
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
    return articles.map((article) => ({
      article,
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
      this.store.articles();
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
