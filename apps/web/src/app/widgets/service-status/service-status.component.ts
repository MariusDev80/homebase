import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { focusByKey } from '../../core/focus';
import { ProbeIntervalSetting, ProbeService, probeErrorKey } from '../../core/probes';
import { CLOCK, TimeDisplay, createNowSignal, durationBetween } from '../../core/time';
import { injectWidgetContext } from '../../core/widgets';
import type { InstantIso } from '../../data';
import { unavailableTextKey } from '../../tauri-runtime';
import { NetAccessError } from '../../data/net-access';
import type { NetTarget } from '../../data/net-access';
import { NET_ACCESS_REPOSITORY } from '../../data/net.tokens';
import type { NetAccessRepository } from '../../data/repositories';
import { ServiceStatusPanelComponent } from './service-status-panel.component';
import type { ServiceStatusConfig } from './service-status.config';
import { classifyResult } from './status-classify';
import type { StatusLevel, StatusText } from './status-classify';
import { formatCount, isStale, latencyText, levelChanges } from './status-format';
import { StatusPoller } from './status-poller';
import type { TargetProbeState } from './status-poller';

type RowLevel = StatusLevel | 'checking' | 'missing';
type LoadState = 'loading' | 'ready' | 'error' | 'desktop-only';
type OpenerKey = 'settings' | 'choose';

/** Shape (never the color alone) and tone of each level (spec section 4, decision S7). */
const LEVEL_VIEW: Readonly<Record<RowLevel, { icon: string; tone: string }>> = {
  online: { icon: 'pi pi-check-circle', tone: 'text-success' },
  degraded: { icon: 'pi pi-exclamation-triangle', tone: 'text-attention' },
  offline: { icon: 'pi pi-times-circle', tone: 'text-danger' },
  unknown: { icon: 'pi pi-question-circle', tone: 'text-fg-muted' },
  checking: { icon: 'pi pi-spinner pi-spin', tone: 'text-fg-muted' },
  missing: { icon: 'pi pi-ban', tone: 'text-fg-muted' },
};

const MINUTE_MS = 60_000;
/** Same limit as `TimeDisplay.formatRelative` (30 days): beyond it, it returns a bare date. */
const RELATIVE_MAX_MS = 30 * 24 * 60 * MINUTE_MS;
const ANNOUNCE_DELAY_MS = 1000;
const ANNOUNCE_MAX_NAMED = 3;
const KNOWN_LEVELS: readonly RowLevel[] = ['online', 'degraded', 'offline'];

interface StatusRow {
  readonly id: string;
  readonly label: string;
  readonly level: RowLevel;
  readonly icon: string;
  readonly tone: string;
  readonly levelKey: string;
  readonly detail: string | null;
  readonly latency: string | null;
  readonly latencySr: string | null;
  readonly players: string | null;
  readonly version: string | null;
  /** "players · version" of a Minecraft server. */
  readonly summary: string | null;
  readonly motd: readonly string[];
  readonly age: string | null;
  readonly stale: boolean;
  readonly missingReason: 'not_found' | 'wrong_kind' | null;
  /** Full text of the second line, for the tooltip of its truncated rendering. */
  readonly title: string;
}

@Component({
  selector: 'app-service-status-widget',
  imports: [TranslocoPipe, ServiceStatusPanelComponent],
  templateUrl: './service-status.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'flex h-full min-h-0 flex-col gap-2 focus:outline-none',
    tabindex: '-1',
    '(document:visibilitychange)': 'onVisibility()',
    '(window:offline)': 'onPause()',
    '(window:online)': 'onResume()',
    '(window:focus)': 'onResume()',
  },
})
export class ServiceStatusComponent {
  protected readonly ctx = injectWidgetContext<ServiceStatusConfig>();
  private readonly probes = inject(ProbeService);
  private readonly interval = inject(ProbeIntervalSetting);
  /** The widget only reads the list: any other call is a compile error. */
  private readonly netTargets: Pick<NetAccessRepository, 'list'> = inject(NET_ACCESS_REPOSITORY);
  private readonly clock = inject(CLOCK);
  private readonly timeDisplay = inject(TimeDisplay);
  private readonly transloco = inject(TranslocoService);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly now = createNowSignal(60000, inject(DestroyRef));

  private readonly poller = new StatusPoller({
    run: (id) => this.probes.run(this.ctx, id),
    cached: (id) => this.probes.cached(this.ctx, id),
    nowIso: () => this.clock.nowIso(),
    intervalMs: () => this.interval.minutes() * MINUTE_MS,
  });

  protected readonly targets = signal<readonly NetTarget[] | null>(null);
  protected readonly loadState = signal<LoadState>('loading');
  protected readonly unavailableKey = unavailableTextKey;
  protected readonly refreshing = signal(false);
  protected readonly panelOpen = signal(false);
  protected readonly actionError = signal(false);
  protected readonly announcement = signal('');

  protected readonly compact = computed(() => this.ctx.size().w <= 2 || this.ctx.size().h <= 2);
  protected readonly large = computed(() => this.ctx.size().w >= 4 && this.ctx.size().h >= 4);
  protected readonly hasTargetIds = computed(() => this.ctx.config().targetIds.length > 0);

