import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { Dialog } from 'primeng/dialog';
import { CATEGORY_COLLATOR, buildCategoryTree } from '../../../core/resources/category-tree';
import { foldTerm } from '../../../core/resources/fold';
import { ResourceStore } from '../../../core/resources/resource.store';

/** Most results listed at once; beyond it the search has to be narrowed. */
export const ARTICLE_PICKER_LIMIT = 50;

export interface ArticlePick {
  readonly id: string;
  readonly title: string;
}

interface PickerResult extends ArticlePick {
  /** Category names from the root; empty when the article has none. */
  readonly path: readonly string[];
}

/**
 * Pop-up choosing the target of an internal link (spec resources 5.8). The parent creates it on
 * demand, removes it on `closed`, and then gives the focus back to where it belongs.
 */
@Component({
  selector: 'app-article-picker-dialog',
  imports: [TranslocoPipe, Dialog],
  host: { '(document:keydown.escape)': 'onEscape($event)' },
  template: `
    <p-dialog
      [visible]="true"
      [modal]="true"
      [closable]="false"
      [closeOnEscape]="false"
      [focusOnShow]="false"
      appendTo="body"
      [header]="'resources.picker.button' | transloco"
      [style]="{ width: '32rem', maxWidth: '92vw' }"
      data-testid="article-picker-dialog"
    >
      <div class="flex flex-col gap-3" [attr.aria-busy]="view() === 'loading'">
        <label class="flex flex-col gap-1">
          <span class="text-xs font-semibold">{{ 'resources.picker.search' | transloco }}</span>
          <input
            #searchField
            type="search"
            class="field"
            autocomplete="off"
            data-testid="article-picker-search"
            [value]="query()"
            (input)="query.set(searchField.value)"
          />
        </label>

        <p role="status" class="sr-only" data-testid="article-picker-status">
          @switch (view()) {
            @case ('loading') {
              {{ 'resources.picker.loading' | transloco }}
            }
            @case ('noOther') {
              {{ 'resources.picker.noOther' | transloco }}
            }
            @case ('noResult') {
              {{ 'resources.picker.noResult' | transloco }}
            }
            @case ('results') {
              @if (truncated()) {
                {{
                  'resources.picker.countTruncated'
                    | transloco: { shown: results().length, total: matches().length }
                }}
              } @else {
                {{
                  (results().length === 1 ? 'resources.picker.countOne' : 'resources.picker.count')
                    | transloco: { count: results().length }
                }}
              }
            }
          }
        </p>

        @switch (view()) {
          @case ('loading') {
            <p class="text-fg-muted" aria-hidden="true" data-testid="article-picker-loading">
              {{ 'resources.picker.loading' | transloco }}
            </p>
          }
          @case ('error') {
            <div role="alert" class="flash flash-danger" data-testid="article-picker-error">
              <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
              <span>{{ 'resources.picker.loadError' | transloco }}</span>
              <button
                type="button"
                class="btn btn-compact ml-auto"
                data-testid="article-picker-retry"
                (click)="retry()"
              >
                {{ 'resources.picker.retry' | transloco }}
              </button>
            </div>
          }
          @case ('noOther') {
            <p class="empty-state" data-testid="article-picker-no-other">
              {{ 'resources.picker.noOther' | transloco }}
            </p>
          }
          @case ('noResult') {
            <p class="empty-state" data-testid="article-picker-no-result">
              {{ 'resources.picker.noResult' | transloco }}
            </p>
          }
          @case ('results') {
            <ul
              class="flex max-h-[50vh] flex-col gap-1 overflow-y-auto"
              data-testid="article-picker-list"
            >
              @for (result of results(); track result.id) {
                <li>
                  <button
                    type="button"
                    class="menu-item h-auto flex-col items-start gap-0 py-2"
                    data-testid="article-picker-result"
                    (click)="pick(result)"
                  >
                    <bdi class="max-w-full break-words">{{ result.title }}</bdi>
                    <span class="max-w-full break-words text-xs text-fg-muted">
                      @for (name of result.path; track $index) {
                        @if (!$first) {
                          <span aria-hidden="true"> / </span>
                        }
                        <bdi>{{ name }}</bdi>
                      } @empty {
                        {{ 'resources.picker.uncategorized' | transloco }}
                      }
                    </span>
                  </button>
                </li>
              }
            </ul>
            @if (truncated()) {
              <p class="text-xs text-fg-muted" data-testid="article-picker-refine">
                {{ 'resources.picker.refine' | transloco }}
              </p>
            }
          }
        }

        <div class="flex gap-2 self-end">
          <button type="button" class="btn" data-testid="article-picker-cancel" (click)="cancel()">
            {{ 'resources.picker.cancel' | transloco }}
          </button>
        </div>
      </div>
    </p-dialog>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ArticlePickerDialogComponent {
  private readonly store = inject(ResourceStore);
  private readonly injector = inject(Injector);
  private readonly searchField = viewChild<ElementRef<HTMLInputElement>>('searchField');

  /** The article being edited: it cannot link to itself. */
  readonly excludeId = input.required<string>();
  /** The chosen article, or `null` when dismissed. */
  readonly closed = output<ArticlePick | null>();

  protected readonly query = signal('');

  private readonly candidates = computed(() =>
    this.store
      .articles()
      .filter((article) => article.id !== this.excludeId())
      .sort((a, b) => CATEGORY_COLLATOR.compare(a.title, b.title) || a.id.localeCompare(b.id))
      .map((article) => ({ article, folded: foldTerm(article.title) })),
  );

  protected readonly matches = computed(() => {
    const term = foldTerm(this.query().trim());
    return this.candidates().filter(({ folded }) => folded.includes(term));
  });

  protected readonly truncated = computed(() => this.matches().length > ARTICLE_PICKER_LIMIT);

  private readonly tree = computed(() => buildCategoryTree(this.store.categories()));

  protected readonly results = computed<readonly PickerResult[]>(() =>
    this.matches()
      .slice(0, ARTICLE_PICKER_LIMIT)
      .map(({ article }) => ({
        id: article.id,
        title: article.title,
        path:
          article.categoryId === null
            ? []
            : this.tree()
                .categoryPath(article.categoryId)
                .map((category) => category.name),
      })),
  );

  /** A list already read stays usable even if a later read failed. */
  protected readonly view = computed(() => {
    if (this.store.articleTitles() === null) {
      return this.store.status() === 'error' ? 'error' : 'loading';
    }
    if (this.candidates().length === 0) return 'noOther';
    return this.matches().length === 0 ? 'noResult' : 'results';
  });

  constructor() {
    afterNextRender(() => this.focusSearch(), { injector: this.injector });
  }

  protected retry(): void {
    // The button disappears with the error: keep the focus inside the dialog.
    this.focusSearch();
    void this.store.reload();
  }

  protected onEscape(event: Event): void {
    // Also stops Chromium from only clearing the search field.
    event.preventDefault();
    this.cancel();
  }

  protected cancel(): void {
    this.closed.emit(null);
  }

  protected pick(result: ArticlePick): void {
    this.closed.emit({ id: result.id, title: result.title });
  }

  private focusSearch(): void {
    this.searchField()?.nativeElement.focus();
  }
}
