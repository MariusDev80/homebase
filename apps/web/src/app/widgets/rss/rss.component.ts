import { DOCUMENT } from '@angular/common';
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
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { FeedService, toFeedError } from '../../core/feeds';
import type { FeedError, FeedSnapshot } from '../../core/feeds';
import { UrlOpener } from '../../core/system';
import { CLOCK, TimeDisplay, addDuration, createNowSignal, durationBetween } from '../../core/time';
import { injectWidgetContext } from '../../core/widgets';
import type { InstantIso } from '../../data';
import type { NetTarget } from '../../data/net-access';
import { NET_ACCESS_REPOSITORY } from '../../data/net.tokens';
import { mergeItems, linkHost } from './rss-merge';
import type { RssRow, RssSourceItems } from './rss-merge';
import { sourceIssue } from './rss-messages';
import type { SourceIssue } from './rss-messages';
import { nextDelayMs } from './rss-schedule';
import type { FetchOutcome } from './rss-schedule';
import { RssPanelComponent } from './rss-panel.component';
import type { TargetsState } from './rss-panel.component';
import type { RssConfig } from './rss.config';

const DEFAULT_INTERVAL_MINUTES = 30;
const BLOCKED_KEY = 'feeds.errors.blocked';

type ErrorIssue = Extract<SourceIssue, { kind: 'error' }>;

type SourceState =
  | { readonly kind: 'loading'; readonly snapshot: FeedSnapshot | null }
  | { readonly kind: 'ok'; readonly snapshot: FeedSnapshot; readonly issue: SourceIssue | null }
  | { readonly kind: 'error'; readonly issue: SourceIssue }
  | { readonly kind: 'missing' };

type RssView = 'no-source' | 'all-missing' | 'loading' | 'error' | 'data';

type FetchResult = 'fresh' | 'cached' | 'failed' | 'skipped';

interface IssueLine {
  readonly id: string;
  readonly source: string;
  readonly message: string;
  readonly retryTime: string | null;
  readonly blocked: boolean;
  readonly checkSource: boolean;
}

/** `data-focus-key` of the button that opened the panel (focus returns to it, else to settings). */
type OpenerKey = 'settings' | 'choose' | 'choose-missing' | 'choose-banner' | 'edit-filter';

const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id, index) => id === b[index]);

@Component({
  selector: 'app-rss-widget',
  imports: [TranslocoPipe, RouterLink, RssPanelComponent],
  templateUrl: './rss.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'flex h-full min-h-0 flex-col gap-2 focus:outline-none',
    tabindex: '-1',
    '(window:online)': 'onOnline()',
    '(window:focus)': 'onResume()',
    '(document:visibilitychange)': 'onVisibility()',
  },
})
export class RssComponent {
  protected readonly ctx = injectWidgetContext<RssConfig>();
  private readonly feeds = inject(FeedService);
  /** Read-only use (spec W11): `list` and `getSettings` only. */
  private readonly netAccess = inject(NET_ACCESS_REPOSITORY);
  private readonly urlOpener = inject(UrlOpener);
  private readonly clock = inject(CLOCK);
  private readonly timeDisplay = inject(TimeDisplay);
  private readonly transloco = inject(TranslocoService);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly sources = signal<ReadonlyMap<string, SourceState>>(new Map());
  protected readonly targets = signal<readonly NetTarget[]>([]);
  /** State of the last `list()`: while it is not `ok`, no source is deduced `missing`. */
  protected readonly targetsState = signal<TargetsState>('loading');
  protected readonly intervalMinutes = signal(DEFAULT_INTERVAL_MINUTES);
  protected readonly refreshing = signal(false);
  protected readonly upToDate = signal(false);
  protected readonly panelOpen = signal(false);
  protected readonly linkError = signal(false);
  protected readonly now = createNowSignal(60000, this.destroyRef);

  private readonly targetIds = computed(() => this.ctx.config().targetIds, { equal: sameIds });

  protected readonly compact = computed(() => this.ctx.size().w <= 2 || this.ctx.size().h <= 2);
  protected readonly wide = computed(() => this.ctx.size().w >= 5 && this.ctx.size().h >= 4);

