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
import { RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { Dialog } from 'primeng/dialog';
import { DASHBOARD_REPOSITORY, DataError } from '../../data';
import type { TrashGroup, TrashRestoreResult, TrashWidget } from '../../data/trash';
import { TRASH_REPOSITORY } from '../../data/trash.tokens';
import { dashboardIconClass } from '../../core/dashboard/dashboard-icons';
import { AppLock } from '../../core/lock/app-lock';
import { CLOCK, TimeDisplay, UserTimeZone, daysBetween, toLocalDate } from '../../core/time';
import {
  DashboardAsker,
  TrashChooserDialogComponent,
  focusAfterDialog,
  focusWhenShown,
} from '../../core/trash/trash-chooser-dialog.component';
import {
  TooManyOfTypeError,
  tooManyText,
  TrashRestoreFlow,
  restoreFailure,
  type RestoreFailure,
} from '../../core/trash/trash-restore-flow';
import { UndoNotice } from '../../core/trash/undo-notice';
import { PendingWrites } from '../../core/widgets/pending-writes';
import { GRID_ROWS } from '../../core/widgets/grid';
import { WidgetRegistry } from '../../core/widgets/widget-registry';

interface TrashRow {
  readonly id: string;
  readonly icon: string;
  readonly name: string;
  readonly content: readonly string[];
  readonly home: string | null;
  readonly deleted: string;
  readonly expires: string;
}

interface PurgeRequest {
  /** Exactly the ids shown when the question was asked. */
  readonly ids: readonly string[];
  readonly message: string;
}

const RESTORE_ERRORS: Record<RestoreFailure, string> = {
  'no-dashboard': 'trash.page.noDashboard',
  'too-many': 'trash.undo.tooMany',
  limit: 'trash.page.limit',
  gone: 'trash.page.gone',
  failed: 'trash.page.failed',
};

/** Settings › Corbeille (spec trash 6.4). Every stored text is shown by interpolation only. */
@Component({
  selector: 'app-trash-settings',
  imports: [TranslocoPipe, Dialog, RouterLink, TrashChooserDialogComponent],
  host: { '(document:keydown.escape)': 'cancelPurge()' },
  template: `
    <section id="trash" class="box mt-4" aria-labelledby="trash-heading">
      <header class="box-header">
        <i class="pi pi-trash" aria-hidden="true"></i>
        <h2 #heading id="trash-heading" tabindex="-1">{{ 'trash.page.title' | transloco }}</h2>
      </header>
      <div
        class="box-body flex flex-col items-start gap-3"
        [attr.inert]="lock.isLocked() ? '' : null"
        [attr.aria-busy]="busy()"
      >
        <p class="text-fg-muted">{{ 'trash.page.help' | transloco }}</p>

        @if (error(); as e) {
          <p role="alert" class="flash flash-danger" data-testid="trash-error">
            <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
            {{ e.key | transloco: e.params }}
          </p>
        }
        <!-- Permanent live region: only its content changes, so that the change is announced. -->
        <div role="status" class="w-full empty:hidden">
          @if (restored(); as dashboardId) {
            <p class="flash" data-testid="trash-restored">
              <i class="pi pi-check" aria-hidden="true"></i>
              @if (moved(); as where) {
                {{ where.key | transloco: { name: where.name } }}
              } @else {
                {{ 'trash.page.restored' | transloco }}
              }
              <a
                [routerLink]="['/dashboards', dashboardId]"
                class="font-semibold underline"
                data-testid="trash-open"
                >{{ 'trash.page.open' | transloco }}</a
              >
            </p>
          }
        </div>

        @if (loadErrorKey(); as key) {
          <p role="alert" class="flash flash-danger" data-testid="trash-load-error">
            <i class="pi pi-exclamation-circle" aria-hidden="true"></i>
            {{ key | transloco }}
            <button type="button" class="btn btn-compact" (click)="load()">
              {{ 'trash.page.retry' | transloco }}
            </button>
          </p>
        } @else if (groups() === null) {
          <p class="text-fg-muted" data-testid="trash-loading">
            <i class="pi pi-spin pi-spinner" aria-hidden="true"></i>
            {{ 'trash.page.loading' | transloco }}
          </p>
        } @else if (rows().length === 0) {
          <div class="empty-state w-full" data-testid="trash-empty">
            <i class="pi pi-trash" aria-hidden="true"></i>
            <p>{{ 'trash.page.empty' | transloco }}</p>
          </div>
        } @else {
          <button
            type="button"
            class="btn btn-danger"
            data-testid="trash-purge-all"
            [disabled]="busy()"
            (click)="askPurgeAll($event)"
          >
            {{ 'trash.page.emptyTrash' | transloco }}
          </button>
          <ul class="w-full" [attr.aria-label]="'trash.page.listLabel' | transloco">
            @for (row of rows(); track row.id) {
              <li
                class="box-row flex flex-wrap items-center gap-x-3 gap-y-1"
                data-testid="trash-row"
                [attr.data-group-id]="row.id"
              >
                <i [class]="row.icon" aria-hidden="true"></i>
                <span class="min-w-0 flex-1 break-words">
                  <span class="font-semibold" data-testid="trash-name">{{ row.name }}</span>
                  @for (text of row.content; track $index) {
                    <span class="text-fg-muted" data-testid="trash-content"> · {{ text }}</span>
                  }
                  <span class="block text-xs text-fg-muted">
                    @if (row.home !== null) {
                      <span data-testid="trash-home">{{ row.home }} · </span>
                    }
                    {{ row.deleted }} · {{ row.expires }}
                  </span>
                </span>
                <button
                  type="button"
                  class="btn btn-compact"
                  data-testid="trash-restore"
                  [disabled]="busy()"
                  [attr.aria-label]="'trash.page.restoreLabel' | transloco: { name: row.name }"
                  (click)="restore(row.id)"
                >
                  {{ 'trash.page.restore' | transloco }}
                </button>
                <button
                  type="button"
                  class="btn btn-compact btn-danger"
                  data-testid="trash-purge"
                  [disabled]="busy()"
                  [attr.aria-label]="'trash.page.purgeLabel' | transloco: { name: row.name }"
                  (click)="askPurge(row, $event)"
                >
                  {{ 'trash.page.purge' | transloco }}
                </button>
              </li>
            }
          </ul>
        }
      </div>
    </section>

    @if (request(); as pending) {
      <p-dialog
        [visible]="true"
        [modal]="true"
        [closable]="false"
        [closeOnEscape]="false"
        [focusOnShow]="false"
        appendTo="body"
        [header]="'trash.page.confirmHeader' | transloco"
        [style]="{ width: '32rem', maxWidth: '92vw' }"
        data-testid="trash-confirm"
      >
        <div class="flex flex-col items-start gap-3">
          <p class="break-words" data-testid="trash-confirm-message">{{ pending.message }}</p>
          <div class="flex gap-2 self-end">
            <button
              #cancelButton
              type="button"
              class="btn"
              data-testid="trash-confirm-cancel"
              (click)="cancelPurge()"
            >
              {{ 'trash.page.cancel' | transloco }}
            </button>
            <button
              type="button"
              class="btn btn-danger"
              data-testid="trash-confirm-ok"
              (click)="purge(pending.ids)"
            >
              {{ 'trash.page.confirm' | transloco }}
            </button>
          </div>
        </div>
      </p-dialog>
    }
    @if (asker.choice(); as choice) {
      <app-trash-chooser-dialog [choice]="choice" (answered)="asker.answer($event)" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TrashSettingsComponent {
  private readonly repository = inject(TRASH_REPOSITORY);
  private readonly dashboards = inject(DASHBOARD_REPOSITORY);
  private readonly flow = inject(TrashRestoreFlow);
  private readonly notices = inject(UndoNotice);
  private readonly registry = inject(WidgetRegistry);
  private readonly pendingWrites = inject(PendingWrites);
  private readonly transloco = inject(TranslocoService);
  private readonly display = inject(TimeDisplay);
  private readonly zone = inject(UserTimeZone);
  private readonly clock = inject(CLOCK);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly lock = inject(AppLock);
  protected readonly asker = new DashboardAsker();

  protected readonly groups = signal<readonly TrashGroup[] | null>(null);
  protected readonly loadErrorKey = signal<string | null>(null);
  protected readonly error = signal<{ key: string; params?: Record<string, string> } | null>(null);
  /** Where the restored widget went, when not back where it was. */
  protected readonly moved = signal<{ key: string; name: string } | null>(null);
  protected readonly busy = signal(false);
  protected readonly request = signal<PurgeRequest | null>(null);
  /** Dashboard of the last restoration, to link to it. */
  protected readonly restored = signal<string | null>(null);
  protected readonly rows = computed(() => (this.groups() ?? []).map((g) => this.toRow(g)));

  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private readonly cancelButton = viewChild<ElementRef<HTMLButtonElement>>('cancelButton');
  private opener: HTMLElement | null = null;
  private reading = 0;

  constructor() {
    // Also rereads when a deletion or the banner changes the trash while the page is open.
    effect(() => {
      this.notices.current();
      untracked(() => void this.load());
    });
    // Safe default of a destructive confirmation: the focus lands on "Annuler".
    focusWhenShown(() => this.cancelButton()?.nativeElement);
    this.destroyRef.onDestroy(() => this.asker.answer(null));
  }

  protected async load(): Promise<void> {
    const reading = ++this.reading;
    try {
      const groups = await this.repository.list();
      if (reading !== this.reading) return;
      this.groups.set(groups);
      this.loadErrorKey.set(null);
    } catch (error: unknown) {
      if (reading !== this.reading) return;
      console.error('Could not read the trash', error);
      const unavailable = error instanceof DataError && error.kind === 'unavailable';
      this.loadErrorKey.set(unavailable ? 'common.unavailable' : 'trash.page.loadError');
    }
  }

  protected async restore(groupId: string): Promise<void> {
    if (this.busy()) return;
    const index = this.indexOf(groupId);
    this.busy.set(true);
    this.error.set(null);
    this.restored.set(null);
    this.moved.set(null);
    let cancelled = false;
    const group = this.groups()?.find((g) => g.id === groupId);
    try {
      const result = await this.flow.restore(groupId, this.asker.ask);
      if (result) {
        this.clearNotice([groupId]);
        const dashboard = result.newDashboard ?? result.dashboards[0];
        this.restored.set(dashboard?.id ?? result.widgets[0]?.dashboardId ?? null);
        this.moved.set(await this.whereabouts(group, result));
      } else {
        cancelled = true;
      }
    } catch (error: unknown) {
      console.error('Could not restore from the trash', error);
      this.error.set(
        error instanceof TooManyOfTypeError
          ? tooManyText(error, this.transloco)
          : { key: RESTORE_ERRORS[restoreFailure(error)] },
      );
    }
    if (!cancelled) await this.load();
    this.busy.set(false);
    this.focusRow(index);
  }

  protected askPurge(row: TrashRow, event: Event): void {
    this.ask(event, {
      ids: [row.id],
      message: this.transloco.translate('trash.page.confirmOne', { name: row.name }),
    });
  }

  protected askPurgeAll(event: Event): void {
    const ids = this.rows().map((row) => row.id);
    this.ask(event, {
      ids,
      message: this.transloco.translate('trash.page.confirmAll', { count: ids.length }),
    });
  }

  protected cancelPurge(): void {
    if (this.request() === null) return;
    this.request.set(null);
    const opener = this.opener;
    focusAfterDialog(this.injector, () => opener);
  }

  protected async purge(ids: readonly string[]): Promise<void> {
    this.request.set(null);
    if (this.busy()) return;
    const index = Math.max(0, this.indexOf(ids[0] ?? ''));
    this.busy.set(true);
    this.error.set(null);
    this.restored.set(null);
    this.lock.lock('delete');
    this.lock.setStatus('trash.page.purging');
    try {
      await this.pendingWrites.flushAll();
      await this.repository.purge(ids);
      this.clearNotice(ids);
    } catch (error: unknown) {
      console.error('Could not erase from the trash', error);
      this.error.set({ key: purgeErrorKey(error) });
    } finally {
      this.lock.unlock();
    }
    await this.load();
    this.busy.set(false);
    this.focusRow(index);
  }

  private ask(event: Event, request: PurgeRequest): void {
    this.opener = event.currentTarget as HTMLElement;
    this.request.set(request);
  }

  /** For a single widget back on another dashboard or without room; else null. */
  private async whereabouts(
    group: TrashGroup | undefined,
    result: TrashRestoreResult,
  ): Promise<{ key: string; name: string } | null> {
    const [widget, ...others] = result.widgets;
    if (!widget || others.length > 0 || result.dashboards.length > 0) return null;
    const aside = widget.grid.y >= GRID_ROWS;
    if (!aside && widget.dashboardId === group?.widgets[0]?.home?.dashboardId) return null;
    const all = await this.dashboards.list();
    const name = all.find((d) => d.id === widget.dashboardId)?.name;
    if (name === undefined) return null;
    return { key: aside ? 'trash.moved.aside' : 'trash.moved.on', name };
  }

  private indexOf(groupId: string): number {
    return this.rows().findIndex((row) => row.id === groupId);
  }

  private clearNotice(ids: readonly string[]): void {
    const notice = this.notices.current();
    if (notice && ids.includes(notice.groupId)) this.notices.current.set(null);
  }

  /** The row now at `index` (the next one), else the previous one, else the heading. */
  private focusRow(index: number): void {
    if (this.destroyRef.destroyed) return;
    afterNextRender(
      () => {
        const buttons = this.host.nativeElement.querySelectorAll<HTMLElement>(
          '[data-testid="trash-restore"]',
        );
        const target = buttons[index] ?? buttons[buttons.length - 1];
        (target ?? this.heading()?.nativeElement)?.focus();
      },
      { injector: this.injector },
    );
  }

  private toRow(group: TrashGroup): TrashRow {
    const { dashboards, widgets } = group;
    const [dashboard] = dashboards;
    const [widget] = widgets;
    let icon = 'pi pi-upload';
    let name = this.translate('importName');
    let content: string[];
    let home: string | null = null;
    if (group.origin === 'dashboard' && dashboard) {
      icon = dashboardIconClass(dashboard.icon);
      name = dashboard.name;
      content = [this.translate('widgets', { count: dashboard.widgetCount })];
    } else if (group.origin === 'widget' && widget) {
      icon = this.registry.get(widget.widgetType)?.icon ?? 'pi pi-question-circle';
      name = this.widgetName(widget);
      content = this.widgetContent(widget);
      if (widget.home) home = this.translate('home', { name: widget.home.name });
    } else {
      const inside = dashboards.reduce((sum, d) => sum + d.widgetCount, 0);
      content = [
        this.translate('dashboards', { count: dashboards.length }),
        this.translate('widgets', { count: widgets.length + inside }),
        ...dashboards.map((d) => d.name),
        ...widgets.flatMap((w) => [this.widgetName(w), ...this.widgetContent(w)]),
      ];
    }
    return {
      id: group.id,
      icon,
      name,
      content,
      home,
      deleted: this.translate('deleted', {
        date: this.display.formatInstant(group.deletedAt, 'date-time'),
      }),
      expires: this.expiry(group.purgeAfter),
    };
  }

  private widgetName(widget: TrashWidget): string {
    const definition = this.registry.get(widget.widgetType);
    return definition
      ? this.transloco.translate(definition.titleKey)
      : this.translate('unknownWidget', { type: widget.widgetType });
  }

  private widgetContent(widget: TrashWidget): string[] {
    return [
      ...(widget.label ? [this.translate('note', { label: widget.label })] : []),
      ...(widget.todoCount === null ? [] : [this.translate('todos', { count: widget.todoCount })]),
    ];
  }

  private expiry(purgeAfter: string): string {
    const zone = this.zone.id();
    const days = daysBetween(toLocalDate(this.clock.nowIso(), zone), toLocalDate(purgeAfter, zone));
    // Only a start of the application erases.
    if (days <= 0) return this.translate('erasedNextStart');
    return days === 1 ? this.translate('erasedInOne') : this.translate('erasedIn', { count: days });
  }

  private translate(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(`trash.page.${key}`, params);
  }
}

/** Every failure of an erasure leaves the trash as it was. */
function purgeErrorKey(error: unknown): string {
  switch (error instanceof DataError ? error.kind : null) {
    case 'busy':
      return 'trash.page.purgeBusy';
    case 'storage':
      return 'trash.page.purgeDiskFull';
    case 'not_found':
      return 'trash.page.gone';
    default:
      return 'trash.page.purgeFailed';
  }
}
