import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { CATEGORY_COLLATOR, buildCategoryTree } from '../../core/resources/category-tree';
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
  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap, { requireSync: true });
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly manageButton = viewChild<ElementRef<HTMLButtonElement>>('manageButton');

  protected readonly uncategorized = UNCATEGORIZED;
  protected readonly managing = signal(false);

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
    return filterArticles(this.store.articles(), this.filters(), tree).map((article) => ({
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
