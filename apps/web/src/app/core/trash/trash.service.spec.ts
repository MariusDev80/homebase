import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import {
  DASHBOARD_REPOSITORY,
  DataError,
  SETTINGS_REPOSITORY,
  WIDGET_INSTANCE_REPOSITORY,
  type DataErrorKind,
  type GridRect,
  type WidgetInstanceRecord,
} from '../../data';
import { TRASH_REPOSITORY } from '../../data/trash.tokens';
import { DashboardListStore } from '../dashboard/dashboard-list.store';
import { DashboardStore } from '../dashboard/dashboard.store';
import { provideAppI18n } from '../i18n';
import { AppLock } from '../lock/app-lock';
import { FakeDashboardRepository } from '../testing/fake-dashboard.repository';
import { FakeSettingsRepository } from '../testing/fake-settings.repository';
import { FakeTrashRepository } from '../testing/fake-trash.repository';
import { FakeWidgetInstanceRepository } from '../testing/fake-widget-instance.repository';
import { fixtureDefinition } from '../testing/fixture-definitions';
import { rectsOverlap } from '../widgets/grid';
import { PendingWrites } from '../widgets/pending-writes';
import type { WidgetDefinition } from '../widgets/widget-definition';
import { provideWidget } from '../widgets/widget-registry';
import { TrashService } from './trash.service';
import { UndoNotice, type DeletionNotice } from './undo-notice';