  /** Ids of the configured sources that are not `missing` (empty until the list is read). */
  protected readonly presentIds = computed(() => {
    const states = this.sources();
    return this.targetIds().filter((id) => {
      const state = states.get(id);
      return state !== undefined && state.kind !== 'missing';
    });
  });

  protected readonly showSource = computed(() => this.presentIds().length > 1);

  // Note: texts translated inside `computed` do not follow a language change (French only for now).
  protected readonly rows = computed<readonly RssRow[]>(() => {
    const states = this.sources();
    const targets = this.targets();
    const unnamed = this.t('widgets.rss.unnamedSource');
    const merged: RssSourceItems[] = [];
    this.targetIds().forEach((id, order) => {
      const state = states.get(id);
      const snapshot =
        state?.kind === 'ok' ? state.snapshot : state?.kind === 'loading' ? state.snapshot : null;
      if (snapshot === null || snapshot.items.length === 0) {
        return;
      }
      const label = targets.find((target) => target.id === id)?.label ?? snapshot.title ?? unnamed;
      merged.push({ targetId: id, label, order, items: snapshot.items });
    });
    return mergeItems(merged);
  });

  protected readonly view = computed<RssView>(() => {
    const ids = this.targetIds();
    if (ids.length === 0) {
      return 'no-source';
    }
    const states = this.sources();
    const known = ids.flatMap((id) => {
      const state = states.get(id);
      return state === undefined ? [] : [state];
    });
    if (known.length === 0) {
      return 'loading';
    }
    const present = known.filter((state) => state.kind !== 'missing');
    if (present.length === 0) {
      return 'all-missing';
    }
    if (this.rows().length === 0) {
      if (present.some((state) => state.kind === 'loading')) {
        return 'loading';
      }
      if (present.every((state) => state.kind === 'error')) {
        return 'error';
      }
    }
    return 'data';
  });

  protected readonly missingCount = computed(
    () => this.targetIds().filter((id) => this.sources().get(id)?.kind === 'missing').length,
  );

  private readonly okSnapshots = computed(() => {
    const snapshots: FeedSnapshot[] = [];
    for (const id of this.targetIds()) {
      const state = this.sources().get(id);
      if (state?.kind === 'ok') {
        snapshots.push(state.snapshot);
      }
    }
    return snapshots;
  });

  /** Last known snapshot per source (current filter), for the panel. */
  protected readonly snapshotMap = computed<ReadonlyMap<string, FeedSnapshot>>(() => {
    const map = new Map<string, FeedSnapshot>();
    for (const [id, state] of this.sources()) {
      const snapshot = state.kind === 'ok' || state.kind === 'loading' ? state.snapshot : null;
      if (snapshot !== null) {
        map.set(id, snapshot);
      }
    }
    return map;
  });

  protected readonly oldestFetchedAt = computed<InstantIso | null>(() => {
    let oldest: InstantIso | null = null;
    for (const snapshot of this.okSnapshots()) {
      const at = snapshot.fetchedAt;
      if (at !== null && (oldest === null || durationBetween(at, oldest) > 0)) {
        oldest = at;
      }
    }
    return oldest;
  });

  protected readonly age = computed(() => {
    const oldest = this.oldestFetchedAt();
    return oldest === null ? null : this.timeDisplay.formatRelative(oldest, this.now());
  });

  /** One line per filtered, loaded source (tooltip of the filter icon). */
  protected readonly filterSummary = computed(() => {
    const lines: string[] = [];
    for (const snapshot of this.okSnapshots()) {
      const filter = snapshot.filter;
      if (filter === null) {
        continue;
      }
      if (filter.authors.length > 0) {
        lines.push(
          this.t('widgets.rss.filter.summaryAuthors', { list: filter.authors.join(', ') }),
        );
      }
      if (filter.titleContains.length > 0) {
        lines.push(
          this.t('widgets.rss.filter.summaryTitle', { list: filter.titleContains.join(', ') }),
        );
      }
    }
    return lines.length > 0 ? lines.join(' · ') : null;
  });

  protected readonly hasFilter = computed(() => this.okSnapshots().some((s) => s.filter !== null));

