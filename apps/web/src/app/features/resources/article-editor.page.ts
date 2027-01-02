import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { buildCategoryTree } from '../../core/resources/category-tree';
import { escapeMarkdownText } from '../../core/resources/escape-markdown';
import { ResourceStore } from '../../core/resources/resource.store';
import { PendingWrites } from '../../core/widgets';
import { DataError } from '../../data';
import { RESOURCE_LIMITS, type ResourceImage } from '../../data/resources';
import { RESOURCE_REPOSITORY } from '../../data/resources.tokens';
import { ArticleDraft, BODY_COUNTER_FROM } from './article-draft';
import type { LeavableEditor } from './article-saved.guard';
import { pushTrail, trailState } from './article-trail';
import { categoryOptions } from './category-options';
import { ArticleImages } from './images/article-images';
import { CanvasImageNormalizer } from './images/canvas-image-normalizer';
import { ImageNormalizer } from './images/image-normalizer';
import { ImageUploads } from './images/image-uploads';
import { injectArticleTrail } from './inject-article-trail';
import {
  ArticlePickerDialogComponent,
  type ArticlePick,
} from './links/article-picker-dialog.component';
import { MarkdownViewComponent } from './markdown/markdown-view.component';

/** An addition shorter than this does not flash a banner when leaving. */
export const IMAGE_WAIT_BANNER_DELAY_MS = 500;
/** Side by side, the preview follows the typing after this pause. */
export const PREVIEW_DELAY_MS = 300;
/** From this width of the window, the text and the preview are side by side. */
const WIDE_QUERY = '(min-width: 1100px)';

type State = 'loading' | 'ready' | 'absent' | 'error' | 'unavailable';
type Tab = 'write' | 'preview';

/** What was being written when the article picker opened. */
interface PickerSession {
  readonly draft: ArticleDraft;
  readonly start: number;
  readonly end: number;
}

