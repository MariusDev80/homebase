import { invoke, isTauri } from '@tauri-apps/api/core';
import { TauriTrashRepository } from './tauri-trash.repository';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

const AT = '2026-01-01T00:00:00.000Z';
const GRID = { x: 1, y: 2, w: 3, h: 4 };
const DASHBOARD = {
  id: 'd1',
  name: 'Pro',
  sortOrder: 0,
  icon: 'home',
  themeJson: '{}',
  themeVersion: 1,
  createdAt: AT,
  updatedAt: AT,
};
const WIDGET = {
  id: 'w1',
  dashboardId: 'd1',
  widgetType: 'notes',
  grid: GRID,
  configJson: '{"k":1}',
  configVersion: 1,
  createdAt: AT,
  updatedAt: AT,
};
const GROUP = {
  id: 'g1',
  origin: 'widget',
  deletedAt: AT,
  purgeAfter: AT,
  dashboards: [{ id: 'd2', name: 'X', icon: 'home', widgetCount: 2 }],
  widgets: [
    {
      id: 'w1',
      widgetType: 'notes',
      grid: GRID,
      home: { dashboardId: 'd1', name: 'Pro', visible: true },
      label: 'Courses',
      todoCount: null,
    },
  ],
};

describe('TauriTrashRepository', () => {
  let repo: TauriTrashRepository;

  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue(null);
    vi.mocked(isTauri).mockReturnValue(true);
    repo = new TauriTrashRepository(() => 'new-id');
  });

  it('sends the group and element ids', async () => {
    await repo.trashWidget('g1', 'w1');
    await repo.trashDashboard('g2', 'd1');
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ['trash_widget', { groupId: 'g1', id: 'w1' }],
      ['trash_dashboard', { groupId: 'g2', id: 'd1' }],
    ]);
  });

  it('validates the list', async () => {
    vi.mocked(invoke).mockResolvedValueOnce([GROUP]);
    await expect(repo.list()).resolves.toEqual([GROUP]);
    expect(invoke).toHaveBeenCalledWith('trash_list', {});
    for (const bad of [null, [{ ...GROUP, origin: 'other' }], [{ ...GROUP, extra: 1 }]]) {
      vi.mocked(invoke).mockResolvedValueOnce(bad);
      await expect(repo.list()).rejects.toMatchObject({ kind: 'corrupt_data' });
    }
  });

  it('restores with exact placements and maps the answer', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      dashboards: [DASHBOARD],
      widgets: [WIDGET],
      newDashboard: null,
    });
    const result = await repo.restore(
      'g1',
      [{ widgetId: 'w1', dashboardId: 'd1', grid: GRID }],
      [{ id: 'w2', grid: GRID }],
    );
    expect(invoke).toHaveBeenCalledWith('trash_restore', {
      groupId: 'g1',
      placements: [{ widgetId: 'w1', dashboardId: 'd1', grid: GRID }],
      layout: [{ id: 'w2', grid: GRID }],
      newDashboard: null,
    });
    expect(result.widgets[0]?.config).toEqual({ k: 1 });
    expect(result.dashboards[0]?.theme).toEqual({});
    expect(result.newDashboard).toBeNull();
  });

  it('rejects an unexpected restoration answer', async () => {
    await expect(repo.restore('g1', [], [])).rejects.toMatchObject({ kind: 'corrupt_data' });
  });

  it.each(['last_dashboard'])('maps the %s refusal', async (kind) => {
    vi.mocked(invoke).mockRejectedValueOnce({ kind });
    await expect(repo.trashDashboard('g', 'd')).rejects.toMatchObject({ kind });
  });
});

describe('TauriTrashRepository.purge', () => {
  it('sends the ids shown and returns how many were erased', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(2);
    await expect(new TauriTrashRepository(() => 'id').purge(['a', 'b'])).resolves.toBe(2);
    expect(invoke).toHaveBeenLastCalledWith('trash_purge', { groupIds: ['a', 'b'] });
  });

  it.each([
    ['busy', 'busy'],
    ['disk_full', 'storage'],
  ])('maps the %s failure', async (kind, mapped) => {
    vi.mocked(invoke).mockRejectedValueOnce({ kind });
    await expect(new TauriTrashRepository(() => 'id').purge(['a'])).rejects.toMatchObject({
      kind: mapped,
    });
  });
});
