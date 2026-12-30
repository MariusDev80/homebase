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
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { buildCategoryTree } from '../../core/resources/category-tree';
import { ResourceStore } from '../../core/resources/resource.store';
import { PendingWrites } from '../../core/widgets';
import { DataError } from '../../data';
import { RESOURCE_LIMITS, type ResourceImage } from '../../data/resources';
import { ArticleDraft, BODY_COUNTER_FROM } from './article-draft';
import type { LeavableEditor } from './article-saved.guard';
import { categoryOptions } from './category-options';
import { MarkdownViewComponent } from './markdown/markdown-view.component';

type State = 'loading' | 'ready' | 'absent' | 'error' | 'unavailable';
type Tab = 'write' | 'preview';

/** Editor of an article, saved as it is typed (spec resources 5.5). */
@Component({
  selector: 'app-article-editor-page',
  imports: [RouterLink, TranslocoPipe, MarkdownViewComponent],
  templateUrl: './article-editor.page.html',
  styleUrl: './article-editor.page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:visibilitychange)': 'onVisibility()',
    // A reload of the window destroys nothing: write what is pending before it happens.
    '(window:beforeunload)': 'flush()',
  },
})
export class ArticleEditorPage implements LeavableEditor {
  private readonly store = inject(ResourceStore);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);
  private readonly pendingWrites = inject(PendingWrites);
  private readonly injector = inject(Injector);
  private readonly textarea = viewChild<ElementRef<HTMLTextAreaElement>>('bodyArea');
  private readonly retryButton = viewChild<ElementRef<HTMLButtonElement>>('retryButton');
  private readonly writeTab = viewChild<ElementRef<HTMLButtonElement>>('writeTab');
  private readonly previewTab = viewChild<ElementRef<HTMLButtonElement>>('previewTab');

  protected readonly counterFrom = BODY_COUNTER_FROM;
  protected readonly bodyMax = RESOURCE_LIMITS.bodyMaxChars;

  protected readonly state = signal<State>('loading');
  protected readonly draft = signal<ArticleDraft | null>(null);
  /** Same array until the images change, so that the preview is not rebuilt for nothing. */
  protected readonly images = signal<readonly ResourceImage[]>([]);
  protected readonly tab = signal<Tab>('write');
  /** Address of a departure that was refused; null: nothing to show. */
  protected readonly blockedUrl = signal<string | null>(null);
  protected readonly leaving = signal(false);

  private id = '';
  private sequence = 0;
  private discarding = false;
  private destroyed = false;

  protected readonly options = computed(() =>
    categoryOptions(buildCategoryTree(this.store.categories()).roots),
  );
  protected readonly tagSuggestions = computed(() => {
    const own = new Set(
      this.draft()
        ?.tags()
        .map((tag) => tag.toLowerCase()),
    );
    const all = new Map<string, string>();
    for (const article of this.store.articles()) {
      for (const tag of article.tags) {
        const key = tag.toLowerCase();
        if (!own.has(key)) all.set(key, tag);
      }
    }
    return [...all.values()].sort((a, b) => a.localeCompare(b, 'fr'));
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      // Last chance to write what was typed just before the page disappears.
      this.draft()?.dispose();
    });
    inject(ActivatedRoute)
      .paramMap.pipe(takeUntilDestroyed())
      .subscribe((params) => {
        const id = params.get('id') ?? '';
        if (id !== this.id) void this.load(id);
      });
  }

  protected async load(id = this.id): Promise<void> {
    const mine = ++this.sequence;
    this.id = id;
    this.draft()?.dispose();
    this.draft.set(null);
    this.state.set('loading');
    this.tab.set('write');
    this.blockedUrl.set(null);
    this.discarding = false;
    try {
      const article = await this.store.getArticle(id);
      if (mine !== this.sequence || this.destroyed) return;
      if (article === null) {
        this.state.set('absent');
        return;
      }
      this.images.set(article.images);
      this.draft.set(
        new ArticleDraft(
          id,
          article,
          (articleId, input) => this.store.updateArticle(articleId, input),
          this.pendingWrites,
        ),
      );
      this.state.set('ready');
      this.afterRender(() => this.textarea()?.nativeElement.focus({ preventScroll: true }));
    } catch (error) {
      if (mine !== this.sequence || this.destroyed) return;
      const kind = error instanceof DataError ? error.kind : null;
      if (kind === 'invalid_input') this.state.set('absent');
      else this.state.set(kind === 'unavailable' ? 'unavailable' : 'error');
    }
  }

  /**
   * Replaces the selection of the body, puts the cursor after the inserted text and saves. Used by
   * the insertion buttons; the image and article link lots call it too. A caller that awaits before
   * inserting must check that the same article is still edited.
   */
  insertAtSelection(text: string): void {
    const draft = this.draft();
    const area = this.textarea()?.nativeElement;
    if (!draft || !area || draft.missing()) return;
    area.setRangeText(text, area.selectionStart, area.selectionEnd, 'end');
    draft.setBody(area.value);
    area.focus();
  }

  protected insertHeading(): void {
    const area = this.textarea()?.nativeElement;
    if (!area) return;
    const start = area.selectionStart;
    const lineBreak = start === 0 || area.value[start - 1] === '\n' ? '' : '\n';
    this.insertAtSelection(`${lineBreak}# ${area.value.slice(start, area.selectionEnd)}`);
  }

  protected insertExternalLink(): void {
    const area = this.textarea()?.nativeElement;
    if (!area) return;
    const selected =
      area.value.slice(area.selectionStart, area.selectionEnd) ||
      this.transloco.translate<string>('resources.editor.linkText');
    this.insertAtSelection(`[${selected}](https://)`);
    // Just before the closing parenthesis, where the address is typed.
    const end = area.selectionEnd - 1;
    area.setSelectionRange(end, end);
  }

  protected onTitle(event: Event): void {
    this.draft()?.setTitle((event.target as HTMLInputElement).value);
  }

  protected onBody(event: Event): void {
    this.draft()?.setBody((event.target as HTMLTextAreaElement).value);
  }

  protected onCategory(event: Event): void {
    this.draft()?.setCategory((event.target as HTMLSelectElement).value || null);
  }

  protected onTagInput(event: Event): void {
    const draft = this.draft();
    if (!draft) return;
    const value = (event.target as HTMLInputElement).value;
    draft.setTagInput(value);
    if (value.includes(',')) draft.commitTags();
  }

  protected onTagEnter(event: Event): void {
    event.preventDefault();
    this.draft()?.commitTags();
  }

  protected onTagBlur(event: Event): void {
    // The window losing the focus leaves the field active: the tag is still being typed.
    if (document.activeElement !== event.target) this.draft()?.commitTags();
  }

  protected onTabKey(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next: Tab = this.tab() === 'write' ? 'preview' : 'write';
    this.tab.set(next);
    (next === 'write' ? this.writeTab() : this.previewTab())?.nativeElement.focus();
  }

  /** A link of the preview is a navigation like any other: the guard saves first. */
  protected openArticle(id: string): void {
    void this.router.navigate(['/resources', id]);
  }

  protected flush(): void {
    void this.draft()?.flush();
  }

  /** Focus lost somewhere in the page. The tag field is committed by its own blur. */
  protected saveOnBlur(): void {
    // Reaching for "Quitter sans enregistrer" must not write.
    if (this.blockedUrl() !== null) return;
    void this.draft()?.saveNow();
  }

  protected onVisibility(): void {
    if (document.visibilityState === 'hidden') this.flush();
  }

  async canLeave(url: string): Promise<boolean> {
    const draft = this.draft();
    if (this.discarding || !draft) return true;
    await draft.flush();
    if (!draft.hasUnsaved()) return true;
    this.blockedUrl.set(url);
    this.afterRender(() => this.retryButton()?.nativeElement.focus());
    return false;
  }

  /** "Réessayer": saves, then goes where the user wanted to go. */
  protected async retryLeave(): Promise<void> {
    const url = this.blockedUrl();
    const draft = this.draft();
    if (url === null || !draft || this.leaving()) return;
    this.leaving.set(true);
    await draft.flush();
    // The guard runs again and keeps the banner if something is still unsaved.
    if (!draft.hasUnsaved()) {
      this.blockedUrl.set(null);
      await this.router.navigateByUrl(url);
    }
    this.leaving.set(false);
  }

  protected async leaveWithoutSaving(): Promise<void> {
    const url = this.blockedUrl();
    const draft = this.draft();
    if (url === null || !draft || this.leaving()) return;
    this.leaving.set(true);
    this.discarding = true;
    draft.discard();
    this.blockedUrl.set(null);
    let left = false;
    try {
      left = await this.router.navigateByUrl(url);
    } finally {
      this.discarding = false;
      this.leaving.set(false);
      // Still on the same article: keep saving it.
      if (!this.destroyed && this.draft() === draft) {
        draft.resume();
        if (!left) this.blockedUrl.set(url);
      }
    }
  }

  private afterRender(action: () => void): void {
    afterNextRender(action, { injector: this.injector });
  }
}
