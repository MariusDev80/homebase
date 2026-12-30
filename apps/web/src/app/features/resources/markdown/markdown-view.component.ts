import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  ViewEncapsulation,
  computed,
  effect,
  inject,
  input,
  output,
  untracked,
} from '@angular/core';
import { TranslocoService } from '../../../core/i18n';
import { ResourceStore } from '../../../core/resources/resource.store';
import type { ResourceImage } from '../../../data/resources';
import {
  renderMarkdown,
  type MarkdownContext,
  type RenderedMarkdown,
  type ResourceLink,
} from './markdown-renderer';

/** Sanitised view of an article body. Links are activated here: none has an address in the DOM. */
@Component({
  selector: 'app-markdown-view',
  template: '',
  styleUrl: './markdown-view.component.css',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'hb-markdown',
    '(click)': 'onClick($event)',
    '(keydown.enter)': 'onEnter($event)',
  },
})
export class MarkdownViewComponent {
  readonly source = input.required<string>();
  readonly images = input<readonly ResourceImage[]>([]);
  /** Id of the article of an activated internal link. */
  readonly articleActivated = output<string>();
  /** After each insertion. The fragment is empty by then: its nodes are in the view. */
  readonly rendered = output<RenderedMarkdown>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly store = inject(ResourceStore);
  private readonly transloco = inject(TranslocoService);
  private links: ReadonlyMap<Element, ResourceLink> = new Map();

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
  }

  protected onClick(event: MouseEvent): void {
    if (event.button === 0) this.activate(event);
  }

  protected onEnter(event: Event): void {
    if (!(event as KeyboardEvent).repeat) this.activate(event);
  }

  private activate(event: Event): void {
    const link = this.linkAt(event.target);
    if (link === undefined) return;
    event.preventDefault();
    if (link.kind === 'article') this.articleActivated.emit(link.id);
    // External link: nothing until the warning dialog of lot R11 (spec resources 5.7). Never open
    // an address from here without it.
  }

  private linkAt(target: EventTarget | null): ResourceLink | undefined {
    let element = target instanceof Element ? target : null;
    while (element !== null && element !== this.host) {
      const link = this.links.get(element);
      if (link !== undefined) return link;
      element = element.parentElement;
    }
    return undefined;
  }

  private render(source: string, images: readonly ResourceImage[]): void {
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
      this.host.textContent = source;
      return;
    }
    this.links = result.links;
    this.host.replaceChildren(result.fragment);
    this.rendered.emit(result);
  }

  /** The user's text is not passed to Transloco, which would interpolate `{{ }}` in it. */
  private missing(key: string, text: string): string {
    const label = this.transloco.translate<string>(key);
    return text === '' ? label : `${text} (${label})`;
  }
}
