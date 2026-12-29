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
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { FeedService, feedErrorKey, toFeedError } from '../../core/feeds';
import type { FeedFilter, FeedSnapshot } from '../../core/feeds';
import { injectWidgetContext } from '../../core/widgets';
import type { NetTarget } from '../../data/net-access';
import { buildFilter, filterToLines, parseFilterLines } from './rss-filter-form';
import type { FilterLinesError } from './rss-filter-form';
import { RSS_MAX_SOURCES } from './rss.config';
import type { RssConfig } from './rss.config';

interface SourceRow {
  readonly id: string;
  readonly label: string;
  readonly host: string | null;
  readonly checked: boolean;
  readonly disabled: boolean;
}

type SaveStatus = 'idle' | 'saving' | 'saved';

/** State of the list of authorized feeds: unknown (`loading`, `error`) or read (`ok`). */
export type TargetsState = 'loading' | 'ok' | 'error';

const ERROR_KEYS: Readonly<Record<FilterLinesError, string>> = {
  too_many: 'widgets.rss.filter.errors.tooMany',
  too_long: 'widgets.rss.filter.errors.tooLong',
  invalid_char: 'widgets.rss.filter.errors.invalidChar',
};

/** Panel of the RSS widget (spec rss-widget §7): sources to show and per-source filter. */
@Component({
  selector: 'app-rss-panel',
  imports: [TranslocoPipe, RouterLink],
  templateUrl: './rss-panel.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex min-h-0 flex-1 flex-col' },
})
export class RssPanelComponent {
  /** `feed` targets of `list()`, in order. */
  readonly targets = input.required<readonly NetTarget[]>();
  /** While the list is unknown, nothing is labelled "removed" and "no feed" is not claimed. */
  readonly targetsState = input<TargetsState>('ok');
  readonly retryTargets = output<void>();
  /** Last snapshot known per source (current filter). */
  readonly snapshots = input.required<ReadonlyMap<string, FeedSnapshot>>();
  readonly closed = output<void>();
  readonly filterSaved = output<string>();

