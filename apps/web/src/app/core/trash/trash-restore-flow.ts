import { Injectable, inject } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import {
  DASHBOARD_REPOSITORY,
  DEFAULT_DASHBOARD_ICON,
  DataError,
  WIDGET_INSTANCE_REPOSITORY,
  randomUuid,
  type Dashboard,
  type GridRect,
  type LayoutItem,
  type WidgetInstanceRecord,
} from '../../data';
import type { TrashGroup, TrashPlacement, TrashRestoreResult, TrashWidget } from '../../data/trash';
import { TRASH_REPOSITORY } from '../../data/trash.tokens';
import { MAX_DASHBOARDS } from '../dashboard/dashboard-list.store';
import { compareInstances } from '../dashboard/dashboard.store';
import { fallbackConstraints } from '../dashboard/grid-adapter';
import { fitLayout, sameRect, settledGrid, settledLayout } from '../dashboard/grid-layout';
import { clampGrid, isFreeRect, nextFreePosition, parkedRect } from '../widgets/grid';
import { PendingWrites } from '../widgets/pending-writes';
import { WidgetRegistry } from '../widgets/widget-registry';
import { TrashService } from './trash.service';

/** = CONFIG_LIMITS.maxWidgetsPerDashboard (checked again by Rust). */
const MAX_WIDGETS_PER_DASHBOARD = 200;

export interface DashboardChoice {
  /** The visible dashboards that can take at least one of the widgets. */
  readonly options: readonly {
    readonly id: string;
    readonly name: string;
    readonly icon: string;
  }[];
  readonly canCreate: boolean;
  /** Widgets to place. */
  readonly count: number;
}

export type DashboardAnswer = { readonly dashboardId: string } | 'new';
export type AskDashboard = (choice: DashboardChoice) => Promise<DashboardAnswer | null>;

export type RestoreFailure = 'no-dashboard' | 'too-many' | 'limit' | 'gone' | 'failed';

/** No dashboard, not even a new one, can take the widgets without exceeding a limit. */
export class NoDashboardError extends Error {
  constructor() {
    super('No dashboard can take the widgets');
    this.name = 'NoDashboardError';
  }
}

/** A widget on a dashboard, outside the group, whose removal frees the way of the group. */
export interface Removal {
  readonly titleKey: string;
  readonly dashboard: string;
}

/**
 * The group holds more widgets of one type than a dashboard accepts: no choice of a dashboard can
 * help. `removals` is empty when removing no widget from a dashboard would either.
 */
export class TooManyOfTypeError extends Error {
  constructor(
    readonly titleKey: string,
    readonly removals: readonly Removal[],
  ) {
    super('Too many widgets of one type for a single dashboard');
    this.name = 'TooManyOfTypeError';
  }
}

/** The text of a TooManyOfTypeError: it never advises to erase anything. */
export function tooManyText(
  error: TooManyOfTypeError,
  transloco: TranslocoService,
): { key: string; params: Record<string, string> } {
  const name = transloco.translate<string>(error.titleKey);
  if (error.removals.length === 0) {
    return { key: 'trash.undo.tooManyNowhere', params: { name } };
  }
  const removals = error.removals
    .map((r) =>
      transloco.translate<string>('trash.undo.tooManyItem', {
        name: transloco.translate<string>(r.titleKey),
        dashboard: r.dashboard,
      }),
    )
    .join(transloco.translate<string>('trash.undo.and'));
  const key = error.removals.length > 1 ? 'trash.undo.tooManySeveral' : 'trash.undo.tooMany';
  return { key, params: { name, removals } };
}

export function restoreFailure(error: unknown): RestoreFailure {
  if (error instanceof NoDashboardError) return 'no-dashboard';
  if (error instanceof TooManyOfTypeError) return 'too-many';
  const kind = error instanceof DataError ? error.kind : null;
  if (kind === 'not_found') return 'gone';
  return kind === 'forbidden' ? 'limit' : 'failed';
}

/** What a dashboard shows: its displayed rects and the type of every widget. */
interface Board {
  /** Stored rects, and where they are shown, before the restoration. */
  readonly entries: readonly { readonly id: string; readonly grid: GridRect }[];
  readonly shown: ReadonlyMap<string, GridRect>;
  readonly rects: GridRect[];
  readonly types: string[];
}

/** What goes back to its dashboard by itself, and what needs another one. */
interface Homeward {
  readonly boardOf: (id: string) => Promise<Board>;
  readonly placements: TrashPlacement[];
  /** The dashboards that receive a widget, with their board. */
  readonly receiving: Map<string, Board>;
  readonly pending: TrashWidget[];
}

/**
 * Restoration of a whole group (spec trash 6.3): each widget goes back to its place, else to the
 * first free area of its dashboard; the others get the dashboard the user chooses, asked once.
 */
