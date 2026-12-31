import type { Dashboard, GridRect, NewDashboard, WidgetInstanceRecord } from './models';

export type TrashOrigin = 'widget' | 'dashboard' | 'import';

export interface TrashDashboard {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  /** Widgets that come back with it. */
  readonly widgetCount: number;
}

export interface TrashWidget {
  readonly id: string;
  readonly widgetType: string;
  readonly grid: GridRect;
  /** Original dashboard; null when it was erased. */
  readonly home: {
    readonly dashboardId: string;
    readonly name: string;
    readonly visible: boolean;
  } | null;
  /** Plain text recognising a note. */
  readonly label: string | null;
  /** Tasks of its list, null without a list. */
  readonly todoCount: number | null;
}

/** One user action: what it removed (spec trash T-D1). */
export interface TrashGroup {
  readonly id: string;
  readonly origin: TrashOrigin;
  readonly deletedAt: string;
  readonly purgeAfter: string;
  readonly dashboards: readonly TrashDashboard[];
  /** The widgets marked with this group (not those inside its dashboards). */
  readonly widgets: readonly TrashWidget[];
}

export interface TrashPlacement {
  readonly widgetId: string;
  readonly dashboardId: string;
  readonly grid: GridRect;
}

export interface TrashRestoreResult {
  readonly dashboards: readonly Dashboard[];
  readonly widgets: readonly WidgetInstanceRecord[];
  readonly newDashboard: Dashboard | null;
}

/**
 * The trash (spec trash 5.1), over the `trash_*` Rust commands. Every write rejects with
 * `unavailable` while a restoration of a backup is armed.
 */
export interface TrashRepository {
  /**
   * Moves a widget to the trash under the new group `groupId`. not_found when it is not visible,
   * trash_full at 500 groups, conflict when the group id is used.
   */
  trashWidget(groupId: string, id: string): Promise<void>;
  /** Same for a dashboard; last_dashboard when it is the only visible one. */
  trashDashboard(groupId: string, id: string): Promise<void>;
  /** Newest first. */
  list(): Promise<TrashGroup[]>;
  /**
   * All or nothing. A widget without a placement comes back to its place. not_found when the
   * group is gone, invalid_input for a placement outside the group, conflict when a target is not
   * visible, forbidden beyond a limit.
   */
  restore(
    groupId: string,
    placements: readonly TrashPlacement[],
    newDashboard?: NewDashboard,
  ): Promise<TrashRestoreResult>;
}
