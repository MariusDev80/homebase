import { DataError } from '../../data';
import type {
  Dashboard,
  GridRect,
  LayoutItem,
  NewDashboard,
  WidgetInstanceRecord,
} from '../../data';
import type {
  TrashGroup,
  TrashPlacement,
  TrashRepository,
  TrashRestoreResult,
} from '../../data/trash';
import type { FakeDashboardRepository } from './fake-dashboard.repository';
import type { FakeWidgetInstanceRepository } from './fake-widget-instance.repository';

/** Same limits as the Rust side (data/trash.rs and data/mod.rs). */
const MAX_DASHBOARDS = 100;
const MAX_WIDGETS_PER_DASHBOARD = 200;
const MAX_WIDGETS = 1_000;

interface Group {
  readonly id: string;
  readonly deletedAt: string;
  readonly dashboards: readonly Dashboard[];
  /** Widgets marked with the group. */
  readonly widgets: readonly WidgetInstanceRecord[];
  /** Widgets hidden because their dashboard is in this group. */
  readonly contained: readonly WidgetInstanceRecord[];
}

const inBounds = (value: number, min: number): boolean =>
  Number.isInteger(value) && value >= min && value <= 10_000;

const validGrid = (g: GridRect): boolean =>
  inBounds(g.x, 0) && inBounds(g.y, 0) && inBounds(g.w, 1) && inBounds(g.h, 1);

/**
 * In-memory TrashRepository over the two linked fakes: what is in the trash leaves their `items`,
 * as the live views hide it. Refusals follow `data/trash.rs` (specs only).
 */
export class FakeTrashRepository implements TrashRepository {
  private readonly groups = new Map<string, Group>();
  private readonly detached = new Set<string>();
  private nextFailure: unknown;
  private counter = 0;

  constructor(
    private readonly dashboards: FakeDashboardRepository,
    private readonly instances: FakeWidgetInstanceRepository,
  ) {}

  get size(): number {
    return this.groups.size;
  }

  /** The next call rejects with `error`. */
  failNext(error: unknown): void {
    this.nextFailure = error;
  }

  /** Test helper: the original dashboard of this trashed widget was erased. */
  markDetached(widgetId: string): void {
    this.detached.add(widgetId);
  }

  /** Test helper: merges groups into `id`, as an import puts several widgets in one. */
  gather(id: string, ...others: readonly string[]): void {
    const group = this.groups.get(id);
    if (!group) throw new Error(`No group ${id}`);
    const more = others.flatMap((other) => this.groups.get(other)?.widgets ?? []);
    for (const other of others) this.groups.delete(other);
    this.groups.set(id, { ...group, widgets: [...group.widgets, ...more] });
  }

  private check(): Promise<void> {
    if (this.nextFailure !== undefined) {
      const error = this.nextFailure;
      this.nextFailure = undefined;
      return Promise.reject(error);
    }
    return Promise.resolve();
  }

  private stamp(): string {
    return new Date(Date.UTC(2026, 0, 2, 0, 0, ++this.counter)).toISOString();
  }

  private newGroup(id: string, content: Omit<Group, 'id' | 'deletedAt'>): void {
    if (this.groups.has(id)) throw new DataError('conflict', 'Group id already used');
    this.groups.set(id, { id, deletedAt: this.stamp(), ...content });
  }

  async trashWidget(groupId: string, id: string): Promise<void> {
    await this.check();
    const index = this.instances.items.findIndex((i) => i.id === id);
    const widget = this.instances.items[index];
    if (!widget) throw new DataError('not_found', `Widget ${id} not found`);
    this.newGroup(groupId, { dashboards: [], widgets: [widget], contained: [] });
    this.instances.items.splice(index, 1);
  }

  async trashDashboard(groupId: string, id: string): Promise<void> {
    await this.check();
    const index = this.dashboards.items.findIndex((d) => d.id === id);
    const dashboard = this.dashboards.items[index];
    if (!dashboard) throw new DataError('not_found', `Dashboard ${id} not found`);
    if (this.dashboards.items.length < 2) {
      throw new DataError('last_dashboard', 'The last dashboard cannot be trashed');
    }
    const contained = this.instances.items.filter((i) => i.dashboardId === id);
    this.newGroup(groupId, { dashboards: [dashboard], widgets: [], contained });
    this.dashboards.items.splice(index, 1);
    for (const widget of contained) {
      this.instances.items.splice(this.instances.items.indexOf(widget), 1);
    }
  }