@Injectable({ providedIn: 'root' })
export class TrashRestoreFlow {
  private readonly repository = inject(TRASH_REPOSITORY);
  private readonly dashboards = inject(DASHBOARD_REPOSITORY);
  private readonly instances = inject(WIDGET_INSTANCE_REPOSITORY);
  private readonly registry = inject(WidgetRegistry);
  private readonly pendingWrites = inject(PendingWrites);
  private readonly trash = inject(TrashService);
  private readonly transloco = inject(TranslocoService);

  /** null when the user cancelled: nothing changed. */
  async restore(groupId: string, ask: AskDashboard): Promise<TrashRestoreResult | null> {
    await this.pendingWrites.flushAll();
    const group = (await this.repository.list()).find((g) => g.id === groupId);
    if (!group) throw new DataError('not_found', `Group ${groupId} not found`);
    const visible = await this.dashboards.list();
    const returning = new Set(group.dashboards.map((d) => d.id));
    const homeward = await this.sendHome(group, visible, returning);
    const { boardOf, placements, receiving, pending } = homeward;

    /** The widgets already on a dashboard that receives one, stored as they are shown. */
    const layout = (): LayoutItem[] =>
      [...receiving.values()].flatMap((board) => settledLayout(board.entries, board.shown));
    if (pending.length === 0) return this.trash.restore(groupId, placements, layout());
    const tooMany = this.overLimit(pending)[0];
    if (tooMany !== undefined) {
      throw new TooManyOfTypeError(
        this.titleKey(tooMany),
        await this.removals(group, visible, returning, pending),
      );
    }

    const { options, canCreate } = await this.choices(homeward, visible, returning);
    if (options.length === 0 && !canCreate) throw new NoDashboardError();

    const answer = await ask({ options, canCreate, count: pending.length });
    if (answer === null) return null;
    const dashboardId = answer === 'new' ? randomUuid() : answer.dashboardId;
    const board = answer === 'new' ? emptyBoard() : await boardOf(dashboardId);
    receiving.set(dashboardId, board);
    for (const widget of pending) {
      const spot = this.spot(board, widget);
      this.take(board, widget, spot);
      placements.push({ widgetId: widget.id, dashboardId, grid: spot ?? parkedRect(widget.grid) });
    }
    if (answer !== 'new') return this.trash.restore(groupId, placements, layout());
    return this.trash.restore(groupId, placements, layout(), {
      id: dashboardId,
      name: this.transloco.translate('trash.chooser.newDashboard'),
      icon: DEFAULT_DASHBOARD_ICON,
    });
  }

  /** `removed`: widgets considered gone from their dashboard. */
  private async sendHome(
    group: TrashGroup,
    visible: readonly Dashboard[],
    returning: ReadonlySet<string>,
    removed: ReadonlySet<string> = new Set(),
  ): Promise<Homeward> {
    const boards = new Map<string, Board>();
    const boardOf = async (id: string): Promise<Board> => {
      let board = boards.get(id);
      if (!board) boards.set(id, (board = await this.readBoard(id, removed)));
      return board;
    };
    const placements: TrashPlacement[] = [];
    const receiving = new Map<string, Board>();
    const pending: TrashWidget[] = [];
    for (const widget of group.widgets) {
      const home = widget.home?.dashboardId;
      // Back with its dashboard, at its place.
      if (home !== undefined && returning.has(home)) continue;
      if (home !== undefined && visible.some((d) => d.id === home)) {
        const board = await boardOf(home);
        const spot = this.allows(board, widget) ? this.spot(board, widget) : null;
        if (spot) {
          this.take(board, widget, spot);
          receiving.set(home, board);
          if (!sameRect(spot, widget.grid)) {
            placements.push({ widgetId: widget.id, dashboardId: home, grid: spot });
          }
          continue;
        }
      }
      pending.push(widget);
    }
    return { boardOf, placements, receiving, pending };
  }

  /** Where the pending widgets may go. */
  private async choices(
    { boardOf, pending }: Homeward,
    visible: readonly Dashboard[],
    returning: ReadonlySet<string>,
  ): Promise<Pick<DashboardChoice, 'options' | 'canCreate'>> {
    const options: DashboardChoice['options'][number][] = [];
    for (const { id, name, icon } of visible) {
      if (this.canTake(await boardOf(id), pending)) options.push({ id, name, icon });
    }
    const canCreate =
      visible.length + returning.size < MAX_DASHBOARDS && this.canTake(emptyBoard(), pending);
    return { options, canCreate };
  }

