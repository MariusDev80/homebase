import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { buildCategoryTree } from '../../core/resources/category-tree';
import { ResourceStore } from '../../core/resources/resource.store';
import { DataError } from '../../data';
import { randomUuid } from '../../data/clock';
import { RESOURCE_LIMITS } from '../../data/resources';
import { checkText, type TextProblem } from './article-draft';
import { categoryOptions } from './category-options';

/** Title and category of a new article; it is then written in the editor (spec resources 5.4). */
@Component({
  selector: 'app-article-new-page',
  imports: [RouterLink, TranslocoPipe],
  templateUrl: './article-new.page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ArticleNewPage {
  private readonly store = inject(ResourceStore);
  private readonly router = inject(Router);
  private readonly titleInput = viewChild<ElementRef<HTMLInputElement>>('titleInput');

  /** One id for this page: a second try of the same creation cannot make a second article. */
  private readonly id = randomUuid();
  private destroyed = false;

  protected readonly title = signal('');
  private readonly chosenCategory = signal(
    inject(ActivatedRoute).snapshot.queryParamMap.get('category'),
  );
  protected readonly busy = signal(false);
  protected readonly titleProblem = signal<TextProblem | null>(null);
  protected readonly errorKey = signal<string | null>(null);

  protected readonly options = computed(() =>
    categoryOptions(buildCategoryTree(this.store.categories()).roots),
  );
  /** An unknown category (stale address) is ignored. */
  protected readonly categoryId = computed(() => {
    const chosen = this.chosenCategory();
    return this.options().some((option) => option.id === chosen) ? chosen : null;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));
    afterNextRender(() => this.titleInput()?.nativeElement.focus());
  }

  protected onTitle(event: Event): void {
    this.title.set((event.target as HTMLInputElement).value);
    this.titleProblem.set(null);
  }

  protected onCategory(event: Event): void {
    this.chosenCategory.set((event.target as HTMLSelectElement).value || null);
  }

  protected async create(event: Event): Promise<void> {
    // The CSP forbids form submission (form-action 'none'): the form is handled here.
    event.preventDefault();
    if (this.busy()) return;
    const { text, problem } = checkText(this.title(), RESOURCE_LIMITS.articleTitleMaxChars);
    this.titleProblem.set(problem);
    if (problem !== null) {
      this.titleInput()?.nativeElement.focus();
      return;
    }
    this.busy.set(true);
    this.errorKey.set(null);
    try {
      await this.createOrRecover(text, this.categoryId());
    } catch (error) {
      this.errorKey.set(errorKey(error));
      this.busy.set(false);
      return;
    }
    if (this.destroyed) return;
    await this.router.navigate(['/resources', this.id, 'edit'], { replaceUrl: true });
    this.busy.set(false);
  }

  /** `conflict`: a former try was committed but its answer was lost. */
  private async createOrRecover(title: string, categoryId: string | null): Promise<void> {
    try {
      await this.store.createArticle({ id: this.id, title, categoryId });
    } catch (error) {
      if (!(error instanceof DataError) || error.kind !== 'conflict') throw error;
      const existing = await this.store.getArticle(this.id);
      if (existing === null) throw error;
      // What was typed since the lost try is kept.
      if (existing.title !== title || existing.categoryId !== categoryId) {
        const { body, tags } = existing;
        await this.store.updateArticle(this.id, { title, categoryId, body, tags });
      }
      await this.store.reload();
    }
  }
}

function errorKey(error: unknown): string {
  const kind = error instanceof DataError ? error.kind : 'unknown';
  const base = 'resources.editor.errors';
  if (kind === 'forbidden') return `${base}.articleLimit`;
  if (kind === 'unavailable') return `${base}.unavailable`;
  return `${base}.createFailed`;
}