  protected readonly issueLines = computed<readonly IssueLine[]>(() => {
    const states = this.sources();
    const targets = this.targets();
    const unnamed = this.t('widgets.rss.unnamedSource');
    const lines: IssueLine[] = [];
    for (const id of this.targetIds()) {
      const state = states.get(id);
      const issue = state?.kind === 'ok' || state?.kind === 'error' ? state.issue : null;
      if (issue === null || issue.kind !== 'error') {
        continue;
      }
      const snapshotTitle = state?.kind === 'ok' ? state.snapshot.title : null;
      lines.push(this.issueLine(id, issue, targets, snapshotTitle ?? unnamed));
    }
    return lines;
  });

  protected readonly errorLine = computed(() => {
    const lines = this.issueLines();
    return lines.length === 1 ? lines[0] : null;
  });

  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private dueAt = new Map<string, InstantIso>();
  private inflight = new Set<string>();
  private sequence = 0;
  /** Bumped when a filter is saved: a fetch started before it describes the previous filter. */
  private epochs = new Map<string, number>();
  private destroyed = false;
  private opener: OpenerKey = 'settings';

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.sequence++;
      this.stopAll();
    });
    effect(() => {
      this.targetIds();
      untracked(() => void this.load());
    });
  }

  protected openPanel(opener: OpenerKey): void {
    this.opener = opener;
    this.panelOpen.set(true);
    // A new widget has no source, so `load()` never read the list: the panel needs it (read only).
    void this.refreshTargets();
  }

  protected async retryTargets(): Promise<void> {
    this.targetsState.set('loading');
    await this.refreshTargets();
  }

  private async refreshTargets(): Promise<void> {
    try {
      const list = await this.netAccess.list();
      if (this.destroyed) {
        return;
      }
      this.targets.set(list.filter((target) => target.kind === 'feed'));
      this.targetsState.set('ok');
    } catch {
      if (!this.destroyed) {
        this.targetsState.set('error');
      }
    }
  }

  protected closePanel(): void {
    if (!this.panelOpen()) {
      return;
    }
    this.panelOpen.set(false);
    afterNextRender(
      () => {
        const host = this.host.nativeElement;
        const target =
          host.querySelector<HTMLElement>(`[data-focus-key="${this.opener}"]`) ??
          host.querySelector<HTMLElement>('[data-focus-key="settings"]') ??
          host;
        target.focus();
      },
      { injector: this.injector },
    );
  }

  protected async onRefresh(): Promise<void> {
    if (this.refreshing() || this.destroyed) {
      return;
    }
    const sequence = this.sequence;
    this.upToDate.set(false);
    const results = await Promise.all(
      this.presentIds().map((id) => this.fetchSource(id, sequence, true)),
    );
    if (this.isStale(sequence)) {
      return;
    }
    const answered = results.filter((result) => result !== 'skipped');
    if (answered.length > 0 && answered.every((result) => result === 'cached')) {
      this.upToDate.set(true);
    }
  }

  /** The service dropped its cache when the filter changed: read the filtered history again. */
  protected async onFilterSaved(id: string): Promise<void> {
    const sequence = this.sequence;
    this.epochs.set(id, this.epochOf(id) + 1);
    let history: FeedSnapshot;
    try {
      history = await this.feeds.items(this.ctx, id);
    } catch {
      return;
    }
    if (this.isStale(sequence)) {
      return;
    }
    const previous = this.sources().get(id);
    if (previous === undefined || previous.kind === 'missing') {
      return;
    }
    const known = previous.kind === 'error' ? null : previous.snapshot;
    // History carries no fetch instant when nothing was fetched since the start: keep the known one.
    const snapshot: FeedSnapshot = {
      ...history,
      fetchedAt: history.fetchedAt ?? known?.fetchedAt ?? null,
    };
    if (previous.kind === 'ok') {
      this.setState(id, { kind: 'ok', snapshot, issue: previous.issue });
    } else if (previous.kind === 'loading') {
      this.setState(id, loadingState(snapshot));
    } else if (snapshot.items.length > 0) {
      this.setState(id, { kind: 'ok', snapshot, issue: previous.issue });
    }
  }

  protected async openItem(url: string): Promise<void> {
    this.linkError.set(false);
    try {
      await this.urlOpener.open(this.ctx, url);
    } catch {
      this.linkError.set(true);
    }
  }

  protected onOnline(): void {
    if (this.destroyed) {
      return;
    }
    const sequence = this.sequence;
    for (const id of this.presentIds()) {
      void this.fetchSource(id, sequence, true);
    }
  }

  protected onVisibility(): void {
    if (this.document.visibilityState === 'hidden') {
      return;
    }
    void this.onResume();
  }

  protected async onResume(): Promise<void> {
    if (this.destroyed) {
      return;
    }
    const sequence = this.sequence;
    try {
      const settings = await this.netAccess.getSettings();
      if (this.isStale(sequence)) {
        return;
      }
      this.intervalMinutes.set(settings.feedIntervalMinutes);
    } catch {
      if (this.isStale(sequence)) {
        return;
      }
    }
    const now = this.clock.nowIso();
    for (const id of this.presentIds()) {
      const due = this.dueAt.get(id);
      if (due !== undefined && durationBetween(due, now) >= 0) {
        void this.fetchSource(id, sequence, false);
      }
    }
  }

  protected relativeDate(row: RssRow): string {
    const age = this.timeDisplay.formatRelative(row.dateIso, this.now());
    return row.dateIsPublished ? age : this.t('widgets.rss.seenAgo', { age });
  }

  protected fullDate(row: RssRow): string {
    return this.timeDisplay.formatInstant(row.dateIso, 'date-time');
  }

  protected hostOf(url: string): string | null {
    return linkHost(url);
  }

  // Loading ---------------------------------------------------------------------------------

  private epochOf(id: string): number {
    return this.epochs.get(id) ?? 0;
  }

  private isStale(sequence: number): boolean {
    return this.destroyed || sequence !== this.sequence;
  }

  private stopAll(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers = new Map();
    this.dueAt = new Map();
    this.inflight = new Set();
  }

  private async load(): Promise<void> {
    const sequence = ++this.sequence;
    this.stopAll();
    const ids = this.targetIds();
    // Sources that stay configured keep their articles while the new configuration loads.
    const kept = new Map<string, SourceState>();
    for (const [id, state] of this.sources()) {
      if (ids.includes(id)) {
        kept.set(id, state);
      }
    }
    this.sources.set(kept);
    this.upToDate.set(false);
    this.refreshing.set(false);
    this.linkError.set(false);
    if (ids.length === 0) {
      return;
    }
    const [list, settings] = await Promise.allSettled([
      this.netAccess.list(),
      this.netAccess.getSettings(),
    ]);
    if (this.isStale(sequence)) {
      return;
    }
    this.intervalMinutes.set(
      settings.status === 'fulfilled'
        ? settings.value.feedIntervalMinutes
        : DEFAULT_INTERVAL_MINUTES,
    );
    let known: ReadonlySet<string> | null = null;
    if (list.status === 'fulfilled') {
      const feedTargets = list.value.filter((target) => target.kind === 'feed');
      this.targets.set(feedTargets);
      this.targetsState.set('ok');
      known = new Set(feedTargets.map((target) => target.id));
    } else {
      // The list is unknown: no source is deduced missing (spec §6.2).
      this.targetsState.set('error');
    }
    const initial = new Map<string, SourceState>();
    for (const id of ids) {
      const previous = kept.get(id);
      initial.set(
        id,
        known !== null && !known.has(id)
          ? { kind: 'missing' }
          : previous !== undefined && previous.kind !== 'missing'
            ? previous
            : loadingState(null),
      );
    }
    this.sources.set(initial);
    for (const id of ids) {
      if (initial.get(id)?.kind !== 'missing') {
        void this.start(id, sequence);
      }
    }
  }

  private async start(id: string, sequence: number): Promise<void> {
    const cached = this.feeds.cached(this.ctx, id);
    if (cached !== null) {
      this.setState(id, { kind: 'ok', snapshot: cached, issue: null });
    } else if (this.hasSnapshot(this.sources().get(id))) {
      // Kept from the previous configuration: no history read needed.
    } else {
      try {
        const history = await this.feeds.items(this.ctx, id);
        if (this.isStale(sequence)) {
          return;
        }
        this.setState(id, loadingState(history));
      } catch {
        if (this.isStale(sequence)) {
          return;
        }
      }
    }
    await this.fetchSource(id, sequence, false);
  }

  private hasSnapshot(state: SourceState | undefined): boolean {
    return (state?.kind === 'ok' || state?.kind === 'loading') && state.snapshot !== null;
  }

  private setState(id: string, state: SourceState): void {
    this.sources.update((current) => new Map(current).set(id, state));
  }

  private async fetchSource(id: string, sequence: number, force: boolean): Promise<FetchResult> {
    if (this.isStale(sequence) || this.inflight.has(id)) {
      return 'skipped';
    }
    if (this.sources().get(id)?.kind === 'missing') {
      return 'skipped';
    }
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.dueAt.delete(id);
    this.inflight.add(id);
    this.refreshing.set(true);
    const epoch = this.epochOf(id);
    try {
      const snapshot = await this.feeds.fetch(this.ctx, id, { force });
      if (this.isStale(sequence)) {
        return 'skipped';
      }
      // A filter saved meanwhile: this answer carries the previous filter, so it is not displayed
      // (the history was read again), but the source is still rescheduled.
      if (epoch === this.epochOf(id)) {
        this.setState(id, { kind: 'ok', snapshot, issue: null });
      }
      if (snapshot.fromCache) {
        this.schedule(id, sequence, { kind: 'cached', fetchedAt: snapshot.fetchedAt });
        return 'cached';
      }
      this.upToDate.set(false);
      this.schedule(id, sequence, { kind: 'fresh' });
      return 'fresh';
    } catch (error) {
      if (this.isStale(sequence)) {
        return 'skipped';
      }
      await this.onFailure(id, sequence, toFeedError(error), epoch === this.epochOf(id));
      return 'failed';
    } finally {
      if (!this.isStale(sequence)) {
        this.inflight.delete(id);
        this.refreshing.set(this.inflight.size > 0);
      }
    }
  }

  private async onFailure(
    id: string,
    sequence: number,
    error: FeedError,
    display: boolean,
  ): Promise<void> {
    if (!display) {
      if (error.kind === 'not_found' || error.kind === 'wrong_kind') {
        this.setState(id, { kind: 'missing' });
      } else if (error.kind !== 'unavailable') {
        this.schedule(id, sequence, { kind: 'failed', retryAfterMs: error.retryAfterMs });
      }
      return;
    }
    const previous = this.sources().get(id);
    const known =
      previous?.kind === 'ok' || previous?.kind === 'loading' ? previous.snapshot : null;
    let snapshot = this.feeds.cached(this.ctx, id) ?? known;
    const issue = sourceIssue(error, (snapshot?.items.length ?? 0) > 0, this.clock.nowIso());
    if (issue.kind === 'missing') {
      this.setState(id, { kind: 'missing' });
      return;
    }
    if (issue.stopRetrying && (snapshot === null || snapshot.items.length === 0)) {
      try {
        snapshot = await this.feeds.items(this.ctx, id);
      } catch {
        // History unavailable too: the error state below is the answer.
      }
      if (this.isStale(sequence)) {
        return;
      }
    }
    // A filtered-out source keeps its state (empty list + filter icon) when a refresh fails.
    if (snapshot !== null && (snapshot.items.length > 0 || snapshot.filter !== null)) {
      this.setState(id, { kind: 'ok', snapshot, issue });
    } else {
      this.setState(id, { kind: 'error', issue });
    }
    if (!issue.stopRetrying) {
      this.schedule(id, sequence, { kind: 'failed', retryAfterMs: error.retryAfterMs });
    }
  }

  private schedule(id: string, sequence: number, outcome: FetchOutcome): void {
    const now = this.clock.nowIso();
    const delay = nextDelayMs(outcome, now, this.intervalMinutes());
    this.dueAt.set(id, addDuration(now, delay));
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        void this.fetchSource(id, sequence, false);
      }, delay),
    );
  }

  // Messages --------------------------------------------------------------------------------

  private issueLine(
    id: string,
    issue: ErrorIssue,
    targets: readonly NetTarget[],
    fallbackLabel: string,
  ): IssueLine {
    return {
      id,
      source: targets.find((target) => target.id === id)?.label ?? fallbackLabel,
      message: this.t(issue.key, issue.params),
      retryTime:
        issue.retryAt === null ? null : this.timeDisplay.formatInstant(issue.retryAt, 'time'),
      blocked: issue.key === BLOCKED_KEY,
      checkSource: issue.checkSource,
    };
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}

function loadingState(snapshot: FeedSnapshot | null): SourceState {
  return { kind: 'loading', snapshot };
}
