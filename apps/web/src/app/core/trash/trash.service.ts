import { Injectable, Injector, afterNextRender, inject } from '@angular/core';
import { Router } from '@angular/router';
import {
  DASHBOARD_REPOSITORY,
  DataError,
  WIDGET_INSTANCE_REPOSITORY,
  randomUuid,
  type Dashboard,
  type GridRect,
  type LayoutItem,
  type NewDashboard,
  type WidgetInstanceRecord,
} from '../../data';
import type { TrashPlacement, TrashRestoreResult } from '../../data/trash';
import { TRASH_REPOSITORY } from '../../data/trash.tokens';
import { CalendarChanges } from '../calendar/calendar-changes';
import { DashboardListStore } from '../dashboard/dashboard-list.store';
import { DashboardStore, compareInstances } from '../dashboard/dashboard.store';
import { fallbackConstraints } from '../dashboard/grid-adapter';
import {
  fitLayout,
  sameRect,
  settledGrid,
  settledLayout,
  type FittedLayout,
} from '../dashboard/grid-layout';
import { WidgetAddFlow } from '../dashboard/widget-add-flow';
import { WidgetFocus } from '../dashboard/widget-focus';
import { AppLock } from '../lock/app-lock';
import {
  GRID_ROWS,
  clampGrid,
  isFreeRect,
  nextFreePosition,
  parkedRect,
  rectsOverlap,
} from '../widgets/grid';
import { PendingWrites } from '../widgets/pending-writes';
import { WidgetRegistry } from '../widgets/widget-registry';
import { UndoNotice, type DeletionNotice } from './undo-notice';

/** Why a deletion could not be undone from the banner. */
export type UndoFailure = 'home-missing' | 'max-instances' | 'limit' | 'gone' | 'failed';

/** Where an undone widget goes, and the other rects written with its restoration. */
interface RestorePlan {
  readonly placements: readonly TrashPlacement[];
  readonly layout: readonly LayoutItem[];
}

/**
 * Deletion to the trash and restoration (spec trash 6). `TrashRestoreFlow` chooses a dashboard on
 * top of `restore`, which takes any placements.
 */
@Injectable({ providedIn: 'root' })
export class TrashService {
  private readonly repository = inject(TRASH_REPOSITORY);
  private readonly dashboards = inject(DASHBOARD_REPOSITORY);
  private readonly instances = inject(WIDGET_INSTANCE_REPOSITORY);
  private readonly store = inject(DashboardStore);
  private readonly list = inject(DashboardListStore);
  private readonly registry = inject(WidgetRegistry);
  private readonly pendingWrites = inject(PendingWrites);
  private readonly calendarChanges = inject(CalendarChanges);
  private readonly notice = inject(UndoNotice);
  private readonly lock = inject(AppLock);
  private readonly router = inject(Router);
  private readonly widgetFocus = inject(WidgetFocus);
  private readonly addFlow = inject(WidgetAddFlow);
  private readonly injector = inject(Injector);

  private readonly trashingWidgets = new Set<string>();
  private trashingDashboard = false;

  /**
   * Moves a widget to the trash: pending inputs first, then its displayed position, so that an
   * undo puts it back where it was. Rejects when nothing was deleted.
   */
  async trashWidget(instance: WidgetInstanceRecord, name: string): Promise<void> {
    const { id } = instance;
    if (this.trashingWidgets.has(id)) return;
    this.trashingWidgets.add(id);
    try {
      // A failed save never blocks the deletion (flushAll settles every flusher).
      await this.pendingWrites.flushAll();
      const grid = await this.saveShownPosition(instance);
      const borrowers = this.borrowersOf(instance);
      const groupId = randomUuid();
      try {
        await this.repository.trashWidget(groupId, id);
      } catch (error: unknown) {
        if (!isNotFound(error)) throw error;
        // Already gone: nothing to undo.
        await this.opened();
        this.store.dropTrashed(id);
        this.notice.failure.set(null);
        return;
      }
      await this.opened();
      this.store.dropTrashed(id);
      this.notice.failure.set(null);
      this.notice.moved.set(null);
      this.notice.current.set({
        kind: 'widget',
        groupId,
        name,
        widgetId: id,
        widgetType: instance.widgetType,
        dashboardId: instance.dashboardId,
        grid,
        borrowers,
      });
    } finally {
      this.trashingWidgets.delete(id);
    }
  }