  /** Ids worth probing: known targets that are not feeds, in the order of the config. */
  private readonly probeIds = computed<readonly string[] | null>(() => {
    const targets = this.targets();
    if (targets === null) return null;
    const probeable = new Set(targets.filter((t) => t.kind !== 'feed').map((t) => t.id));
    return this.ctx.config().targetIds.filter((id) => probeable.has(id));
  });

  protected readonly rows = computed<readonly StatusRow[]>(() => {
    const targets = this.targets();
    const states = this.poller.states();
    // The minute tick only triggers the recomputation; the age is measured against the clock, so
    // a result received since the last tick is not seen as coming from the future.
    this.now();
    const now = this.clock.nowIso();
    const intervalMs = this.interval.minutes() * MINUTE_MS;
    const byId = new Map((targets ?? []).map((target) => [target.id, target]));
    return this.ctx.config().targetIds.map((id) => {
      const target = byId.get(id);
      let state: TargetProbeState = states.get(id) ?? { kind: 'checking' };
      if (targets !== null && (target === undefined || target.kind === 'feed')) {
        state = { kind: 'missing', reason: target === undefined ? 'not_found' : 'wrong_kind' };
      }
      return this.buildRow(id, target?.label ?? null, state, now, intervalMs);
    });
  });

  private readonly levels = computed(() => {
    const map = new Map<string, StatusLevel>();
    for (const row of this.rows()) {
      if (KNOWN_LEVELS.includes(row.level)) map.set(row.id, row.level as StatusLevel);
    }
    return map;
  });

