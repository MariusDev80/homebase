import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { buildCategoryTree } from '../../core/resources/category-tree';
import { ResourceStore } from '../../core/resources/resource.store';
import { TimeDisplay } from '../../core/time/time-display';
import { DataError } from '../../data';
import type { ResourceArticle } from '../../data/resources';
import { articleOutline, type OutlineEntry } from './article-outline';
import { popTrail, pushTrail, trailState } from './article-trail';
import { ArticleImages } from './images/article-images';
import { injectArticleTrail } from './inject-article-trail';
import type { RenderedHeading, RenderedMarkdown } from './markdown/markdown-renderer';
import { MarkdownViewComponent } from './markdown/markdown-view.component';

export const HEADING_HIGHLIGHT_MS = 2_000;
const HIGHLIGHT_CLASS = 'hb-heading-target';

type State = 'loading' | 'ready' | 'absent' | 'error' | 'unavailable';

/**
 * Reading view of an article (spec resources 5.3). Angular reuses the component from one article to
 * another: everything follows the `:id` parameter, and a late answer for a former one is ignored.
 */
@Component({
  selector: 'app-article-page',
  imports: [RouterLink, TranslocoPipe, MarkdownViewComponent, ArticleImages],
  templateUrl: './article.page.html',
  styleUrl: './article.page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ArticlePage {
  private readonly store = inject(ResourceStore);
  private readonly router = inject(Router);
  private readonly time = inject(TimeDisplay);
  private readonly injector = inject(Injector);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly removeButton = viewChild<ElementRef<HTMLButtonElement>>('removeButton');
  private readonly cancelButton = viewChild<ElementRef<HTMLButtonElement>>('cancelButton');

  protected readonly state = signal<State>('loading');
  protected readonly article = signal<ResourceArticle | null>(null);
  protected readonly confirming = signal(false);
  protected readonly busy = signal(false);
  protected readonly removeFailed = signal(false);
  protected readonly outline = signal<readonly OutlineEntry<RenderedHeading>[]>([]);
  protected readonly trail = injectArticleTrail();
  protected readonly editState = computed(() => trailState(this.trail()));

  private id = '';
  private sequence = 0;
  private destroyed = false;
  private highlighted: HTMLElement | null = null;
  private highlightTimer: ReturnType<typeof setTimeout> | undefined;

  protected readonly path = computed(() =>
    buildCategoryTree(this.store.categories())
      .categoryPath(this.article()?.categoryId ?? '')
      .map((category) => category.name)
      .join(' › '),
  );
  protected readonly createdOn = computed(() => this.formatDate(this.article()?.createdAt));
  protected readonly updatedOn = computed(() => this.formatDate(this.article()?.updatedAt));

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.clearHighlight();
    });
    inject(ActivatedRoute)
      .paramMap.pipe(takeUntilDestroyed())
      .subscribe((params) => void this.load(params.get('id') ?? ''));
  }

  protected async load(id = this.id): Promise<void> {
    const mine = ++this.sequence;
    this.id = id;
    this.state.set('loading');
    this.article.set(null);
    this.outline.set([]);
    this.clearHighlight();
    this.confirming.set(false);
    this.removeFailed.set(false);
    this.busy.set(false);
    let article: ResourceArticle | null;
    try {
      article = await this.store.getArticle(id);
    } catch (error) {
      if (mine !== this.sequence) return;
      const kind = error instanceof DataError ? error.kind : null;
      // An address that is not an article id is rejected by Rust.
      if (kind === 'invalid_input') this.state.set('absent');
      else this.state.set(kind === 'unavailable' ? 'unavailable' : 'error');
      return;
    }
    if (mine !== this.sequence) return;
    this.article.set(article);
    this.state.set(article === null ? 'absent' : 'ready');
    if (article !== null) this.showTop();
  }

  protected showOutline(rendered: RenderedMarkdown): void {
    this.outline.set(articleOutline(rendered.headings));
  }

  /** Neither the address nor the history changes: the headings have no anchor. */
  protected goToSection(heading: HTMLElement): void {
    if (!this.element.contains(heading)) return;
    heading.setAttribute('tabindex', '-1');
    heading.scrollIntoView?.({ block: 'start', behavior: 'instant' });
    heading.focus({ preventScroll: true });
    this.highlight(heading);
  }

  private highlight(heading: HTMLElement): void {
    this.clearHighlight();
    // Forces a style pass, so that the animation starts again on the same title.
    void heading.offsetWidth;
    heading.classList.add(HIGHLIGHT_CLASS);
    this.highlighted = heading;
    this.highlightTimer = setTimeout(() => this.clearHighlight(), HEADING_HIGHLIGHT_MS);
  }

  private clearHighlight(): void {
    clearTimeout(this.highlightTimer);
    this.highlighted?.classList.remove(HIGHLIGHT_CLASS);
    this.highlighted = null;
  }

  /** Internal link of the body. A link to this article only goes back to its top. */
  protected openArticle(id: string): void {
    if (id === this.id) this.showTop();
    else this.goTo(id, pushTrail(this.trail(), this.id));
  }

  /** Not `Location.back()`: the editor may have been visited in between. */
  protected openPrevious(): void {
    const { last, rest } = popTrail(this.trail());
    if (last !== undefined) this.goTo(last, rest);
  }

  private goTo(id: string, trail: readonly string[]): void {
    void this.router.navigate(['/resources', id], { state: trailState(trail) });
  }

  protected askRemove(): void {
    this.removeFailed.set(false);
    this.confirming.set(true);
    this.afterRender(() => this.cancelButton()?.nativeElement.focus());
  }

  protected cancelRemove(): void {
    this.confirming.set(false);
    this.afterRender(() => this.removeButton()?.nativeElement.focus());
  }

  protected async remove(): Promise<void> {
    if (this.busy()) return;
    const id = this.id;
    this.busy.set(true);
    this.removeFailed.set(false);
    try {
      await this.store.removeArticle(id);
    } catch {
      if (id !== this.id) return;
      this.busy.set(false);
      this.removeFailed.set(true);
      this.afterRender(() => this.cancelButton()?.nativeElement.focus());
      return;
    }
    // The user may have gone elsewhere in the meantime: do not pull them back.
    if (this.destroyed || id !== this.id) return;
    this.busy.set(false);
    await this.router.navigate(['/resources']);
  }

  private showTop(): void {
    this.afterRender(() => {
      const main = this.element.closest('main');
      if (main) main.scrollTop = 0;
      this.heading()?.nativeElement.focus({ preventScroll: true });
    });
  }

  private afterRender(action: () => void): void {
    afterNextRender(action, { injector: this.injector });
  }

  private formatDate(iso: string | undefined): string {
    if (iso === undefined) return '';
    try {
      return this.time.formatInstant(iso, 'date');
    } catch {
      return iso;
    }
  }
}