  /**
   * Moves a dashboard to the trash, leaving it first when it is shown. Never rejects: a failure is
   * reported by the banner. `true` when the dashboard is gone.
   */
  async trashDashboard(dashboard: Dashboard): Promise<boolean> {
    if (this.trashingDashboard) return false;
    this.trashingDashboard = true;
    const { id } = dashboard;
    try {
      // Before the lock: the navigation is refused once it is taken.
      if (this.isShown(id)) {
        const target = this.neighbourId(id);
        const left = target !== null && (await this.navigate(target));
        if (!left) return this.fail('dashboards.remove.error');
      }
      this.lock.lock('delete');
      try {
        await this.pendingWrites.flushAll();
        const groupId = randomUuid();
        let alreadyGone = false;
        try {
          await this.repository.trashDashboard(groupId, id);
        } catch (error: unknown) {
          if (!isNotFound(error)) {
            console.error('Could not delete the dashboard', error);
            return this.fail(removalErrorKey(error));
          }
          alreadyGone = true;
        }
        try {
          await this.list.reload();
        } catch (error: unknown) {
          // The dashboard is gone; only the reread failed.
          console.error('Could not reread the dashboards after the deletion', error);
          this.list.forget(id);
        }
        this.calendarChanges.notify('dashboard');
        this.notice.failure.set(null);
        if (!alreadyGone) {
          this.notice.moved.set(null);
          this.notice.current.set({
            kind: 'dashboard',
            groupId,
            name: dashboard.name,
            dashboardId: id,
          });
        }
        return true;
      } finally {
        this.lock.unlock();
      }
    } finally {
      this.trashingDashboard = false;
    }
  }

  /** Restores a group and brings the stores up to date. */
  async restore(
    groupId: string,
    placements: readonly TrashPlacement[] = [],
    layout: readonly LayoutItem[] = [],
    newDashboard?: NewDashboard,
  ): Promise<TrashRestoreResult> {
    const result = await this.repository.restore(groupId, placements, layout, newDashboard);
    this.calendarChanges.notify('dashboard');
    try {
      await this.list.reload();
    } catch (error: unknown) {
      console.error('Could not reread the dashboards after the restoration', error);
    }
    await this.opened();
    this.store.adoptLayout(layout);
    this.store.restoreWidgets(result.widgets);
    return result;
  }

  /** The "Annuler" of the banner. null on success, else why it could not be done. */
  async undo(notice: DeletionNotice): Promise<UndoFailure | null> {
    try {
      await this.pendingWrites.flushAll();
      if (notice.kind === 'dashboard') {
        await this.restore(notice.groupId);
        await this.reopen(notice.dashboardId);
        return null;
      }
      const plan = await this.planRestore(notice);
      if (typeof plan === 'string') return plan;
      const result = await this.restore(notice.groupId, plan.placements, plan.layout);
      const [widget] = result.widgets;
      if (widget) await this.followRestored(widget, notice.dashboardId);
      return null;
    } catch (error: unknown) {
      console.error('Could not undo the deletion', error);
      if (isNotFound(error)) return 'gone';
      return error instanceof DataError && error.kind === 'forbidden' ? 'limit' : 'failed';
    }
  }

  /**
   * Focuses a restored widget. When it came back on another dashboard than `from`, or without
   * room, the focus goes to the add button and the banner says where the widget is.
   */
  async followRestored(widget: WidgetInstanceRecord, from: string): Promise<void> {
    const elsewhere = widget.dashboardId !== from;
    if (!elsewhere && (await this.widgetFocus.focusInstance(widget.id)) === 'focused') return;
    const aside = elsewhere
      ? widget.grid.y >= GRID_ROWS
      : this.store.layout().unplaced.includes(widget.id);
    const name = this.list.dashboards().find((d) => d.id === widget.dashboardId)?.name;
    if (name !== undefined) {
      this.notice.moved.set({ key: aside ? 'trash.moved.aside' : 'trash.moved.on', name });
    }
    this.addFlow.focusTrigger();
  }

  /** See UndoNotice: from the open dashboard as it is just before the deletion. */
  private borrowersOf(instance: WidgetInstanceRecord): LayoutItem[] {
    if (this.store.dashboard()?.id !== instance.dashboardId) return [];
    const { placed, unplaced } = this.store.layout();
    if (unplaced.length === 0) return [];
    // As DashboardStore.dropTrashed will leave them.
    const after = this.fit(
      this.store
        .instances()
        .filter((i) => i.id !== instance.id)
        .map((i) => ({ ...i, grid: settledGrid(i.grid, placed.get(i.id)) }))
        .sort(compareInstances),
    );
    return unplaced.flatMap((id) => {
      const grid = after.placed.get(id);
      return grid ? [{ id, grid }] : [];
    });
  }

