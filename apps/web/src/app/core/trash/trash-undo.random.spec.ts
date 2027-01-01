import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  DASHBOARD_REPOSITORY,
  DataError,
  SETTINGS_REPOSITORY,
  WIDGET_INSTANCE_REPOSITORY,
  type GridRect,
} from '../../data';
import { TRASH_REPOSITORY } from '../../data/trash.tokens';
import { DashboardListStore } from '../dashboard/dashboard-list.store';
import { DashboardStore } from '../dashboard/dashboard.store';
import { provideAppI18n } from '../i18n';
import { FakeDashboardRepository } from '../testing/fake-dashboard.repository';
import { FakeSettingsRepository } from '../testing/fake-settings.repository';
import { FakeTrashRepository } from '../testing/fake-trash.repository';
import { FakeWidgetInstanceRepository } from '../testing/fake-widget-instance.repository';
import { fixtureDefinition } from '../testing/fixture-definitions';
import { nextFreePosition, rectsOverlap } from '../widgets/grid';
import { PendingWrites } from '../widgets/pending-writes';
import type { WidgetDefinition } from '../widgets/widget-definition';
import { provideWidget } from '../widgets/widget-registry';
import { TooManyOfTypeError, TrashRestoreFlow, type DashboardChoice } from './trash-restore-flow';
import { TrashService } from './trash.service';
import { UndoNotice, type DeletionNotice } from './undo-notice';

/** Seeded: a failure names its iteration and reproduces. */
let seed = 1;
const random = (n: number): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return Math.floor((seed / 0x7fffffff) * n) % n;
};
const pick = <T>(values: readonly T[]): T => values[random(values.length)] as T;

type Screen = Record<string, GridRect | 'aside'>;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const sorted = (screen: Screen) => Object.entries(screen).sort(([a], [b]) => a.localeCompare(b));

function overlaps(screen: Screen, fail: (what: string) => void): void {
  const rects = Object.values(screen).filter((r): r is GridRect => r !== 'aside');
  rects.forEach((a, i) =>
    rects.slice(i + 1).forEach((b) => {
      if (rectsOverlap(a, b)) fail('overlap');
    }),
  );
}

