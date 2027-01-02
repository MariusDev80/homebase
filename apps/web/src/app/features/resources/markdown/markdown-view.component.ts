import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  ViewEncapsulation,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { TranslocoService } from '../../../core/i18n';
import { LinkTrust, RESOURCES_CONTEXT, type LinkVerdict } from '../../../core/resources/link-trust';
import { ResourceStore } from '../../../core/resources/resource.store';
import { UrlOpener } from '../../../core/system/url-opener';
import type { ResourceImage } from '../../../data/resources';
import { ExternalLinkDialogComponent } from '../links/external-link-dialog.component';
import {
  renderMarkdown,
  type MarkdownContext,
  type RenderedCodeBlock,
  type RenderedMarkdown,
  type ResourceLink,
} from './markdown-renderer';

export const COPIED_LABEL_MS = 2_000;
export const COPY_FAILED_LABEL_MS = 5_000;
/** The status is emptied, then filled after this pause, so that it is announced again. */
export const ANNOUNCE_DELAY_MS = 100;

const COPY_ICONS = {
  copy: 'pi pi-clipboard',
  copied: 'pi pi-check text-success',
  copyFailed: 'pi pi-exclamation-triangle text-danger',
} as const;

type ExternalLink = Extract<ResourceLink, { kind: 'external' }>;

interface Warning {
  readonly link: ExternalLink;
  readonly verdict: Exclude<LinkVerdict, 'trusted'>;
}

/** A paragraph made of images only may be wider than the text (spec resources-settings, 6). */
function markImageParagraphs({ images }: RenderedMarkdown): void {
  for (const { element } of images) {
    const paragraph = element.closest('p');
    if (paragraph?.textContent?.trim() === '') paragraph.classList.add('hb-markdown-wide');
  }
}

/** Sanitised view of an article body. Links are activated here: none has an address in the DOM. */
@Component({
  selector: 'app-markdown-view',
  imports: [TranslocoPipe, ExternalLinkDialogComponent],
  // The Markdown has its own element: replacing its content must not erase the rest of the view,
  // and the rest must not get the Markdown styles.
  template: `
    <!-- Delegation only: what is focused and activated is a link inside. -->
    <!-- eslint-disable-next-line @angular-eslint/template/interactive-supports-focus -->
    <div
      #content
      class="hb-markdown"
      (click)="onClick($event)"
      (keydown.enter)="onEnter($event)"
    ></div>
    <p role="status" class="sr-only" data-testid="code-copy-status">{{ announcement() }}</p>
    @if (openFailed()) {
      <p
        role="alert"
        class="flash flash-danger sticky bottom-2 mt-3"
        data-testid="link-open-failed"
      >
        <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
        {{ 'resources.links.openFailed' | transloco }}
      </p>
    }
    @if (warning(); as w) {
      @defer (on immediate) {
        <app-external-link-dialog
          [url]="w.link.url"
          [text]="w.link.text"
          [verdict]="w.verdict"
          (closed)="closeWarning()"
        />
      } @error {
        <span #warningLoadFailed hidden></span>
      }
    }
  `,
  styleUrl: './markdown-view.component.css',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  // `relative`: the hidden status stays in the page instead of stretching the window.
  host: { class: 'block relative' },
})
export class MarkdownViewComponent {
  readonly source = input.required<string>();
  readonly images = input<readonly ResourceImage[]>([]);
  /** Id of the article of an activated internal link. */
  readonly articleActivated = output<string>();
  /** After each insertion. The fragment is empty by then: its nodes are in the view. */
  readonly rendered = output<RenderedMarkdown>();

  private readonly content = viewChild.required<ElementRef<HTMLElement>>('content');
  private readonly warningLoadFailed = viewChild<ElementRef>('warningLoadFailed');
  private readonly store = inject(ResourceStore);
  private readonly transloco = inject(TranslocoService);
  private readonly trust = inject(LinkTrust);
  private readonly opener = inject(UrlOpener);
  private links: ReadonlyMap<Element, ResourceLink> = new Map();

  protected readonly warning = signal<Warning | null>(null);
  protected readonly openFailed = signal(false);
  protected readonly announcement = signal('');
  private announceTimer: ReturnType<typeof setTimeout> | undefined;
  /** Timers putting back the icon of the copy buttons. */
  private readonly labelTimers = new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>();
  /** Last copy asked by each button: a late answer to a former one is ignored. */
  private readonly copyAttempts = new WeakMap<HTMLButtonElement, number>();
  /** Changes with the content: what was started for a previous content is dropped. */
  private generation = 0;
  /** Generation of the external link being looked up or opened; null when there is none. */
  private processing: number | null = null;

  constructor() {
    // Titles are only tracked through their availability, so that a save (which changes the list)
    // does not rebuild the view; it is rendered once more when the list first arrives.
    const titlesAvailable = computed(() => this.store.articleTitles() !== null);
    effect(() => {
      const source = this.source();
      const images = this.images();
      titlesAvailable();
      untracked(() => this.render(source, images));
    });
    // A failed download is not retried by `@defer`: say so, and never open instead.
    effect(() => {
      if (this.warningLoadFailed() === undefined) return;
      untracked(() => {
        this.warning.set(null);
        this.openFailed.set(true);
      });
    });
    inject(DestroyRef).onDestroy(() => {
      this.generation++;
      this.clearCopyState();
    });
  }

  protected closeWarning(): void {
    this.warning.set(null);
  }

  protected onClick(event: MouseEvent): void {
    if (event.button === 0) this.activate(event);
  }

