import { DestroyRef, Directive, ElementRef, inject } from '@angular/core';
import { TranslocoService } from '../../../core/i18n';
import { RESOURCE_REPOSITORY } from '../../../data/resources.tokens';
import { MISSING_CLASS, type RenderedMarkdown } from '../markdown/markdown-renderer';
import { MarkdownViewComponent } from '../markdown/markdown-view.component';
import { IMAGE_DOM } from './image-dom';

/** Images are read this far before they reach the screen. */
const NEAR_SCREEN_MARGIN = '600px';
/** The box of the text that stands for an image that cannot be shown. */
const MISSING_FRAME = `${MISSING_CLASS} inline-block rounded-box border border-default px-2`;

interface TrackedImage {
  readonly element: HTMLImageElement;
  readonly imageId: string;
  /** Only picks between two fixed types: the path itself is never used as an address. */
  readonly type: 'image/webp' | 'image/gif';
  url: string | null;
}

/**
 * Gives the images of one Markdown view their `blob:` address, read when they come near the screen.
 * Every address is revoked with the view, with its next rendering, and when its element leaves the
 * view (the plain text fallback does not emit `rendered`).
 */
@Directive({ selector: 'app-markdown-view[appArticleImages]', exportAs: 'articleImages' })
export class ArticleImages {
  private readonly repository = inject(RESOURCE_REPOSITORY);
  private readonly dom = inject(IMAGE_DOM);
  private readonly transloco = inject(TranslocoService);
  private readonly view = inject(MarkdownViewComponent, { self: true });
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  /** What is still wanted: a read that ends for an entry no longer here creates nothing. */
  private readonly tracked = new Map<Element, TrackedImage>();
  private observer: IntersectionObserver | null = null;

  constructor() {
    const mutations = new MutationObserver(() => this.releaseDetached());
    mutations.observe(this.host, { childList: true, subtree: true });
    inject(DestroyRef).onDestroy(() => {
      mutations.disconnect();
      this.releaseAll();
    });
  }

  /** To be called after each rendering of the view. */
  show(rendered: RenderedMarkdown): void {
    this.releaseAll();
    const images = this.view.images();
    for (const { element, imageId } of rendered.images) {
      const path = images.find((image) => image.id === imageId)?.path;
      const type = path?.endsWith('.gif') ? 'image/gif' : 'image/webp';
      this.tracked.set(element, { element, imageId, type, url: null });
    }
    if (this.tracked.size === 0) return;
    if (typeof IntersectionObserver === 'undefined') {
      for (const entry of this.tracked.values()) void this.load(entry);
      return;
    }
    this.observer = new IntersectionObserver((seen) => this.onSeen(seen), {
      // The page scrolls inside <main>: with the window as root, the margin would not apply.
      root: this.host.closest('main'),
      rootMargin: NEAR_SCREEN_MARGIN,
    });
    for (const element of this.tracked.keys()) this.observer.observe(element);
  }

  private onSeen(seen: readonly IntersectionObserverEntry[]): void {
    for (const { isIntersecting, target } of seen) {
      const entry = this.tracked.get(target);
      if (!isIntersecting || !entry) continue;
      this.observer?.unobserve(target);
      void this.load(entry);
    }
  }

  private async load(entry: TrackedImage): Promise<void> {
    let bytes: ArrayBuffer;
    try {
      bytes = await this.repository.readImage(entry.imageId);
    } catch {
      if (this.isWanted(entry)) this.showMissing(entry);
      return;
    }
    if (!this.isWanted(entry)) return;
    entry.url = this.dom.createObjectUrl(new Blob([bytes], { type: entry.type }));
    entry.element.addEventListener(
      'error',
      () => {
        if (this.isWanted(entry)) this.showMissing(entry);
      },
      { once: true },
    );
    entry.element.src = entry.url;
  }

  private isWanted(entry: TrackedImage): boolean {
    return this.tracked.get(entry.element) === entry && this.host.contains(entry.element);
  }

  private showMissing(entry: TrackedImage): void {
    this.release(entry);
    const label = this.transloco.translate<string>('resources.markdown.missingImage');
    const alt = entry.element.getAttribute('alt') ?? '';
    const frame = entry.element.ownerDocument.createElement('span');
    frame.className = MISSING_FRAME;
    frame.textContent = alt === '' ? label : `${alt} (${label})`;
    entry.element.replaceWith(frame);
  }

  private releaseDetached(): void {
    for (const entry of this.tracked.values()) {
      if (!this.host.contains(entry.element)) this.release(entry);
    }
  }

  private releaseAll(): void {
    this.observer?.disconnect();
    this.observer = null;
    for (const entry of this.tracked.values()) this.release(entry);
  }

  private release(entry: TrackedImage): void {
    this.tracked.delete(entry.element);
    this.observer?.unobserve(entry.element);
    if (entry.url !== null) this.dom.revokeObjectUrl(entry.url);
    entry.url = null;
  }
}