async function world() {
  const dashboards = new FakeDashboardRepository();
  const instances = new FakeWidgetInstanceRepository();
  const trash = new FakeTrashRepository(dashboards, instances);
  const home = await dashboards.create({ name: 'Accueil' });
  const work = await dashboards.create({ name: 'Pro' });
  const homeRow = { ...dashboards.items[0]! };
  const type = (name: string, min: number, maxInstances?: number) =>
    provideWidget(
      fixtureDefinition({
        type: name,
        ...(maxInstances === undefined ? {} : { maxInstances }),
        size: { min: { w: min, h: min }, default: { w: 4, h: 4 }, max: { w: 12, h: 8 } },
      }) as WidgetDefinition,
    );
  TestBed.configureTestingModule({
    providers: [
      provideAppI18n(),
      provideRouter([{ path: '**', children: [] }]),
      type('m1', 1),
      type('m2', 2),
      type('m4', 4),
      type('one', 2, 1),
      { provide: DASHBOARD_REPOSITORY, useValue: dashboards },
      { provide: WIDGET_INSTANCE_REPOSITORY, useValue: instances },
      { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
      { provide: TRASH_REPOSITORY, useValue: trash },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  await TestBed.inject(DashboardListStore).load('Accueil');
  const service = TestBed.inject(TrashService);
  const store = TestBed.inject(DashboardStore);
  const notices = TestBed.inject(UndoNotice);
  const flush = () => TestBed.inject(PendingWrites).flushAll();
  const screen = (): Screen =>
    Object.fromEntries([
      ...store.layout().placed,
      ...store.layout().unplaced.map((i): [string, 'aside'] => [i, 'aside']),
    ]);
  return {
    dashboards,
    instances,
    trash,
    home,
    work,
    homeRow,
    service,
    store,
    notices,
    flush,
    screen,
  };
}

const MODES = [
  'undo',
  'after a user move',
  'after a failure',
  'after a user move and a failure',
  'from the page to home',
  'from the page to a chosen dashboard',
] as const;
const ITERATIONS = 400;

describe('restorations on random dashboards', () => {
  it.each(MODES)('loses nothing and overlaps nothing: %s', async (mode) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const {
      dashboards,
      instances,
      trash,
      home,
      work,
      homeRow,
      service,
      store,
      notices,
      flush,
      screen,
    } = await world();
    const violations: string[] = [];
    let ran = 0;

    for (let iteration = 0; iteration < ITERATIONS; iteration++) {
      seed = iteration * 7919 + 17;
      random(9);
      store.close();
      instances.items.length = 0;
      // The home may have been trashed, and a dashboard created, by the previous grid.
      dashboards.items.splice(0, dashboards.items.length, { ...homeRow }, { ...work });
      notices.current.set(null);
      const step = pick([2, 4]);
      const fillWith = (dashboardId: string, count: number) => {
        for (let i = 0; i < count; i++) {
          const w = pick([step, 4, 4, 6, 8, 12]);
          const h = pick([step, 4, 4, 8]);
          const out = random(5) === 0;
          const x = Math.min(12 - w, step * random(12 / step));
          const y = out ? pick([8, 8, 9, 30]) : Math.min(8 - h, step * random(8 / step));
          instances.seed({
            dashboardId,
            widgetType: pick(['m1', 'm2', 'm4']),
            grid: { x, y, w, h },
            config: { label: 'x' },
            createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, random(1000))).toISOString(),
          });
        }
      };
      fillWith(home.id, 3 + random(6));
      let workBefore: Screen = {};
      if (mode === 'from the page to a chosen dashboard') {
        fillWith(work.id, random(8));
        await store.open(work.id, 'Pro');
        workBefore = screen();
        store.close();
      }
      await store.open(home.id, 'Accueil');
      const ids = store.instances().map((i) => i.id);
      const before = screen();
      const deleted = pick(store.instances());
      await service.trashWidget(deleted, 'w');
      const notice = notices.current() as Extract<DeletionNotice, { kind: 'widget' }>;
      const afterDeletion = screen();
      const fail = (what: string) => violations.push(`${iteration}: ${what}`);
      for (const [id, rect] of Object.entries(before)) {
        if (id !== deleted.id && rect !== 'aside' && !same(afterDeletion[id], rect)) {
          fail(`deleting moved ${id}`);
        }
      }
      const moved = new Set<string>();
      if (mode.startsWith('after a user move')) {
        const placed = [...store.layout().placed];
        if (placed.length) {
          const [id] = pick(placed);
          const previous = screen();
          const delta = pick([
            { dx: step },
            { dx: -step },
            { dy: step },
            { dy: -step },
            { dw: -1 },
            { dh: -1 },
          ]);
          if (store.nudge(id, delta)) {
            const next = screen();
            for (const other of Object.keys(next)) {
              if (!same(previous[other], next[other])) moved.add(other);
            }
          }
        }
      }
      await flush();
      const shown = screen();
      if (mode.startsWith('from the page')) {
        const chosen = mode === 'from the page to a chosen dashboard';
        // Its home gone, the widget needs another dashboard.
        if (chosen) await trash.trashDashboard(`group-home-${iteration}`, home.id);
        const ask = ({ options }: DashboardChoice) =>
          Promise.resolve(
            options.some((o) => o.id === work.id) ? { dashboardId: work.id } : ('new' as const),
          );
        const result = await TestBed.inject(TrashRestoreFlow).restore(notice.groupId, ask);
        const target = result?.widgets[0]?.dashboardId ?? '';
        const own = notice.grid;
        const min = { w: Number(notice.widgetType[1]), h: Number(notice.widgetType[1]) };
        const taken = Object.values(shown).filter((r): r is GridRect => r !== 'aside');
        if (!chosen && target !== home.id && nextFreePosition(taken, own, min) !== null) {
          fail('left a home with room');
        }
        await flush();
        store.close();
        await store.open(target, 'Pro');
        const after = screen();
        const kept = target === home.id ? shown : target === work.id ? workBefore : {};
        const expected = [...Object.keys(kept), deleted.id].sort();
        if (!same(Object.keys(after).sort(), expected)) fail('a widget is lost');
        for (const [id, rect] of Object.entries(kept)) {
          if (rect !== 'aside' && !same(after[id], rect)) fail(`${id} moved or left`);
        }
        overlaps(after, fail);
        store.close();
        await store.open(target, 'Pro');
        if (!same(sorted(screen()), sorted(after))) fail('another layout after reopening');
        ran++;
        continue;
      }
      if (mode.endsWith('failure')) {
        const rows = JSON.stringify(instances.items);
        trash.failNext(new DataError('busy', 'x'));
        if ((await service.undo(notice)) !== 'failed') fail('expected a failure');
        if (!same(sorted(screen()), sorted(shown))) fail('a failure changed the screen');
        if (JSON.stringify(instances.items) !== rows) fail('a failure changed the rows');
      }
      if ((await service.undo(notice)) !== null) {
        fail('undo refused');
        ran++;
        continue;
      }
      const after = screen();
      if (!same(Object.keys(after).sort(), [...ids].sort())) fail('a widget is lost');
      overlaps(after, fail);
      const borrowers = new Set(notice.borrowers.map((b) => b.id));
      for (const [id, rect] of Object.entries(shown)) {
        if (rect === 'aside' || same(after[id], rect)) continue;
        if (!borrowers.has(id)) fail(`${id} moved or left`);
        if (moved.has(id)) fail(`${id}, moved by the user, moved again`);
      }
      // Without any change in between, everything is as before the deletion.
      if (!mode.startsWith('after a user move') && !same(sorted(after), sorted(before))) {
        fail('not as before');
      }
      await flush();
      store.close();
      await store.open(home.id, 'Accueil');
      if (!same(sorted(screen()), sorted(after))) fail('another layout after reopening');
      ran++;
    }
    expect(ran).toBeGreaterThan(100);
    expect(violations).toEqual([]);
  });

  it('advises removals that are possible and that work', async () => {
    const { dashboards, instances, trash, home, work, service, store, flush, screen } =
      await world();
    const flow = TestBed.inject(TrashRestoreFlow);
    const ask = ({ options }: DashboardChoice) =>
      Promise.resolve(options[0] ? { dashboardId: options[0].id } : ('new' as const));
    const initial = dashboards.items.map((d) => ({ ...d }));
    const violations: string[] = [];
    let advised = 0;
    for (let iteration = 0; iteration < ITERATIONS * 5; iteration++) {
      seed = iteration * 7919 + 17;
      random(9);
      store.close();
      instances.items.length = 0;
      dashboards.items.splice(0, dashboards.items.length, ...initial.map((d) => ({ ...d })));
      for (const group of await trash.list()) await trash.purge([group.id]);
      const rect = (): GridRect => {
        const w = pick([2, 4, 6]);
        const h = pick([2, 4]);
        const y = random(4) === 0 ? 8 : 2 * random((8 - h) / 2 + 1);
        return { x: 2 * random((12 - w) / 2 + 1), y, w, h };
      };
      const add = (dashboardId: string, widgetType: string) =>
        instances.seed({ dashboardId, widgetType, grid: rect(), config: { label: 'x' } });
      const groups: string[] = [];
      for (const d of [home, work]) {
        const old = add(d.id, 'one');
        const group = `${iteration}-${d.name}`;
        await trash.trashWidget(group, old.id);
        groups.push(group);
        for (let i = 0; i < 3 + random(7); i++) add(d.id, pick(['m1', 'm2', 'm4']));
        add(d.id, 'one');
      }
      trash.gather(groups[0]!, groups[1]!);
      const attempt = () =>
        flow.restore(groups[0]!, ask).then(
          () => null,
          (e: unknown) => e,
        );
      const error = await attempt();
      if (!(error instanceof TooManyOfTypeError) || error.removals.length === 0) continue;
      advised++;
      for (const { dashboard } of error.removals) {
        const target = dashboards.items.find((d) => d.name === dashboard)!;
        await store.open(target.id, 'Accueil');
        const record = store.instances().find((i) => i.widgetType === 'one')!;
        if (screen()[record.id] === 'aside') violations.push(`${iteration}: not on screen`);
        await service.trashWidget(record, 'w');
        await flush();
      }
      if ((await attempt()) !== null) violations.push(`${iteration}: the advice does not work`);
    }
    expect(advised).toBeGreaterThan(50);
    expect(violations).toEqual([]);
  });
});