  async purge(groupIds: readonly string[]): Promise<number> {
    await this.check();
    const known = groupIds.filter((id) => this.groups.has(id));
    if (known.length === 0) throw new DataError('not_found', 'No such group');
    for (const id of known) this.groups.delete(id);
    return known.length;
  }

  async list(): Promise<TrashGroup[]> {
    await this.check();
    return [...this.groups.values()]
      .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt) || a.id.localeCompare(b.id))
      .map((group) => ({
        id: group.id,
        origin: group.dashboards.length > 0 ? 'dashboard' : 'widget',
        deletedAt: group.deletedAt,
        purgeAfter: new Date(Date.parse(group.deletedAt) + 30 * 86_400_000).toISOString(),
        dashboards: group.dashboards.map((d) => ({
          id: d.id,
          name: d.name,
          icon: d.icon,
          widgetCount: group.contained.filter((w) => w.dashboardId === d.id).length,
        })),
        widgets: group.widgets.map((w) => {
          const visible = this.dashboards.items.find((d) => d.id === w.dashboardId);
          const home =
            visible ??
            [...this.groups.values()]
              .flatMap((g) => g.dashboards)
              .find((d) => d.id === w.dashboardId);
          return {
            id: w.id,
            widgetType: w.widgetType,
            grid: w.grid,
            home:
              home && !this.detached.has(w.id)
                ? { dashboardId: home.id, name: home.name, visible: visible !== undefined }
                : null,
            label: null,
            todoCount: null,
          };
        }),
      }));
  }

  async restore(
    groupId: string,
    placements: readonly TrashPlacement[],
    layout: readonly LayoutItem[],
    newDashboard?: NewDashboard,
  ): Promise<TrashRestoreResult> {
    await this.check();
    const placed = new Map(placements.map((p) => [p.widgetId, p]));
    if (placed.size !== placements.length || placements.some((p) => !validGrid(p.grid))) {
      throw new DataError('invalid_input', 'placements');
    }
    if (newDashboard && !placements.some((p) => p.dashboardId === newDashboard.id)) {
      throw new DataError('invalid_input', 'newDashboard');
    }
    const group = this.groups.get(groupId);
    if (!group) throw new DataError('not_found', `Group ${groupId} not found`);
    if (placements.some((p) => !group.widgets.some((w) => w.id === p.widgetId))) {
      throw new DataError('invalid_input', 'placements');
    }
    if (group.widgets.some((w) => this.detached.has(w.id) && !placed.has(w.id))) {
      throw new DataError('conflict', 'A detached widget needs a placement');
    }
    const inGroup = new Set([...group.widgets, ...group.contained].map((w) => w.id));
    if (
      new Set(layout.map((item) => item.id)).size !== layout.length ||
      layout.some((item) => !validGrid(item.grid) || inGroup.has(item.id))
    ) {
      throw new DataError('invalid_input', 'layout');
    }
    const live = new Set(
      [...this.dashboards.items, ...group.dashboards].map((dashboard) => dashboard.id),
    );
    if (newDashboard?.id !== undefined) {
      if (live.has(newDashboard.id)) throw new DataError('conflict', 'Dashboard id already used');
      live.add(newDashboard.id);
    }
    const widgets = group.widgets.map((w) => {
      const target = placed.get(w.id);
      return target
        ? { ...w, dashboardId: target.dashboardId, grid: { ...target.grid } }
        : { ...w };
    });
    if (widgets.some((w) => !live.has(w.dashboardId))) {
      throw new DataError('conflict', 'A restored element would not be visible');
    }
    const all = [...this.instances.items, ...widgets, ...group.contained];
    if (
      live.size > MAX_DASHBOARDS ||
      all.length > MAX_WIDGETS ||
      [...live].some(
        (id) => all.filter((w) => w.dashboardId === id).length > MAX_WIDGETS_PER_DASHBOARD,
      )
    ) {
      throw new DataError('forbidden', 'Limit reached');
    }
    const created = newDashboard ? await this.dashboards.create(newDashboard) : null;
    this.groups.delete(groupId);
    for (const w of widgets) this.detached.delete(w.id);
    this.dashboards.items.push(...group.dashboards);
    // Nothing can fail from here: the whole restoration, or nothing.
    for (const item of layout) {
      const index = this.instances.items.findIndex((i) => i.id === item.id);
      const current = this.instances.items[index];
      if (current) this.instances.items[index] = { ...current, grid: { ...item.grid } };
    }
    this.instances.items.push(...widgets, ...group.contained);
    return { dashboards: [...group.dashboards], widgets, newDashboard: created };
  }
}