async function setup() {
  const dashboards = new FakeDashboardRepository();
  const instances = new FakeWidgetInstanceRepository();
  const trash = new FakeTrashRepository(dashboards, instances);
  const home = await dashboards.create({ name: 'Accueil' });
  const work = await dashboards.create({ name: 'Pro' });
  TestBed.configureTestingModule({
    providers: [
      provideAppI18n(),
      provideRouter([{ path: '**', children: [] }]),
      provideWidget(fixtureDefinition() as WidgetDefinition),
      provideWidget(
        fixtureDefinition({
          type: 'wide',
          size: { min: { w: 2, h: 2 }, default: { w: 4, h: 4 }, max: { w: 12, h: 8 } },
        }) as WidgetDefinition,
      ),
      { provide: DASHBOARD_REPOSITORY, useValue: dashboards },
      { provide: WIDGET_INSTANCE_REPOSITORY, useValue: instances },
      { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
      { provide: TRASH_REPOSITORY, useValue: trash },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const service = TestBed.inject(TrashService);
  const store = TestBed.inject(DashboardStore);
  const list = TestBed.inject(DashboardListStore);
  const notices = TestBed.inject(UndoNotice);
  const router = TestBed.inject(Router);
  const lock = TestBed.inject(AppLock);
  await list.load('Accueil');
  const seed = (y = 0): WidgetInstanceRecord =>
    instances.seed({
      dashboardId: home.id,
      widgetType: 'fixture',
      grid: { x: 0, y, w: 2, h: 2 },
      config: { label: 'x' },
    });
  /** The next read of the widgets sees the rows of now, and answers when released. */
  const holdNextRead = (): (() => void) => {
    const read = instances.listByDashboard.bind(instances);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(instances, 'listByDashboard').mockImplementationOnce(async (id) => {
      const rows = await read(id);
      await gate;
      return rows;
    });
    return release;
  };
  return {
    dashboards,
    instances,
    trash,
    service,
    store,
    list,
    notices,
    router,
    lock,
    home,
    work,
    seed,
    holdNextRead,
  };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('TrashService.trashDashboard', () => {
  it('treats a dashboard already gone as deleted, with nothing to undo', async () => {
    const { service, dashboards, list, notices, work } = await setup();
    dashboards.items.splice(
      dashboards.items.findIndex((d) => d.id === work.id),
      1,
    );
    await expect(service.trashDashboard(work)).resolves.toBe(true);
    expect(notices.current()).toBeNull();
    expect(notices.failure()).toBeNull();
    expect(list.dashboards().map((d) => d.id)).not.toContain(work.id);
  });

  it('forgets the dashboard when the list cannot be read again', async () => {
    const { service, dashboards, list, notices, lock, work, home } = await setup();
    dashboards.failNext(new DataError('busy', 'x'));
    await expect(service.trashDashboard(work)).resolves.toBe(true);
    expect(list.dashboards().map((d) => d.id)).toEqual([home.id]);
    expect(notices.current()).toMatchObject({ kind: 'dashboard', dashboardId: work.id });
    expect(lock.isLocked()).toBe(false);
  });

  it('neither locks nor deletes when the open dashboard cannot be left', async () => {
    const { service, store, router, lock, trash, notices, home } = await setup();
    await store.open(home.id, 'Accueil');
    vi.spyOn(router, 'navigate').mockResolvedValue(false);
    const locked = vi.spyOn(lock, 'lock');
    await expect(service.trashDashboard(home)).resolves.toBe(false);
    expect(locked).not.toHaveBeenCalled();
    expect(trash.size).toBe(0);
    expect(notices.failure()).toBe('dashboards.remove.error');
  });

  it('leaves the dashboard of the URL even while the store holds none', async () => {
    const { service, store, router, home, work } = await setup();
    await router.navigateByUrl(`/dashboards/${home.id}`);
    expect(store.dashboard()).toBeNull();
    const navigate = vi.spyOn(router, 'navigate');
    await service.trashDashboard(home);
    expect(navigate).toHaveBeenCalledWith(['/dashboards', work.id]);
  });

  it('does not navigate when another dashboard is shown', async () => {
    const { service, store, router, trash, home, work } = await setup();
    await store.open(home.id, 'Accueil');
    const navigate = vi.spyOn(router, 'navigate');
    await service.trashDashboard(work);
    expect(navigate).not.toHaveBeenCalled();
    expect(trash.size).toBe(1);
  });

  it.each<[DataErrorKind, string]>([
    ['last_dashboard', 'dashboards.remove.last'],
    ['busy', 'dashboards.remove.busy'],
    ['unavailable', 'dashboards.remove.unavailable'],
  ])('reports %s', async (kind, key) => {
    const { service, trash, notices, lock, work } = await setup();
    trash.failNext(new DataError(kind, 'x'));
    await expect(service.trashDashboard(work)).resolves.toBe(false);
    expect(notices.failure()).toBe(key);
    expect(lock.isLocked()).toBe(false);
  });
});

describe('TrashService.trashWidget', () => {
  it('drops a widget already gone, with nothing to undo', async () => {
    const { service, store, instances, notices, seed, home } = await setup();
    const record = seed();
    await store.open(home.id, 'Accueil');
    instances.items.splice(0, 1);
    await expect(service.trashWidget(record, 'Bonjour')).resolves.toBeUndefined();
    expect(store.instances()).toEqual([]);
    expect(notices.current()).toBeNull();
  });

  it('deletes and keeps the stored place when the shown one cannot be saved', async () => {
    const { service, store, instances, notices, trash, seed, home } = await setup();
    // Stored below the grid: shown elsewhere.
    const record = seed(30);
    await store.open(home.id, 'Accueil');
    instances.failNext(new DataError('busy', 'x'));
    await service.trashWidget(record, 'Bonjour');
    expect(trash.size).toBe(1);
    expect(notices.current()).toMatchObject({ grid: record.grid });
  });

  it.each(['trashed', 'already gone'])(
    'shows no ghost of a widget %s while its dashboard is read again',
    async (way) => {
      const { service, store, instances, trash, seed, holdNextRead, home } = await setup();
      const record = seed();
      await store.open(home.id, 'Accueil');
      let commit!: () => void;
      const gate = new Promise<void>((resolve) => (commit = resolve));
      const write = trash.trashWidget.bind(trash);
      const spy = vi.spyOn(trash, 'trashWidget').mockImplementation(async (group, id) => {
        await gate;
        if (way === 'already gone') {
          instances.items.splice(0, 1);
          throw new DataError('not_found', 'x');
        }
        await write(group, id);
      });
      const deletion = service.trashWidget(record, 'Bonjour');
      await vi.waitFor(() => expect(spy).toHaveBeenCalled());

      store.close();
      const release = holdNextRead();
      const reading = store.open(home.id, 'Accueil');
      await vi.waitFor(() => expect(instances.listByDashboard).toHaveBeenCalled());
      commit();
      // The deletion is over (or waiting) before the older read answers.
      await new Promise((resolve) => setTimeout(resolve));
      release();
      await Promise.all([deletion, reading]);
      expect(store.instances()).toEqual([]);
    },
  );
});

/** CA-26: undo on a full 12 x 8 grid, six widgets of 4 x 4. */
describe('TrashService.undo on a full dashboard', () => {
  const rect = (x: number, y: number, w = 4, h = 4): GridRect => ({ x, y, w, h });
  const OLDER = '2025-01-01T00:00:00.000Z';
  const NEWER = '2027-01-01T00:00:00.000Z';

  async function full() {
    const context = await setup();
    const { instances, store, notices, service, home, trash } = context;
    const put = (grid: GridRect, createdAt?: string): WidgetInstanceRecord =>
      instances.seed({
        dashboardId: home.id,
        widgetType: 'fixture',
        grid,
        config: { label: 'x' },
        ...(createdAt ? { createdAt } : {}),
      });
    const six = [0, 4, 8].flatMap((x) => [0, 4].map((y) => put(rect(x, y))));
    const [w, x] = six as [WidgetInstanceRecord, WidgetInstanceRecord];
    const open = () => store.open(home.id, 'Accueil');
    const reopen = async () => {
      await TestBed.inject(PendingWrites).flushAll();
      store.close();
      await open();
    };
    /** What is on screen: the rect of each widget, or 'aside'. */
    const screen = (): Record<string, GridRect | 'aside'> => {
      const { placed, unplaced } = store.layout();
      return Object.fromEntries([
        ...placed,
        ...unplaced.map((id): [string, 'aside'] => [id, 'aside']),
      ]);
    };
    const stored = (id: string) => instances.items.find((i) => i.id === id)?.grid;
    const remove = (record: WidgetInstanceRecord) =>
      service.trashWidget(store.instances().find((i) => i.id === record.id) ?? record, 'Bonjour');
    /** Undoes; checks that nobody is lost or overlaps, and that reopening changes nothing. */
    const undo = async (ids: readonly WidgetInstanceRecord[]) => {
      await expect(service.undo(notices.current() as DeletionNotice)).resolves.toBeNull();
      const shown = screen();
      expect(Object.keys(shown).sort()).toEqual(ids.map((i) => i.id).sort());
      expect(instances.items.map((i) => i.id).sort()).toEqual(ids.map((i) => i.id).sort());
      const rects = Object.values(shown).filter((r) => r !== 'aside');
      for (const [index, a] of rects.entries()) {
        for (const b of rects.slice(index + 1)) expect(rectsOverlap(a, b)).toBe(false);
      }
      await reopen();
      expect(screen()).toEqual(shown);
      expect(trash.size).toBe(0);
      return shown;
    };
    const untouched = (shown: Record<string, unknown>, records: WidgetInstanceRecord[]) => {
      for (const record of records) expect(shown[record.id]).toEqual(record.grid);
    };
    return { ...context, six, w, x, put, open, reopen, screen, stored, remove, undo, untouched };
  }

  it('takes the place back from a borrower stored elsewhere', async () => {
    const { six, w, put, open, remove, undo, untouched, screen, stored, store } = await full();
    const borrower = put(rect(4, 4));
    await open();
    await remove(w);
    expect(screen()[borrower.id]).toEqual(w.grid);
    const shown = await undo([...six, borrower]);
    untouched(shown, six);
    expect(shown[borrower.id]).toBe('aside');
    expect(stored(borrower.id)).toEqual(rect(4, 8));
    // "Move to a new dashboard" gives the parked widget a rect inside the grid.
    expect(store.unplacedItems()).toEqual([{ id: borrower.id, grid: rect(4, 4) }]);
  });

  it('takes the place back from a newer borrower stored exactly on it', async () => {
    const { six, w, put, open, remove, undo, untouched, screen } = await full();
    const borrower = put(rect(0, 0), NEWER);
    await open();
    await remove(w);
    expect(screen()[borrower.id]).toEqual(w.grid);
    const shown = await undo([...six, borrower]);
    untouched(shown, six);
    expect(shown[borrower.id]).toBe('aside');
  });

  it('leaves an older widget stored on the same rect where it is shown', async () => {
    // The older one owns the rect: the deleted one had no room, and comes back without.
    const { six, w, put, open, remove, undo, untouched, screen } = await full();
    const older = put(rect(0, 0), OLDER);
    await open();
    expect(screen()[w.id]).toBe('aside');
    await remove(w);
    const shown = await undo([...six, older]);
    expect(shown[older.id]).toEqual(rect(0, 0));
    expect(shown[w.id]).toBe('aside');
    untouched(shown, six.slice(1));
  });

  it.each([
    ['older', OLDER],
    ['newer', NEWER],
  ])('takes it back from an %s borrower saved by another change', async (_age, createdAt) => {
    const { six, w, x, put, open, remove, undo, untouched, screen, stored, store } = await full();
    const borrower = put(rect(5, 4), createdAt);
    await open();
    await remove(w);
    const resized = rect(0, 4, 4, 3);
    await store.changeLayout([{ id: x.id, grid: resized }]);
    expect(stored(borrower.id)).toEqual(w.grid);
    const shown = await undo([...six, borrower]);
    expect(shown[w.id]).toEqual(w.grid);
    expect(shown[x.id]).toEqual(resized);
    untouched(shown, six.slice(2));
    expect(screen()[borrower.id]).not.toEqual(w.grid);
  });

  it('leaves a widget the user put there, and takes free room elsewhere', async () => {
    const { six, w, x, open, remove, undo, untouched, store } = await full();
    await open();
    await remove(w);
    await store.changeLayout([{ id: x.id, grid: w.grid }]);
    const shown = await undo(six);
    expect(shown[x.id]).toEqual(w.grid);
    expect(shown[w.id]).toEqual(x.grid);
    untouched(shown, six.slice(2));
  });

  it('brings the widget back without room when the user filled its place', async () => {
    const { six, w, put, open, reopen, remove, undo, untouched, stored } = await full();
    await open();
    await remove(w);
    const added = put(w.grid);
    await reopen();
    const shown = await undo([...six, added]);
    expect(shown[w.id]).toBe('aside');
    expect(stored(w.id)).toEqual(rect(0, 8));
    untouched(shown, [...six.slice(1), added]);
  });

  it('leaves a borrower that the user has moved onto the place', async () => {
    const { six, w, put, open, remove, undo, untouched, screen, store } = await full();
    const borrower = put(rect(4, 4));
    await open();
    await remove(w);
    const moved = rect(1, 1, 2, 2);
    await store.changeLayout([{ id: borrower.id, grid: moved }]);
    expect(screen()[borrower.id]).toEqual(moved);
    const shown = await undo([...six, borrower]);
    expect(shown[borrower.id]).toEqual(moved);
    expect(shown[w.id]).not.toBe('aside');
    untouched(shown, six.slice(1));
  });

  it('undoes the deletion of a widget that had no room', async () => {
    const { six, put, open, remove, undo, untouched, screen } = await full();
    const extra = put(rect(4, 4));
    await open();
    expect(screen()[extra.id]).toBe('aside');
    await remove(extra);
    const shown = await undo([...six, extra]);
    expect(shown[extra.id]).toBe('aside');
    untouched(shown, six);
  });

  it('shows the same widgets when the restoration fails after the borrower was parked', async () => {
    const { w, put, open, remove, screen, service, notices, trash, store } = await full();
    const borrower = put(rect(4, 4));
    await open();
    await remove(w);
    const before = screen();
    trash.failNext(new DataError('busy', 'x'));
    await expect(service.undo(notices.current() as DeletionNotice)).resolves.toBe('failed');
    expect(screen()).toEqual(before);
    expect(store.instances().map((i) => i.id)).toContain(borrower.id);
  });
});

describe('TrashService: widgets without room never take a place', () => {
  const rect = (x: number, y: number, w = 4, h = 4): GridRect => ({ x, y, w, h });

  async function board(cells: readonly (readonly [string, GridRect])[]) {
    const context = await setup();
    const { instances, store, service, notices, home } = context;
    cells.forEach(([id, grid], index) =>
      instances.seed({
        id,
        dashboardId: home.id,
        widgetType: 'wide',
        grid,
        config: { label: 'x' },
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      }),
    );
    await store.open(home.id, 'Accueil');
    const flush = () => TestBed.inject(PendingWrites).flushAll();
    const screen = (): Record<string, GridRect | 'aside'> =>
      Object.fromEntries([
        ...store.layout().placed,
        ...store.layout().unplaced.map((i): [string, 'aside'] => [i, 'aside']),
      ]);
    const remove = async (id: string) => {
      await service.trashWidget(
        store.instances().find((i) => i.id === id)!,
        id,
      );
      await flush();
    };
    const undo = () => service.undo(notices.current() as DeletionNotice);
    const reopened = async () => {
      await flush();
      store.close();
      await store.open(home.id, 'Accueil');
      return screen();
    };
    return { ...context, screen, remove, undo, reopened, flush };
  }

  const SIX: readonly (readonly [string, GridRect])[] = [
    ['W', rect(0, 0)],
    ['X', rect(4, 0)],
    ['A', rect(8, 0)],
    ['B', rect(0, 4)],
    ['C', rect(4, 4)],
    ['D', rect(8, 4)],
  ];

  it('keeps the visible neighbours when a widget is deleted, then gives all back', async () => {
    const c = await board([...SIX, ['U', rect(0, 0, 8, 4)]]);
    const before = c.screen();
    await c.remove('W');
    expect(c.screen()['X']).toEqual(rect(4, 0));
    const deleted = c.screen();
    expect(await c.reopened()).toEqual(deleted);
    await expect(c.undo()).resolves.toBeNull();
    expect(c.screen()).toEqual(before);
    expect(await c.reopened()).toEqual(before);
  });

  it('keeps a widget shown since the deletion of one without room', async () => {
    const c = await board([
      ['P', rect(0, 0)],
      ...SIX.slice(1),
      ['U1', rect(0, 8)],
      ['U2', rect(4, 8)],
    ]);
    await c.remove('U1');
    c.store.nudge('P', { dw: -2 });
    await c.flush();
    const shown = c.screen()['U2'];
    expect(shown).not.toBe('aside');
    await expect(c.undo()).resolves.toBeNull();
    expect(c.screen()['U2']).toEqual(shown);
    expect(c.screen()['U1']).toBe('aside');
    const after = c.screen();
    expect(await c.reopened()).toEqual(after);
  });

  it('writes nothing apart when the undo of a changed dashboard fails', async () => {
    const c = await board([
      ['P', rect(0, 0)],
      ...SIX.slice(1),
      ['U1', rect(0, 8)],
      ['U2', rect(4, 8)],
    ]);
    await c.remove('U1');
    // U2 shows in the freed columns without being stored there: the undo has rects to write.
    c.store.nudge('P', { dw: -2 });
    await c.flush();
    const shown = c.screen();
    const rows = JSON.stringify(c.instances.items);
    c.trash.failNext(new DataError('busy', 'x'));
    await expect(c.undo()).resolves.toBe('failed');
    expect(JSON.stringify(c.instances.items)).toBe(rows);
    expect(c.screen()).toEqual(shown);
  });

  it('changes nothing when the undo fails, and a second try is a first success', async () => {
    const c = await board([
      ['W', rect(0, 0, 4, 8)],
      ['X', rect(4, 0, 8, 8)],
      ['B', rect(0, 0)],
    ]);
    const before = c.screen();
    await c.remove('W');
    const deleted = c.screen();
    const stored = () => JSON.stringify(c.instances.items);
    const rows = stored();
    c.trash.failNext(new DataError('busy', 'x'));
    await expect(c.undo()).resolves.toBe('failed');
    expect(c.screen()).toEqual(deleted);
    expect(stored()).toBe(rows);
    await expect(c.undo()).resolves.toBeNull();
    expect(c.screen()).toEqual(before);
    expect(await c.reopened()).toEqual(before);
  });
});

describe('TrashService.restore', () => {
  it('waits for a dashboard being opened, so that its older read does not hide it', async () => {
    const { service, store, instances, notices, seed, holdNextRead, home } = await setup();
    const record = seed();
    await store.open(home.id, 'Accueil');
    await service.trashWidget(record, 'Bonjour');
    const groupId = notices.current()?.groupId as string;

    store.close();
    const release = holdNextRead();
    const reading = store.open(home.id, 'Accueil');
    await vi.waitFor(() => expect(instances.listByDashboard).toHaveBeenCalled());
    const restoring = service.restore(groupId);
    await new Promise((resolve) => setTimeout(resolve));
    release();
    await Promise.all([restoring, reading]);
    expect(store.instances().map((i) => i.id)).toEqual([record.id]);
  });
});