  protected readonly ctx = injectWidgetContext<RssConfig>();
  private readonly feeds = inject(FeedService);
  private readonly transloco = inject(TranslocoService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected readonly authorsId = `rss-filter-authors-${this.ctx.instanceId}`;
  protected readonly titleId = `rss-filter-title-${this.ctx.instanceId}`;
  protected readonly hintId = `rss-filter-hint-${this.ctx.instanceId}`;
  protected readonly authorsErrorId = `rss-filter-authors-error-${this.ctx.instanceId}`;
  protected readonly titleErrorId = `rss-filter-title-error-${this.ctx.instanceId}`;

  protected readonly saveStatus = signal<SaveStatus>('idle');
  protected readonly saveError = signal(false);

  protected readonly editorId = signal<string | null>(null);
  protected readonly authorsText = signal('');
  protected readonly titleText = signal('');
  protected readonly authorsError = signal<FilterLinesError | null>(null);
  protected readonly titleError = signal<FilterLinesError | null>(null);
  protected readonly filterFailure = signal<string | null>(null);
  protected readonly loadErrorId = signal<string | null>(null);
  protected readonly filterSaving = signal(false);
  /** Filters returned by Rust after a save (newer than the snapshot input). */
  private readonly storedFilters = signal<ReadonlyMap<string, FeedFilter | null>>(new Map());

  private readonly selected = computed(() => this.ctx.config().targetIds);

  protected readonly maxReached = computed(() => this.selected().length >= RSS_MAX_SOURCES);

  protected readonly rows = computed<readonly SourceRow[]>(() => {
    if (this.targetsState() !== 'ok') {
      return [];
    }
    const selected = new Set(this.selected());
    const full = this.maxReached();
    const known = new Set(this.targets().map((target) => target.id));
    const rows: SourceRow[] = this.targets().map((target) => ({
      id: target.id,
      label: target.label,
      host: target.host,
      checked: selected.has(target.id),
      disabled: !selected.has(target.id) && full,
    }));
    const removed = this.transloco.translate('widgets.rss.removedSource');
    for (const id of this.selected()) {
      if (!known.has(id)) {
        rows.push({ id, label: removed, host: null, checked: true, disabled: false });
      }
    }
    return rows;
  });

  /** Sources that can have a filter: selected and still authorized. */
  protected readonly filterTargets = computed(() => {
    if (this.targetsState() !== 'ok') {
      return [];
    }
    const selected = new Set(this.selected());
    return this.targets().filter((target) => selected.has(target.id));
  });

  protected editorLabel(): string {
    const id = this.editorId();
    return this.targets().find((target) => target.id === id)?.label ?? '';
  }

  protected summary(id: string): readonly string[] {
    const filter = this.currentFilter(id);
    if (filter === null || (filter.authors.length === 0 && filter.titleContains.length === 0)) {
      return [this.transloco.translate('widgets.rss.filter.none')];
    }
    const lines: string[] = [];
    if (filter.authors.length > 0) {
      lines.push(
        this.transloco.translate('widgets.rss.filter.summaryAuthors', {
          list: filter.authors.join(', '),
        }),
      );
    }
    if (filter.titleContains.length > 0) {
      lines.push(
        this.transloco.translate('widgets.rss.filter.summaryTitle', {
          list: filter.titleContains.join(', '),
        }),
      );
    }
    return lines;
  }

  protected errorKey(error: FilterLinesError): string {
    return ERROR_KEYS[error];
  }

  constructor() {
    afterNextRender(
      () =>
        this.host.nativeElement.querySelector<HTMLElement>('[data-focus-key="rss-back"]')?.focus(),
      { injector: this.injector },
    );
  }

  protected onEscape(): void {
    if (this.editorId() === null) {
      this.closed.emit();
    }
  }

  protected onEditorEscape(event: Event): void {
    event.stopPropagation();
    this.closeEditor();
  }

  protected async onToggle(id: string, event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const wanted = new Set(this.selected());
    if (input.checked) {
      wanted.add(id);
    } else {
      wanted.delete(id);
    }
    const known = this.targets().map((target) => target.id);
    const knownSet = new Set(known);
    const targetIds = [
      ...known.filter((knownId) => wanted.has(knownId)),
      ...this.selected().filter(
        (selectedId) => !knownSet.has(selectedId) && wanted.has(selectedId),
      ),
    ];
    this.saveError.set(false);
    this.saveStatus.set('saving');
    try {
      await this.ctx.updateConfig({ ...this.ctx.config(), targetIds });
      this.saveStatus.set('saved');
    } catch {
      // Back to what the configuration says, not to a guess about the previous click.
      input.checked = this.ctx.config().targetIds.includes(id);
      this.saveStatus.set('idle');
      this.saveError.set(true);
    }
  }

  protected async openEditor(id: string): Promise<void> {
    this.loadErrorId.set(null);
    let filter = this.currentFilter(id);
    if (!this.snapshots().has(id) && !this.storedFilters().has(id)) {
      try {
        filter = (await this.feeds.items(this.ctx, id)).filter;
      } catch {
        this.loadErrorId.set(id);
        return;
      }
    }
    this.authorsText.set(filterToLines(filter?.authors ?? []));
    this.titleText.set(filterToLines(filter?.titleContains ?? []));
    this.authorsError.set(null);
    this.titleError.set(null);
    this.filterFailure.set(null);
    this.editorId.set(id);
    afterNextRender(
      () => this.host.nativeElement.querySelector<HTMLElement>(`#${this.authorsId}`)?.focus(),
      { injector: this.injector },
    );
  }

  protected closeEditor(): void {
    const id = this.editorId();
    this.editorId.set(null);
    if (id === null) {
      return;
    }
    afterNextRender(
      () => this.host.nativeElement.querySelector<HTMLElement>(`[data-edit-for="${id}"]`)?.focus(),
      { injector: this.injector },
    );
  }

  protected onAuthors(event: Event): void {
    this.authorsText.set((event.target as HTMLTextAreaElement).value);
  }

  protected onTitle(event: Event): void {
    this.titleText.set((event.target as HTMLTextAreaElement).value);
  }

  protected async saveFilter(): Promise<void> {
    const id = this.editorId();
    if (id === null || this.filterSaving()) {
      return;
    }
    const authors = parseFilterLines(this.authorsText());
    const titles = parseFilterLines(this.titleText());
    this.authorsError.set(authors.ok ? null : authors.error);
    this.titleError.set(titles.ok ? null : titles.error);
    if (!authors.ok || !titles.ok) {
      return;
    }
    this.filterSaving.set(true);
    this.filterFailure.set(null);
    try {
      const stored = await this.feeds.setFilter(
        this.ctx,
        id,
        buildFilter(authors.entries, titles.entries),
      );
      this.storedFilters.update((current) => new Map(current).set(id, stored));
      this.closeEditor();
      this.filterSaved.emit(id);
    } catch (error) {
      this.filterFailure.set(feedErrorKey(toFeedError(error)));
    } finally {
      this.filterSaving.set(false);
    }
  }

  private currentFilter(id: string): FeedFilter | null {
    const stored = this.storedFilters();
    return stored.has(id) ? (stored.get(id) ?? null) : (this.snapshots().get(id)?.filter ?? null);
  }
}
