import type { IdGenerator } from '../clock';
import type { LayoutItem, NewDashboard } from '../models';
import type { TrashGroup, TrashPlacement, TrashRepository, TrashRestoreResult } from '../trash';
import { invokeCommand } from './invoke-command';
import { wireNewDashboard } from './tauri-dashboard.repository';
import { parseTrashList, parseTrashRestore } from './trash-wire';
import { wireGrid } from './wire';

/** TrashRepository over the `trash_*` Rust commands; every response is revalidated. */
export class TauriTrashRepository implements TrashRepository {
  constructor(private readonly newId: IdGenerator) {}

  async trashWidget(groupId: string, id: string): Promise<void> {
    await invokeCommand<unknown>('trash_widget', { groupId, id });
  }

  async trashDashboard(groupId: string, id: string): Promise<void> {
    await invokeCommand<unknown>('trash_dashboard', { groupId, id });
  }

  async list(): Promise<TrashGroup[]> {
    return parseTrashList(await invokeCommand<unknown>('trash_list', {}));
  }

  async restore(
    groupId: string,
    placements: readonly TrashPlacement[],
    layout: readonly LayoutItem[],
    newDashboard?: NewDashboard,
  ): Promise<TrashRestoreResult> {
    return parseTrashRestore(
      await invokeCommand<unknown>('trash_restore', {
        groupId,
        placements: placements.map((p) => ({
          widgetId: p.widgetId,
          dashboardId: p.dashboardId,
          grid: wireGrid(p.grid),
        })),
        layout: layout.map((item) => ({ id: item.id, grid: wireGrid(item.grid) })),
        newDashboard:
          newDashboard === undefined ? null : wireNewDashboard(newDashboard, this.newId),
      }),
    );
  }

  async purge(groupIds: readonly string[]): Promise<number> {
    const erased = await invokeCommand<unknown>('trash_purge', { groupIds });
    return typeof erased === 'number' ? erased : 0;
  }
}
