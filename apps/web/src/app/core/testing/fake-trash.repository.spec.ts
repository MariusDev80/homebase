import { FakeDashboardRepository } from './fake-dashboard.repository';
import { FakeTrashRepository } from './fake-trash.repository';
import { FakeWidgetInstanceRepository } from './fake-widget-instance.repository';

async function setup() {
  const dashboards = new FakeDashboardRepository();
  const instances = new FakeWidgetInstanceRepository();
  const trash = new FakeTrashRepository(dashboards, instances);
  const home = await dashboards.create({ name: 'Home' });
  const widget = instances.seed({ dashboardId: home.id });
  return { dashboards, instances, trash, home, widget };
}

const GRID = { x: 0, y: 0, w: 1, h: 1 };

describe('FakeTrashRepository (refusals of data/trash.rs)', () => {
  it('refuses an absent element, the last dashboard and a full trash', async () => {
    const { trash, instances, home, widget } = await setup();
    await expect(trash.trashWidget('g', 'nope')).rejects.toMatchObject({ kind: 'not_found' });
    await expect(trash.trashDashboard('g', home.id)).rejects.toMatchObject({
      kind: 'last_dashboard',
    });
    for (let i = 0; i < 500; i++) {
      await trash.trashWidget(`g${i}`, instances.seed({ dashboardId: home.id }).id);
    }
    await expect(trash.trashWidget('more', widget.id)).rejects.toMatchObject({
      kind: 'trash_full',
    });
  });

  it('refuses a wrong placement, a hidden home and a detached widget without place', async () => {
    const { dashboards, trash, home, widget } = await setup();
    await dashboards.create({ name: 'Work' });
    await trash.trashWidget('g1', widget.id);
    await expect(
      trash.restore('g1', [{ widgetId: 'other', dashboardId: home.id, grid: GRID }]),
    ).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(
      trash.restore('g1', [{ widgetId: widget.id, dashboardId: 'gone', grid: GRID }]),
    ).rejects.toMatchObject({ kind: 'conflict' });
    await trash.trashDashboard('g2', home.id);
    await expect(trash.restore('g1', [])).rejects.toMatchObject({ kind: 'conflict' });
    await trash.restore('g2', []);
    trash.markDetached(widget.id);
    await expect(trash.restore('g1', [])).rejects.toMatchObject({ kind: 'conflict' });
    await expect(trash.restore('unknown', [])).rejects.toMatchObject({ kind: 'not_found' });
    expect(trash.size).toBe(1);
  });

  it('refuses the 201st widget of a dashboard', async () => {
    const { trash, instances, home, widget } = await setup();
    await trash.trashWidget('g1', widget.id);
    for (let i = 0; i < 200; i++) instances.seed({ dashboardId: home.id });
    await expect(trash.restore('g1', [])).rejects.toMatchObject({ kind: 'forbidden' });
    expect(trash.size).toBe(1);
  });
});