  /**
   * Spec trash 6.3, undo from the banner: a borrower still shown where the automatic layout put it
   * yields, any other widget keeps its place. The widget goes back to its place when free (no
   * placement), else to the first free area, else it is restored parked.
   */
  private async planRestore(
    notice: Extract<DeletionNotice, { readonly kind: 'widget' }>,
  ): Promise<RestorePlan | UndoFailure> {
    const { dashboardId, widgetId, widgetType, grid, borrowers } = notice;
    if (!(await this.dashboards.list()).some((d) => d.id === dashboardId)) return 'home-missing';
    const others = await this.instances.listByDashboard(dashboardId);
    const definition = this.registry.get(widgetType);
    const max = definition?.maxInstances;
    if (max !== undefined && others.filter((i) => i.widgetType === widgetType).length >= max) {
      return 'max-instances';
    }
    const { placed } = this.fit(others);
    const yielding = new Set(
      borrowers.flatMap((b) => {
        const shown = placed.get(b.id);
        return shown && sameRect(shown, b.grid) ? [b.id] : [];
      }),
    );
    const kept = [...placed].flatMap(([id, rect]) => (yielding.has(id) ? [] : [rect]));
    const own = clampGrid(grid, definition?.size ?? fallbackConstraints(grid));
    const target = isFreeRect(own, kept)
      ? own
      : nextFreePosition([...placed.values()], own, definition?.size.min);
    // The borrowers that give their place back are no longer shown.
    const shown = new Map(
      [...placed].filter(
        ([id, rect]) => !(target && yielding.has(id) && rectsOverlap(rect, target)),
      ),
    );
    const placements =
      target && sameRect(target, grid)
        ? []
        : [{ widgetId, dashboardId, grid: target ?? parkedRect(grid) }];
    return { placements, layout: settledLayout(others, shown) };
  }

  private fit(instances: readonly WidgetInstanceRecord[]): FittedLayout {
    return fitLayout(
      instances.map((i) => ({
        id: i.id,
        grid: i.grid,
        constraints: this.registry.get(i.widgetType)?.size ?? fallbackConstraints(i.grid),
      })),
    );
  }

  /** Writes the displayed rect when it differs from the stored one; returns the stored one. */
  private async saveShownPosition(instance: WidgetInstanceRecord): Promise<GridRect> {
    const stored = this.store.instances().find((i) => i.id === instance.id)?.grid ?? instance.grid;
    const shown = this.store.layout().placed.get(instance.id);
    if (!shown || sameRect(shown, stored)) return { ...stored };
    try {
      await this.instances.updateLayout(instance.dashboardId, [{ id: instance.id, grid: shown }]);
      return { ...shown };
    } catch (error: unknown) {
      console.error('Could not save the position of the widget', error);
      return { ...stored };
    }
  }

  /** A dashboard being opened may have been read before the write: wait for it. */
  private async opened(): Promise<void> {
    while (this.store.status() === 'loading') await this.store.whenOpened();
  }

  /** Reported next to the pending undo, which only a new deletion replaces (T-D5). */
  private fail(messageKey: string): false {
    this.notice.failure.set(messageKey);
    return false;
  }

  /** The store is empty while a dashboard loads or failed: the URL tells which one is shown. */
  private isShown(id: string): boolean {
    if (this.store.dashboard()?.id === id) return true;
    return this.router.url.split(/[?#]/)[0] === `/dashboards/${id}`;
  }

  /** The next dashboard of the sidebar, else the previous one. */
  private neighbourId(id: string): string | null {
    const sorted = [...this.list.dashboards()].sort((a, b) => a.sortOrder - b.sortOrder);
    const index = sorted.findIndex((d) => d.id === id);
    return (sorted[index + 1] ?? sorted[index - 1])?.id ?? null;
  }

  private async navigate(dashboardId: string): Promise<boolean> {
    try {
      return await this.router.navigate(['/dashboards', dashboardId]);
    } catch {
      return false;
    }
  }

  /** Opens the restored dashboard and gives the focus to its bubble. */
  private async reopen(id: string): Promise<void> {
    await this.navigate(id);
    afterNextRender(
      () => {
        const bubbles = document.querySelectorAll<HTMLElement>('[data-dashboard-id]');
        Array.from(bubbles)
          .find((bubble) => bubble.dataset['dashboardId'] === id)
          ?.focus();
      },
      { injector: this.injector },
    );
  }
}

function isNotFound(error: unknown): boolean {
  return error instanceof DataError && error.kind === 'not_found';
}

function removalErrorKey(error: unknown): string {
  switch (error instanceof DataError ? error.kind : null) {
    case 'last_dashboard':
      return 'dashboards.remove.last';
    case 'busy':
      return 'dashboards.remove.busy';
    case 'unavailable':
      return 'dashboards.remove.unavailable';
    default:
      return 'dashboards.remove.error';
  }
}