/** Editor of an article, saved as it is typed (spec resources 5.5). */
@Component({
  selector: 'app-article-editor-page',
  imports: [
    RouterLink,
    TranslocoPipe,
    MarkdownViewComponent,
    ArticleImages,
    // Only used inside @defer blocks: loaded on demand.
    ArticlePickerDialogComponent,
  ],
  providers: [{ provide: ImageNormalizer, useExisting: CanvasImageNormalizer }],
  templateUrl: './article-editor.page.html',
  styleUrl: './article-editor.page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:visibilitychange)': 'onVisibility()',
    // A reload of the window destroys nothing: write what is pending before it happens.
    '(window:beforeunload)': 'onBeforeUnload($event)',
  },
})
export class ArticleEditorPage implements LeavableEditor {
  private readonly store = inject(ResourceStore);
  private readonly repository = inject(RESOURCE_REPOSITORY);
  private readonly normalizer = inject(ImageNormalizer);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);
  private readonly pendingWrites = inject(PendingWrites);
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);
  private readonly textarea = viewChild<ElementRef<HTMLTextAreaElement>>('bodyArea');
  private readonly retryButton = viewChild<ElementRef<HTMLButtonElement>>('retryButton');
  private readonly writeTab = viewChild<ElementRef<HTMLButtonElement>>('writeTab');
  private readonly previewTab = viewChild<ElementRef<HTMLButtonElement>>('previewTab');
  private readonly previewPanel = viewChild<ElementRef<HTMLElement>>('previewPanel');
  private readonly blockedBanner = viewChild<ElementRef<HTMLElement>>('blockedBanner');
  private readonly imageWaitBanner = viewChild<ElementRef<HTMLElement>>('imageWaitBanner');

  protected readonly counterFrom = BODY_COUNTER_FROM;
  protected readonly bodyMax = RESOURCE_LIMITS.bodyMaxChars;

  protected readonly state = signal<State>('loading');
  protected readonly draft = signal<ArticleDraft | null>(null);
  /** Same array until the images change, so that the preview is not rebuilt for nothing. */
  protected readonly images = signal<readonly ResourceImage[]>([]);
  /** One per draft, so that nothing of an article shows on another. */
  protected readonly uploads = signal<ImageUploads | null>(null);
  protected readonly tab = signal<Tab>('write');
  protected readonly wide = signal(false);
  /** Body shown by the preview side by side: rendering at each key would be too costly. */
  protected readonly previewBody = signal('');
  /** Non null while the article picker is wanted. */
  protected readonly picker = signal<PickerSession | null>(null);
  /** Angular remembers that a @defer block failed to load: the retry goes through a second one. */
  protected readonly pickerRetried = signal(false);
  /** Address of a departure that was refused; null: nothing to show. */
  protected readonly blockedUrl = signal<string | null>(null);
  /** Navigation state of that departure, replayed with it. */
  private blockedState: Record<string, unknown> | undefined;
  private readonly trail = injectArticleTrail();
  protected readonly backState = computed(() => trailState(this.trail()));
  protected readonly leaving = signal(false);
  /** A departure has been waiting for an image for a while. */
  protected readonly waitingForImage = signal(false);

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
    this.watchWidth();
    effect((onCleanup) => {
      const draft = this.draft();
      if (!draft || !this.wide()) return;
      const body = draft.body();
      const timer = setTimeout(() => this.previewBody.set(body), PREVIEW_DELAY_MS);
      onCleanup(() => clearTimeout(timer));
    });
    // The refusal is over as soon as nothing is left to save.
    effect(() => {
      const draft = this.draft();
      if (!draft || this.blockedUrl() === null) return;
      // What `hasUnsaved` depends on: a save, the tag field, the title.
      draft.saveState();
      draft.tagInput();
      draft.titleProblem();
      if (draft.hasUnsaved()) return;
      untracked(() => {
        const banner = this.blockedBanner();
        this.blockedUrl.set(null);
        this.keepFocus(banner);
      });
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
    this.uploads.set(null);
    this.picker.set(null);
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
      const draft = new ArticleDraft(
        id,
        article,
        (articleId, input) => this.store.updateArticle(articleId, input),
        this.pendingWrites,
      );
      this.draft.set(draft);
      this.previewBody.set(draft.body());
      this.uploads.set(this.uploadsOf(draft));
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
    const area = this.textarea()?.nativeElement;
    const draft = this.draft();
    if (!area || !draft || draft.missing()) return;
    // Focused first: only then does the insertion join the undo history.
    area.focus();
    this.replaceSelection(text);
  }

  /** The files chosen with the "Image" button. */
  protected onImageFiles(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    // So that choosing the same file again is a change.
    input.value = '';
    // Back to the text now: nothing takes the focus later, when an image arrives.
    if (files.length > 0) this.textarea()?.nativeElement.focus();
    this.uploads()?.add(files, false);
  }

  /** A paste with text (Word and Excel give both) stays an ordinary paste. */
  protected onBodyPaste(event: ClipboardEvent): void {
    const data = event.clipboardData;
    if (!data || this.draft()?.missing() || Array.from(data.types).includes('text/plain')) return;
    const files = Array.from(data.items)
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file) => file !== null);
    if (files.length === 0) return;
    event.preventDefault();
    this.uploads()?.add(files, true);
  }

  protected insertHeading(level: 1 | 2): void {
    const area = this.textarea()?.nativeElement;
    if (!area) return;
    const start = area.selectionStart;
    const lineBreak = start === 0 || area.value[start - 1] === '\n' ? '' : '\n';
    this.insertAtSelection(
      `${lineBreak}${'#'.repeat(level)} ${area.value.slice(start, area.selectionEnd)}`,
    );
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

  protected openArticlePicker(): void {
    const draft = this.draft();
    const area = this.textarea()?.nativeElement;
    if (!draft || !area) return;
    this.pickerRetried.set(false);
    this.picker.set({ draft, start: area.selectionStart, end: area.selectionEnd });
  }

  /** The picker answered, or was dismissed: back to the text, then the link if there is one. */
  protected onArticlePicked(pick: ArticlePick | null): void {
    const session = this.picker();
    this.picker.set(null);
    const area = this.textarea()?.nativeElement;
    if (!session || !area || this.destroyed || this.draft() !== session.draft) return;
    area.focus();
    // An image added meanwhile went after the selection, which is therefore still in place.
    area.setSelectionRange(session.start, session.end);
    if (pick === null) return;
    const selected = area.value.slice(session.start, session.end);
    let text = selected;
    if (selected === '' || /[\r\n]/.test(selected)) {
      text = escapeMarkdownText(pick.title);
      // Several lines cannot be the text of a link: kept, with the link after them.
      area.setSelectionRange(session.end, session.end);
    }
    this.insertAtSelection(`[${text}](resources/${pick.id})`);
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
    const field = event.target as HTMLInputElement;
    draft.setTagInput(field.value);
    if (field.value.includes(',')) this.commitTagField(draft, field);
  }

  protected onTagEnter(event: Event): void {
    event.preventDefault();
    const draft = this.draft();
    if (draft) this.commitTagField(draft, event.target as HTMLInputElement);
  }

  protected onTagBlur(event: Event): void {
    // The window losing the focus leaves the field active: the tag is still being typed.
    const draft = this.draft();
    if (!draft || document.activeElement === event.target) return;
    this.commitTagField(draft, event.target as HTMLInputElement);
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
    const trail = id === this.id ? this.trail() : pushTrail(this.trail(), this.id);
    void this.router.navigate(['/resources', id], { state: trailState(trail) });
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

  protected onBeforeUnload(event: Event): void {
    const unsaved = (this.draft()?.hasUnsaved() ?? false) || (this.uploads()?.pending() ?? 0) > 0;
    this.flush();
    if (unsaved) event.preventDefault();
  }

  /** "Quitter sans attendre l'image": the text is still saved. */
  protected leaveWithoutImage(): void {
    this.uploads()?.abandon();
  }

  async canLeave(url: string): Promise<boolean> {
    const draft = this.draft();
    if (this.discarding || !draft) return true;
    // Read before any wait, while this departure is the current navigation.
    const state = this.router.currentNavigation()?.extras.state;
    const uploads = this.uploads();
    let added = true;
    let images: readonly ResourceImage[];
    do {
      // An image being added goes into the text first, so that it is saved with it.
      if (uploads && uploads.pending() > 0) {
        added = (await this.waitForImages(uploads)) && added;
      }
      // Left without saving, or for another article, while waiting.
      if (this.destroyed || this.draft() !== draft) return false;
      images = this.images();
      await draft.flush();
      if (this.destroyed || this.draft() !== draft) return false;
      // Again for what was added, or arrived, while saving.
    } while ((uploads?.pending() ?? 0) > 0 || this.images() !== images);
    // A failed addition refuses this departure only: the report on screen says why.
    if (!draft.hasUnsaved()) return added;
    // The banner has to be reachable.
    this.picker.set(null);
    this.blockedState = state;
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
    try {
      await draft.flush();
      // The guard runs again and keeps the banner if something is still unsaved.
      if (!draft.hasUnsaved()) {
        this.blockedUrl.set(null);
        await this.router.navigateByUrl(url, { state: this.blockedState });
      }
    } finally {
      this.leaving.set(false);
    }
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
      left = await this.router.navigateByUrl(url, { state: this.blockedState });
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

  /** Called from the constructor only. */
  private watchWidth(): void {
    const query = this.document.defaultView?.matchMedia?.(WIDE_QUERY);
    if (!query) return;
    this.wide.set(query.matches);
    const listener = (event: MediaQueryListEvent) => this.onWidth(event.matches);
    query.addEventListener('change', listener);
    inject(DestroyRef).onDestroy(() => query.removeEventListener('change', listener));
  }

  /** The focus is read here, before the page is rendered again. */
  private onWidth(wide: boolean): void {
    const active = this.document.activeElement;
    if (wide) {
      const onTab = [this.writeTab(), this.previewTab()].some(
        (tab) => tab?.nativeElement === active,
      );
      this.previewBody.set(this.draft()?.body() ?? '');
      this.wide.set(true);
      if (onTab) this.afterRender(() => this.textarea()?.nativeElement.focus());
    } else {
      const inPreview = this.previewPanel()?.nativeElement.contains(active) ?? false;
      this.tab.set(inPreview ? 'preview' : 'write');
      this.wide.set(false);
    }
  }

  private replaceSelection(text: string): void {
    const draft = this.draft();
    const area = this.textarea()?.nativeElement;
    if (!draft || !area || draft.missing()) return;
    // `execCommand` keeps Ctrl+Z working, but only acts on the focused field (and not in jsdom).
    const typed =
      document.activeElement === area &&
      typeof document.execCommand === 'function' &&
      document.execCommand('insertText', false, text);
    if (!typed) area.setRangeText(text, area.selectionStart, area.selectionEnd, 'end');
    // `execCommand` has already reported the text through its `input` event.
    if (draft.body() !== area.value) draft.setBody(area.value);
  }

  private commitTagField(draft: ArticleDraft, field: HTMLInputElement): void {
    draft.commitTags();
    // The binding does not see a value that changed and came back within one event.
    field.value = draft.tagInput();
  }

  private async waitForImages(uploads: ImageUploads): Promise<boolean> {
    const timer = setTimeout(() => this.waitingForImage.set(true), IMAGE_WAIT_BANNER_DELAY_MS);
    try {
      return await uploads.settled();
    } finally {
      clearTimeout(timer);
      const banner = this.imageWaitBanner();
      this.waitingForImage.set(false);
      this.keepFocus(banner);
    }
  }

  /** A banner about to disappear gives the focus back to the editor. */
  private keepFocus(banner: ElementRef<HTMLElement> | undefined): void {
    if (this.destroyed || !banner?.nativeElement.contains(document.activeElement)) return;
    const toText = this.wide() || this.tab() === 'write';
    (toText ? this.textarea() : this.previewTab())?.nativeElement.focus();
  }

  private uploadsOf(draft: ArticleDraft): ImageUploads {
    return new ImageUploads({
      normalize: (file) => this.normalizer.normalize(file),
      upload: (bytes) => this.repository.addImage(draft.id, bytes),
      isCurrent: () => !this.destroyed && this.draft() === draft && !draft.missing(),
      insert: (image, alt) => this.insertImage(image, alt),
    });
  }

  private insertImage(image: ResourceImage, alt: string): void {
    // First, so that the preview knows the image when the text cites it.
    this.images.update((images) => [...images, image]);
    const area = this.textarea()?.nativeElement;
    // At the cursor: what was selected while the image was being added is not overwritten.
    area?.setSelectionRange(area.selectionEnd, area.selectionEnd);
    this.replaceSelection(`![${alt}](${image.path})`);
  }

  private afterRender(action: () => void): void {
    afterNextRender(action, { injector: this.injector });
  }
}
