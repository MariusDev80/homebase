import { Injectable, Injector, afterNextRender, inject } from '@angular/core';
import { Router } from '@angular/router';
import {
  DASHBOARD_REPOSITORY,
  DataError,
  WIDGET_INSTANCE_REPOSITORY,
  randomUuid,
  type Dashboard,
  type GridRect,
  type NewDashboard,
  type WidgetInstanceRecord,
} from '../../data';
import type { TrashPlacement, TrashRestoreResult } from '../../data/trash';
import { TRASH_REPOSITORY } from '../../data/trash.tokens';
import { CalendarChanges } from '../calendar/calendar-changes';
import { DashboardListStore } from '../dashboard/dashboard-list.store';
import { DashboardStore } from '../dashboard/dashboard.store';
import { fallbackConstraints } from '../dashboard/grid-adapter';
import { fitLayout, sameRect } from '../dashboard/grid-layout';
import { WidgetFocus } from '../dashboard/widget-focus';
import { AppLock } from '../lock/app-lock';
import { GRID_COLUMNS, GRID_ROWS, nextFreePosition, rectsOverlap } from '../widgets/grid';
import { PendingWrites } from '../widgets/pending-writes';
import { WidgetRegistry } from '../widgets/widget-registry';
import { UndoNotice, type Notice } from './undo-notice';

/** Why a deletion could not be undone from the banner. */
export type UndoFailure =
  'no-room' | 'home-missing' | 'max-instances' | 'limit' | 'gone' | 'failed';

/**
 * Deletion to the trash and restoration (spec trash 6). C5 builds the trash page and the choice
 * of a dashboard on `restore`, which takes any placements.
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
      this.notice.current.set({
        kind: 'widget',
        groupId,
        name,
        widgetId: id,
        widgetType: instance.widgetType,
        dashboardId: instance.dashboardId,
        grid,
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
    newDashboard?: NewDashboard,
  ): Promise<TrashRestoreResult> {
    const result = await this.repository.restore(groupId, placements, newDashboard);
    this.calendarChanges.notify('dashboard');
    try {
      await this.list.reload();
    } catch (error: unknown) {
      console.error('Could not reread the dashboards after the restoration', error);
    }
    await this.opened();
    this.store.restoreWidgets(result.widgets);
    return result;
  }

  /** The "Annuler" of the banner. null on success, else why it could not be done. */
  async undo(notice: Notice): Promise<UndoFailure | null> {
    try {
      await this.pendingWrites.flushAll();
      if (notice.kind === 'dashboard') {
        await this.restore(notice.groupId);
        await this.reopen(notice.dashboardId);
        return null;
      }
      const placements = await this.placementsFor(notice);
      if (typeof placements === 'string') return placements;
      await this.restore(notice.groupId, placements);
      await this.widgetFocus.focusInstance(notice.widgetId);
      return null;
    } catch (error: unknown) {
      console.error('Could not undo the deletion', error);
      if (isNotFound(error)) return 'gone';
      return error instanceof DataError && error.kind === 'forbidden' ? 'limit' : 'failed';
    }
  }

  /** Its place when free (no placement), else the first free area of the same dashboard. */
  private async placementsFor(
    notice: Extract<Notice, { readonly kind: 'widget' }>,
  ): Promise<TrashPlacement[] | UndoFailure> {
    const { dashboardId, widgetId, widgetType, grid } = notice;
    if (!(await this.dashboards.list()).some((d) => d.id === dashboardId)) return 'home-missing';
    const others = await this.instances.listByDashboard(dashboardId);
    const definition = this.registry.get(widgetType);
    const max = definition?.maxInstances;
    if (max !== undefined && others.filter((i) => i.widgetType === widgetType).length >= max) {
      return 'max-instances';
    }
    const layout = fitLayout(
      others.map((i) => ({
        id: i.id,
        grid: i.grid,
        constraints: this.registry.get(i.widgetType)?.size ?? fallbackConstraints(i.grid),
      })),
    );
    const occupied = [...layout.placed.values()];
    // A widget shown elsewhere than where it is stored only borrows its spot (an unplaced one
    // fills the hole): it does not take the old place, but a new one must avoid it.
    const settled = others.flatMap((i) => {
      const shown = layout.placed.get(i.id);
      return shown && sameRect(shown, i.grid) ? [shown] : [];
    });
    if (isFree(grid, settled)) return [];
    const free = nextFreePosition(occupied, grid, definition?.size.min);
    return free ? [{ widgetId, dashboardId, grid: free }] : 'no-room';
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
    case 'trash_full':
      return 'dashboards.remove.trashFull';
    case 'busy':
      return 'dashboards.remove.busy';
    case 'unavailable':
      return 'dashboards.remove.unavailable';
    default:
      return 'dashboards.remove.error';
  }
}

function isFree(grid: GridRect, occupied: readonly GridRect[]): boolean {
  return (
    grid.x + grid.w <= GRID_COLUMNS &&
    grid.y + grid.h <= GRID_ROWS &&
    !occupied.some((other) => rectsOverlap(grid, other))
  );
}
