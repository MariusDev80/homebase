import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import {
  DASHBOARD_REPOSITORY,
  DataError,
  SETTINGS_REPOSITORY,
  WIDGET_INSTANCE_REPOSITORY,
  type DataErrorKind,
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
import type { WidgetDefinition } from '../widgets/widget-definition';
import { provideWidget } from '../widgets/widget-registry';
import { TrashService } from './trash.service';
import { UndoNotice } from './undo-notice';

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