  private opener: OpenerKey = 'settings';
  private lastListAt: InstantIso | null = null;
  private lastMissing = 0;
  private previousLevels: ReadonlyMap<string, StatusLevel> = new Map();
  private pendingChanges: string[] = [];
  private announceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    if (!this.canRun()) this.poller.pause();
    inject(DestroyRef).onDestroy(() => {
      this.poller.destroy();
      clearTimeout(this.announceTimer);
    });
    effect(() => {
      const ids = this.probeIds();
      if (ids !== null) untracked(() => this.poller.setTargets(ids));
    });
    effect(() => {
      this.interval.minutes();
      untracked(() => this.poller.reschedule());
    });
    effect(() => {
      const missing = [...this.poller.states().values()].filter((s) => s.kind === 'missing').length;
      untracked(() => {
        if (missing > this.lastMissing) void this.loadTargets(false);
        this.lastMissing = missing;
      });
    });
    effect(() => {
      const next = this.levels();
      untracked(() => this.onLevels(next));
    });
    void this.init();
  }

  protected openPanel(opener: OpenerKey): void {
    this.opener = opener;
    this.panelOpen.set(true);
  }

  protected closePanel(): void {
    if (!this.panelOpen()) return;
    this.panelOpen.set(false);
    focusByKey(this.host.nativeElement, this.injector, this.opener, 'settings');
  }

  protected async onRefresh(): Promise<void> {
    if (this.refreshing()) return;
    this.refreshing.set(true);
    try {
      await this.poller.refresh();
    } finally {
      this.refreshing.set(false);
    }
  }

  protected retry(): void {
    void this.loadTargets(true);
  }

  protected async removeFromWidget(id: string): Promise<void> {
    this.actionError.set(false);
    try {
      await this.ctx.updateConfig({
        ...this.ctx.config(),
        targetIds: this.ctx.config().targetIds.filter((other) => other !== id),
      });
    } catch {
      this.actionError.set(true);
    }
  }

  protected onVisibility(): void {
    if (this.document.visibilityState === 'hidden') this.onPause();
    else this.onResume();
  }

  protected onPause(): void {
    this.poller.pause();
  }

  protected onResume(): void {
    if (!this.canRun()) return;
    this.poller.resume();
    if (this.listIsOld()) void this.loadTargets(false);
  }

  private async init(): Promise<void> {
    await this.interval.load();
    await this.loadTargets(true);
  }

  private async loadTargets(showLoading: boolean): Promise<void> {
    if (showLoading && this.targets() === null) this.loadState.set('loading');
    this.lastListAt = this.clock.nowIso();
    try {
      this.targets.set(await this.netTargets.list());
      this.loadState.set('ready');
    } catch (cause) {
      // A failed background re-read keeps what is displayed.
      if (this.targets() !== null) return;
      this.loadState.set(
        cause instanceof NetAccessError && cause.kind === 'unavailable' ? 'desktop-only' : 'error',
      );
    }
  }

  private listIsOld(): boolean {
    if (this.lastListAt === null) return false;
    const elapsed = durationBetween(this.lastListAt, this.clock.nowIso());
    return elapsed < 0 || elapsed >= MINUTE_MS;
  }

  private canRun(): boolean {
    const online = this.document.defaultView?.navigator.onLine;
    return this.document.visibilityState !== 'hidden' && online !== false;
  }

  private onLevels(next: ReadonlyMap<string, StatusLevel>): void {
    const changed = levelChanges(this.previousLevels, next);
    this.previousLevels = next;
    if (changed.length === 0) return;
    for (const id of changed) {
      if (!this.pendingChanges.includes(id)) this.pendingChanges.push(id);
    }
    // Emptied now, filled after one quiet second: the live region reads the new text.
    this.announcement.set('');
    clearTimeout(this.announceTimer);
    this.announceTimer = setTimeout(() => this.flushAnnouncement(), ANNOUNCE_DELAY_MS);
  }

  private flushAnnouncement(): void {
    this.announceTimer = undefined;
    const ids = this.pendingChanges.splice(0);
    if (this.document.visibilityState === 'hidden') return;
    const byId = new Map(this.rows().map((row) => [row.id, row]));
    const parts = ids.slice(0, ANNOUNCE_MAX_NAMED).flatMap((id) => {
      const row = byId.get(id);
      return row === undefined
        ? []
        : [
            this.t('widgets.serviceStatus.announce.change', {
              label: row.label,
              level: this.t(row.levelKey),
            }),
          ];
    });
    if (ids.length > ANNOUNCE_MAX_NAMED) {
      parts.push(
        this.t('widgets.serviceStatus.announce.more', { count: ids.length - ANNOUNCE_MAX_NAMED }),
      );
    }
    this.announcement.set(parts.join(' '));
  }

  private buildRow(
    id: string,
    label: string | null,
    state: TargetProbeState,
    now: InstantIso,
    intervalMs: number,
  ): StatusRow {
    const base = {
      id,
      label: label ?? this.t('widgets.serviceStatus.missing.label'),
      detail: null,
      latency: null,
      latencySr: null,
      players: null,
      version: null,
      summary: null,
      motd: [] as readonly string[],
      age: null,
      stale: false,
      missingReason: null,
    };
    const finish = (level: RowLevel, extra: Partial<StatusRow> = {}): StatusRow => {
      const row = {
        ...base,
        level,
        ...LEVEL_VIEW[level],
        levelKey: `widgets.serviceStatus.level.${level}`,
        title: '',
        ...extra,
      };
      const parts = (items: readonly (string | null | undefined)[]): string | null => {
        const kept = items.filter((part): part is string => part !== null && part !== undefined);
        return kept.length === 0 ? null : kept.join(' · ');
      };
      return {
        ...row,
        summary: parts([row.players, row.version]),
        title: parts([row.detail, row.players, row.version, row.motd[0]]) ?? '',
      };
    };
    switch (state.kind) {
      case 'checking':
        return finish('checking');
      case 'missing':
        return finish('missing', {
          missingReason: state.reason,
          detail: this.t(
            state.reason === 'not_found'
              ? 'widgets.serviceStatus.missing.notFound'
              : 'widgets.serviceStatus.missing.wrongKind',
          ),
        });
      case 'error':
        return finish('unknown', { detail: this.t(probeErrorKey(state.error)) });
      case 'result': {
        const { result } = state;
        const view = classifyResult(result);
        const mc = result.minecraft;
        const latency =
          result.latencyMs !== null && (view.level === 'online' || view.level === 'degraded')
            ? this.statusText(latencyText(result.latencyMs, this.locale()))
            : null;
        return finish(view.level, {
          detail: view.detail === null ? null : this.statusText(view.detail),
          latency,
          latencySr:
            latency === null ? null : this.t('widgets.serviceStatus.latencySr', { value: latency }),
          players: mc === null ? null : this.players(mc.playersOnline, mc.playersMax),
          version:
            mc?.versionName == null
              ? null
              : this.t('widgets.serviceStatus.detail.mcVersion', { version: mc.versionName }),
          motd: mc?.motdLines ?? [],
          age: this.ageText(result.checkedAt, now),
          stale: isStale(result.checkedAt, now, intervalMs),
        });
      }
    }
  }

  /** « Vérifié il y a … », or « Vérifié le … » once the relative form gives way to a bare date. */
  private ageText(checkedAt: InstantIso, now: InstantIso): string {
    const elapsed = durationBetween(checkedAt, now);
    if (elapsed < -MINUTE_MS || elapsed >= RELATIVE_MAX_MS) {
      return this.t('widgets.serviceStatus.ageDate', {
        date: this.timeDisplay.formatInstant(checkedAt, 'date'),
      });
    }
    return this.t('widgets.serviceStatus.age', {
      when: this.timeDisplay.formatRelative(checkedAt, now),
    });
  }

  private players(online: number | null, max: number | null): string | null {
    if (online === null) return null;
    return max === null
      ? this.t('widgets.serviceStatus.detail.mcPlayersOnline', {
          online: formatCount(online, this.locale()),
        })
      : this.t('widgets.serviceStatus.detail.mcPlayers', {
          online: formatCount(online, this.locale()),
          max: formatCount(max, this.locale()),
        });
  }

  /** Number formats follow the active language. */
  private locale(): string {
    return this.transloco.getActiveLang();
  }

  private statusText(text: StatusText): string {
    return this.t(text.key, text.params);
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }
}