  protected onEnter(event: Event): void {
    if (!(event as KeyboardEvent).repeat) this.activate(event);
  }

  private activate(event: Event): void {
    const found = this.linkAt(event.target);
    if (found === undefined) return;
    event.preventDefault();
    const { element, link } = found;
    if (link.kind === 'article') {
      this.articleActivated.emit(link.id);
      return;
    }
    // The second click of a double click must not open a second time.
    if (event instanceof MouseEvent && event.detail > 1) return;
    if (this.processing === this.generation || this.warning() !== null) return;
    // The dialog gives the focus back to the element that has it when it is created.
    element.focus({ preventScroll: true });
    void this.follow(link);
  }

  /** Only a `trusted` verdict opens from here; every other one goes through the warning. */
  private async follow(link: ExternalLink): Promise<void> {
    const generation = this.generation;
    this.processing = generation;
    this.openFailed.set(false);
    const verdict = await this.trust.lookup(link.url);
    if (generation !== this.generation) return;
    if (verdict === 'trusted') {
      try {
        await this.opener.open(RESOURCES_CONTEXT, link.url);
      } catch {
        if (generation === this.generation) this.openFailed.set(true);
      }
    } else {
      this.warning.set({ link, verdict });
    }
    if (generation === this.generation) this.processing = null;
  }

  private linkAt(
    target: EventTarget | null,
  ): { element: HTMLElement; link: ResourceLink } | undefined {
    const content = this.content().nativeElement;
    let element = target instanceof Element ? target : null;
    while (element !== null && element !== content) {
      const link = this.links.get(element);
      if (link !== undefined) return { element: element as HTMLElement, link };
      element = element.parentElement;
    }
    return undefined;
  }

  private render(source: string, images: readonly ResourceImage[]): void {
    // A warning about a link that may no longer be there is withdrawn, never acted on.
    this.generation++;
    this.warning.set(null);
    this.openFailed.set(false);
    this.clearCopyState();
    const content = this.content().nativeElement;
    const context: MarkdownContext = {
      images,
      articleTitles: this.store.articleTitles(),
      missingImage: (alt) => this.missing('resources.markdown.missingImage', alt),
      missingArticle: (text) => this.missing('resources.markdown.missingArticle', text),
    };
    let result: RenderedMarkdown;
    try {
      result = renderMarkdown(source, context);
    } catch {
      // marked overflows the stack on absurd nesting: show the source as plain text, and never
      // keep the previous article on screen.
      this.links = new Map();
      content.textContent = source;
      return;
    }
    this.links = result.links;
    markImageParagraphs(result);
    // Only after sanitising: nothing of the article can make or change these buttons.
    for (const block of result.codeBlocks) this.frameCodeBlock(block);
    content.replaceChildren(result.fragment);
    this.rendered.emit(result);
  }

  private frameCodeBlock({ element, language }: RenderedCodeBlock): void {
    const document = element.ownerDocument;
    // Without the line end added by the renderer.
    const text = (element.querySelector('code') ?? element).textContent?.replace(/\n$/, '') ?? '';
    const frame = document.createElement('div');
    frame.className = 'hb-code-block';
    const bar = document.createElement('div');
    bar.className = 'hb-code-bar';
    if (language !== null) {
      const label = document.createElement('span');
      label.className = 'hb-code-language';
      label.textContent = language;
      bar.append(label);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-invisible btn-icon btn-compact hb-code-copy';
    const icon = document.createElement('i');
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon);
    this.showCopyState(button, 'copy');
    button.addEventListener('click', () => void this.copyCode(button, text));
    bar.append(button);
    element.replaceWith(frame);
    frame.append(bar, element);
  }

  private async copyCode(button: HTMLButtonElement, text: string): Promise<void> {
    const generation = this.generation;
    const attempt = (this.copyAttempts.get(button) ?? 0) + 1;
    this.copyAttempts.set(button, attempt);
    let copied = true;
    try {
      // Throws as well when the clipboard API is missing.
      await navigator.clipboard.writeText(text);
    } catch {
      copied = false;
    }
    if (generation !== this.generation || this.copyAttempts.get(button) !== attempt) return;
    this.showCopyState(button, copied ? 'copied' : 'copyFailed');
    clearTimeout(this.labelTimers.get(button));
    this.labelTimers.set(
      button,
      setTimeout(
        () => this.showCopyState(button, 'copy'),
        copied ? COPIED_LABEL_MS : COPY_FAILED_LABEL_MS,
      ),
    );
    this.announce(this.label(copied ? 'codeCopied' : 'codeCopyFailed'));
  }

  private showCopyState(button: HTMLButtonElement, state: keyof typeof COPY_ICONS): void {
    const name = this.label(state);
    button.title = name;
    button.setAttribute('aria-label', name);
    if (button.firstElementChild) button.firstElementChild.className = COPY_ICONS[state];
  }

  private announce(message: string): void {
    clearTimeout(this.announceTimer);
    this.announcement.set('');
    this.announceTimer = setTimeout(() => this.announcement.set(message), ANNOUNCE_DELAY_MS);
  }

  private clearCopyState(): void {
    for (const timer of this.labelTimers.values()) clearTimeout(timer);
    this.labelTimers.clear();
    clearTimeout(this.announceTimer);
    this.announcement.set('');
  }

  private label(key: string): string {
    return this.transloco.translate<string>(`resources.markdown.${key}`);
  }

  /** The user's text is not passed to Transloco, which would interpolate `{{ }}` in it. */
  private missing(key: string, text: string): string {
    const label = this.transloco.translate<string>(key);
    return text === '' ? label : `${text} (${label})`;
  }
}