  /**
   * The fewest widgets to remove from their dashboards for the group to be restorable, found by
   * simulating the restoration; empty when no such removal helps.
   */
  private async removals(
    group: TrashGroup,
    visible: readonly Dashboard[],
    returning: ReadonlySet<string>,
    pending: readonly TrashWidget[],
  ): Promise<Removal[]> {
    const over = new Set(this.overLimit(pending));
    const candidates = new Map<string, Removal & { readonly ids: readonly string[] }>();
    for (const { widgetType, home } of pending) {
      const dashboard = visible.find((d) => d.id === home?.dashboardId);
      const key = `${dashboard?.id} ${widgetType}`;
      if (!over.has(widgetType) || !dashboard || candidates.has(key)) continue;
      // One without room is not on screen: the user could not remove it.
      const { shown } = await this.readBoard(dashboard.id, new Set());
      const ids = (await this.instances.listByDashboard(dashboard.id))
        .filter((i) => i.widgetType === widgetType && shown.has(i.id))
        .map((i) => i.id);
      if (ids.length === 0) continue;
      candidates.set(key, {
        titleKey: this.titleKey(widgetType),
        dashboard: dashboard.name,
        ids,
      });
    }
    const helps = async (removals: readonly { readonly ids: readonly string[] }[]) => {
      const removed = new Set(removals.flatMap((r) => r.ids));
      const homeward = await this.sendHome(group, visible, returning, removed);
      if (homeward.pending.length === 0) return true;
      if (this.overLimit(homeward.pending).length > 0) return false;
      const { options, canCreate } = await this.choices(homeward, visible, returning);
      return options.length > 0 || canCreate;
    };
    let chosen = [...candidates.values()];
    if (!(await helps(chosen))) return [];
    for (const candidate of [...chosen].reverse()) {
      const without = chosen.filter((c) => c !== candidate);
      if (await helps(without)) chosen = without;
    }
    return chosen.map(({ titleKey, dashboard }) => ({ titleKey, dashboard }));
  }

  private async readBoard(dashboardId: string, removed: ReadonlySet<string>): Promise<Board> {
    let instances: readonly WidgetInstanceRecord[] =
      await this.instances.listByDashboard(dashboardId);
    let placed = this.fit(instances);
    // One by one, as DashboardStore.dropTrashed leaves the others: a widget without room may take
    // the freed place.
    for (const id of removed) {
      if (!instances.some((i) => i.id === id)) continue;
      const shown = placed;
      instances = instances
        .filter((i) => i.id !== id)
        .map((i) => ({ ...i, grid: settledGrid(i.grid, shown.get(i.id)) }))
        .sort(compareInstances);
      placed = this.fit(instances);
    }
    return {
      entries: instances,
      shown: placed,
      rects: [...placed.values()],
      types: instances.map((i) => i.widgetType),
    };
  }

  private fit(instances: readonly WidgetInstanceRecord[]): ReadonlyMap<string, GridRect> {
    return fitLayout(
      instances.map((i) => ({
        id: i.id,
        grid: i.grid,
        constraints: this.registry.get(i.widgetType)?.size ?? fallbackConstraints(i.grid),
      })),
    ).placed;
  }

  /** The types of which there are more widgets than a dashboard accepts. */
  private overLimit(widgets: readonly TrashWidget[]): string[] {
    return [...new Set(widgets.map((w) => w.widgetType))].filter((type) => {
      const max = this.registry.get(type)?.maxInstances;
      return max !== undefined && widgets.filter((w) => w.widgetType === type).length > max;
    });
  }

  private titleKey(widgetType: string): string {
    return this.registry.get(widgetType)?.titleKey ?? widgetType;
  }

  private allows(board: Board, widget: TrashWidget): boolean {
    if (board.types.length >= MAX_WIDGETS_PER_DASHBOARD) return false;
    const max = this.registry.get(widget.widgetType)?.maxInstances;
    return max === undefined || board.types.filter((t) => t === widget.widgetType).length < max;
  }

  /** Its own rect, bounded to the sizes of its type, when free, else the first free area. */
  private spot(board: Board, widget: TrashWidget): GridRect | null {
    const size = this.registry.get(widget.widgetType)?.size;
    const own = clampGrid(widget.grid, size ?? fallbackConstraints(widget.grid));
    if (isFreeRect(own, board.rects)) return own;
    return nextFreePosition(board.rects, own, size?.min);
  }

  private take(board: Board, widget: TrashWidget, spot: GridRect | null): void {
    board.types.push(widget.widgetType);
    if (spot) board.rects.push(spot);
  }

  /** Every limit of instances holds, and at least one of the widgets has room. */
  private canTake(board: Board, widgets: readonly TrashWidget[]): boolean {
    const copy: Board = { ...board, rects: [...board.rects], types: [...board.types] };
    let room = false;
    for (const widget of widgets) {
      if (!this.allows(copy, widget)) return false;
      const spot = this.spot(copy, widget);
      this.take(copy, widget, spot);
      room ||= spot !== null;
    }
    return room;
  }
}

function emptyBoard(): Board {
  return { entries: [], shown: new Map(), rects: [], types: [] };
}
