import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  DASHBOARD_REPOSITORY,
  DataError,
  SETTINGS_REPOSITORY,
  WIDGET_INSTANCE_REPOSITORY,
  type Dashboard,
  type DataErrorKind,
  type GridRect,
  type WidgetInstanceRecord,
} from '../../data';
import type { TrashGroup } from '../../data/trash';
import { TRASH_REPOSITORY } from '../../data/trash.tokens';
import { provideAppI18n } from '../../core/i18n';
import { AppLock } from '../../core/lock/app-lock';
import { FakeDashboardRepository } from '../../core/testing/fake-dashboard.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { FakeTrashRepository } from '../../core/testing/fake-trash.repository';
import { FakeWidgetInstanceRepository } from '../../core/testing/fake-widget-instance.repository';
import { fixtureDefinition } from '../../core/testing/fixture-definitions';
import { UndoNotice } from '../../core/trash/undo-notice';
import { PendingWrites } from '../../core/widgets/pending-writes';
import type { WidgetDefinition } from '../../core/widgets/widget-definition';
import { provideWidget } from '../../core/widgets/widget-registry';
import { TrashSettingsComponent } from './trash-settings.component';

const rect = (x: number, y: number, w = 4, h = 4): GridRect => ({ x, y, w, h });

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
      provideWidget(fixtureDefinition({ type: 'single', maxInstances: 1 }) as WidgetDefinition),
      { provide: DASHBOARD_REPOSITORY, useValue: dashboards },
      { provide: WIDGET_INSTANCE_REPOSITORY, useValue: instances },
      { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
      { provide: TRASH_REPOSITORY, useValue: trash },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;

  const seed = (grid: GridRect, dashboard: Dashboard = home, type = 'fixture') =>
    instances.seed({ dashboardId: dashboard.id, widgetType: type, grid, config: { label: 'x' } });
  /** Six 4 x 4 widgets: the dashboard is full. */
  const fill = (dashboard: Dashboard) =>
    [0, 4, 8].flatMap((x) => [0, 4].map((y) => seed(rect(x, y), dashboard)));
  let group = 0;
  const bin = async (record: WidgetInstanceRecord): Promise<string> => {
    const id = `group-${++group}`;
    await trash.trashWidget(id, record.id);
    return id;
  };

  const render = async () => {
    const fixture = TestBed.createComponent(TrashSettingsComponent);
    const el = fixture.nativeElement as HTMLElement;
    document.body.appendChild(el);
    const settle = async () => {
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve));
      TestBed.tick();
      await fixture.whenStable();
    };
    await settle();
    const all = (id: string) =>
      Array.from(document.body.querySelectorAll<HTMLButtonElement>(`[data-testid="${id}"]`));
    const q = (id: string) => all(id)[0] ?? null;
    const click = async (id: string, index = 0) => {
      const target = all(id)[index];
      expect(target).toBeDefined();
      target?.focus();
      target?.click();
      await settle();
    };
    return { fixture, el, settle, all, q, click };
  };
  const stored = (id: string) => instances.items.find((i) => i.id === id);
  return { dashboards, instances, trash, home, work, seed, fill, bin, render, stored };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('TrashSettingsComponent list', () => {
  it('says the trash is empty', async () => {
    const { render } = await setup();
    const { q } = await render();
    expect(q('trash-empty')?.textContent).toContain('La corbeille est vide.');
    expect(q('trash-purge-all')).toBeNull();
  });

  it('describes a widget, a dashboard and an unknown type', async () => {
    const { render, seed, bin, trash, work, home } = await setup();
    await bin(seed(rect(0, 0), home, 'gone-type'));
    seed(rect(0, 0), work);
    await trash.trashDashboard('group-work', work.id);
    const { all } = await render();
    const rows = all('trash-row').map((row) => row.textContent?.replace(/\s+/g, ' ') ?? '');
    expect(rows[0]).toContain('Pro');
    expect(rows[0]).toContain('1 widget(s)');
    expect(rows[1]).toContain('Widget inconnu (gone-type)');
    expect(rows[1]).toContain("Tableau d'origine : Accueil");
    expect(rows[1]).toContain('Supprimé le');
    expect(rows[1]).toContain('Effacé');
    expect(all('trash-restore')).toHaveLength(2);
  });

  it('shows stored texts as text', async () => {
    const { render, trash } = await setup();
    const group: TrashGroup = {
      id: 'g',
      origin: 'widget',
      deletedAt: '2026-01-01T00:00:00.000Z',
      purgeAfter: '2026-01-31T00:00:00.000Z',
      dashboards: [],
      widgets: [
        {
          id: 'w',
          widgetType: 'fixture',
          grid: rect(0, 0),
          home: { dashboardId: 'd', name: '<img src=x>', visible: true },
          label: '<b>note</b>',
          todoCount: 3,
        },
      ],
    };
    vi.spyOn(trash, 'list').mockResolvedValue([group]);
    const { el, q } = await render();
    expect(el.querySelector('img, b')).toBeNull();
    expect(q('trash-row')?.textContent).toContain('<b>note</b>');
    expect(q('trash-row')?.textContent).toContain('3 tâche(s)');
  });

  it('shows the failure to read, then retries', async () => {
    const { render, trash } = await setup();
    const list = vi.spyOn(trash, 'list').mockRejectedValue(new DataError('unknown', 'x'));
    const { q } = await render();
    expect(q('trash-load-error')?.textContent).toContain('Impossible de lire la corbeille.');
    list.mockRestore();
    q('trash-load-error')?.querySelector('button')?.click();
    await vi.waitFor(() => expect(q('trash-empty')).not.toBeNull());
  });
});

describe('TrashSettingsComponent restore', () => {
  it('brings a widget back as it was, with a link to its dashboard (CA-2)', async () => {
    const { render, seed, bin, stored, home, trash } = await setup();
    const record = seed(rect(4, 0));
    const group = await bin(record);
    TestBed.inject(UndoNotice).current.set({
      kind: 'dashboard',
      groupId: group,
      name: 'x',
      dashboardId: 'x',
    });
    const { q, click } = await render();
    await click('trash-restore');
    expect(stored(record.id)).toEqual(record);
    expect(trash.size).toBe(0);
    expect(TestBed.inject(UndoNotice).current()).toBeNull();
    expect(q('trash-open')?.getAttribute('href')).toBe(`/dashboards/${home.id}`);
    expect(q('trash-empty')).not.toBeNull();
    expect(document.activeElement?.id).toBe('trash-heading');
  });

  it('brings a dashboard back with its widgets, and links to it', async () => {
    const { render, seed, stored, trash, work } = await setup();
    const record = seed(rect(0, 0), work);
    await trash.trashDashboard('group-work', work.id);
    const { q, click } = await render();
    await click('trash-restore');
    expect(stored(record.id)).toEqual(record);
    expect(q('trash-open')?.getAttribute('href')).toBe(`/dashboards/${work.id}`);
  });

  it('takes the first free area of its dashboard', async () => {
    const { render, seed, bin, stored } = await setup();
    const record = seed(rect(0, 0));
    await bin(record);
    seed(rect(0, 0));
    const { q, click } = await render();
    await click('trash-restore');
    expect(q('trash-chooser-cancel')).toBeNull();
    expect(stored(record.id)?.grid).toEqual(rect(4, 0));
  });

  it.each(['full', 'trashed', 'erased', 'limit of instances'])(
    'asks for a dashboard when the original one is %s (CA-11, CA-22)',
    async (reason) => {
      const { render, seed, fill, bin, stored, trash, home, work } = await setup();
      const type = reason === 'limit of instances' ? 'single' : 'fixture';
      const record = seed(rect(0, 0), home, type);
      const group = await bin(record);
      if (reason === 'full') fill(home);
      if (reason === 'trashed') await trash.trashDashboard('group-home', home.id);
      if (reason === 'erased') trash.markDetached(record.id);
      if (reason === 'limit of instances') seed(rect(5, 5), home, 'single');
      const { q, all, click } = await render();
      const index = all('trash-row').findIndex((r) => r.dataset['groupId'] === group);
      if (reason === 'erased') expect(q('trash-home')).toBeNull();

      await click('trash-restore', index);
      expect(document.activeElement).toBe(q('trash-chooser-cancel'));
      // An erased home is unknown: the first dashboard is a choice like any other.
      const names = reason === 'erased' ? ['Accueil', 'Pro'] : ['Pro'];
      expect(all('trash-chooser-option').map((o) => o.textContent?.trim())).toEqual(names);
      expect(q('trash-chooser-new')).not.toBeNull();
      const size = trash.size;
      await click('trash-chooser-cancel');
      expect(trash.size).toBe(size);
      expect(stored(record.id)).toBeUndefined();
      expect(document.activeElement).toBe(all('trash-restore')[index]);

      await click('trash-restore', index);
      await click('trash-chooser-option', names.length - 1);
      expect(stored(record.id)).toMatchObject({ dashboardId: work.id, grid: rect(0, 0) });
    },
  );

  it('creates a new dashboard when asked', async () => {
    const { render, seed, fill, bin, stored, dashboards, home } = await setup();
    const record = seed(rect(0, 0));
    await bin(record);
    fill(home);
    const { click } = await render();
    await click('trash-restore');
    await click('trash-chooser-new');
    const created = dashboards.items.find((d) => d.name === 'Nouveau tableau');
    expect(stored(record.id)).toMatchObject({ dashboardId: created?.id, grid: rect(0, 0) });
  });

  it('asks once for a whole group, and parks what the chosen dashboard cannot take', async () => {
    const { render, seed, fill, stored, trash, instances, home, work } = await setup();
    const first = seed(rect(0, 0));
    const second = seed(rect(4, 0));
    const group: TrashGroup = {
      id: 'import',
      origin: 'import',
      deletedAt: '2026-01-01T00:00:00.000Z',
      purgeAfter: '2026-01-31T00:00:00.000Z',
      dashboards: [],
      widgets: [first, second].map((w) => ({
        id: w.id,
        widgetType: w.widgetType,
        grid: w.grid,
        home: { dashboardId: home.id, name: home.name, visible: true },
        label: null,
        todoCount: null,
      })),
    };
    instances.items.length = 0;
    fill(home);
    // One 4 x 4 area left on the other dashboard.
    fill(work)
      .slice(5)
      .forEach((w) => instances.items.splice(instances.items.indexOf(w), 1));
    vi.spyOn(trash, 'list').mockResolvedValue([group]);
    const restore = vi.spyOn(trash, 'restore').mockResolvedValue({
      dashboards: [],
      widgets: [],
      newDashboard: null,
    });
    const { q, click } = await render();
    await click('trash-restore');
    await click('trash-chooser-option');
    expect(q('trash-chooser-cancel')).toBeNull();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(restore.mock.calls[0]?.[1]).toEqual([
      { widgetId: first.id, dashboardId: work.id, grid: rect(8, 4) },
      { widgetId: second.id, dashboardId: work.id, grid: rect(4, 8) },
    ]);
    expect(stored(first.id)).toBeUndefined();
  });

  it.each<[DataErrorKind, string]>([
    ['forbidden', 'une limite de tableaux ou de widgets serait dépassée'],
    ['not_found', "n'est plus dans la corbeille"],
    ['unknown', 'Impossible de restaurer cet élément.'],
  ])('says why the restoration is refused: %s (CA-23)', async (kind, text) => {
    const { render, seed, bin, trash } = await setup();
    await bin(seed(rect(0, 0)));
    vi.spyOn(trash, 'restore').mockRejectedValue(new DataError(kind, 'x'));
    const { q, all, click } = await render();
    await click('trash-restore');
    expect(q('trash-error')?.textContent).toContain(text);
    expect(all('trash-row')).toHaveLength(1);
  });
});

describe('TrashSettingsComponent erasure', () => {
  it('asks first, focus on "Annuler", and Escape cancels (CA-15)', async () => {
    const { render, seed, bin, trash } = await setup();
    await bin(seed(rect(0, 0)));
    const purge = vi.spyOn(trash, 'purge');
    const { q, click, settle } = await render();
    await click('trash-purge');
    expect(document.activeElement).toBe(q('trash-confirm-cancel'));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(q('trash-confirm-cancel')).toBeNull();
    expect(document.activeElement).toBe(q('trash-purge'));
    expect(purge).not.toHaveBeenCalled();
  });

  it('erases one group under the lock after saving, and focuses the next row', async () => {
    const { render, seed, bin, trash } = await setup();
    const older = await bin(seed(rect(0, 0)));
    await bin(seed(rect(4, 0)));
    const newest = await bin(seed(rect(8, 0)));
    const calls: string[] = [];
    TestBed.inject(PendingWrites).register(async () => {
      calls.push(`flush ${String(TestBed.inject(AppLock).locked())}`);
    });
    const purge = vi.spyOn(trash, 'purge');
    TestBed.inject(UndoNotice).current.set({
      kind: 'dashboard',
      groupId: newest,
      name: 'x',
      dashboardId: 'x',
    });
    const { all, click } = await render();
    await click('trash-purge', 1);
    await click('trash-confirm-ok');
    expect(purge).toHaveBeenCalledWith(['group-2']);
    expect(calls).toEqual(['flush delete']);
    expect(all('trash-row').map((r) => r.dataset['groupId'])).toEqual([newest, older]);
    expect(document.activeElement).toBe(all('trash-restore')[1]);
    // Another group: the pending undo stays.
    expect(TestBed.inject(UndoNotice).current()).not.toBeNull();
    await click('trash-purge', 0);
    await click('trash-confirm-ok');
    expect(TestBed.inject(UndoNotice).current()).toBeNull();
    expect(TestBed.inject(AppLock).isLocked()).toBe(false);
  });

  it('empties exactly what was shown', async () => {
    const { render, seed, bin, trash } = await setup();
    const a = await bin(seed(rect(0, 0)));
    const b = await bin(seed(rect(4, 0)));
    const purge = vi.spyOn(trash, 'purge');
    const { q, click } = await render();
    await click('trash-purge-all');
    // Trashed after the question: not erased.
    await bin(seed(rect(8, 0)));
    await click('trash-confirm-ok');
    expect(purge).toHaveBeenCalledWith([b, a]);
    expect(trash.size).toBe(1);
    expect(q('trash-row')).not.toBeNull();
  });

  it.each<[DataErrorKind, string]>([
    ['busy', 'Une autre opération de sauvegarde est en cours'],
    ['storage', 'Espace disque insuffisant'],
    ['unknown', 'La suppression définitive a échoué'],
  ])('keeps everything when the erasure fails: %s (CA-24)', async (kind, text) => {
    const { render, seed, bin, trash } = await setup();
    await bin(seed(rect(0, 0)));
    vi.spyOn(trash, 'purge').mockRejectedValue(new DataError(kind, 'x'));
    const { q, all, click } = await render();
    await click('trash-purge');
    await click('trash-confirm-ok');
    expect(q('trash-error')?.textContent).toContain(text);
    expect(q('trash-error')?.textContent).toContain("Rien n'a été effacé");
    expect(all('trash-row')).toHaveLength(1);
    expect(TestBed.inject(AppLock).isLocked()).toBe(false);
  });
});

describe('TrashSettingsComponent groups', () => {
  /** An import group holding the given widgets. */
  const together = async (
    trash: FakeTrashRepository,
    bin: (record: WidgetInstanceRecord) => Promise<string>,
    records: readonly WidgetInstanceRecord[],
  ): Promise<void> => {
    const [first, ...others] = [await bin(records[0]!), await bin(records[1]!)];
    trash.gather(first!, ...others);
  };

  it('keeps a widget the dashboard shows by itself when a group is sent there', async () => {
    const { render, seed, bin, trash, work, stored } = await setup();
    const at = (x: number, y: number) => seed(rect(x, y), work);
    at(0, 0);
    at(0, 4);
    at(4, 0);
    at(4, 4);
    // Stored on another one: shown by itself in the first free area.
    const shown = at(0, 0);
    const records = [seed(rect(0, 0)), seed(rect(4, 0))];
    await together(trash, bin, records);
    for (const x of [0, 4, 8]) for (const y of [0, 4]) seed(rect(x, y));
    const { click } = await render();
    await click('trash-restore');
    await click('trash-chooser-option');
    expect(stored(shown.id)?.grid).toEqual(rect(8, 0));
    expect(stored(records[0]!.id)?.grid).toEqual(rect(8, 4));
    expect(stored(records[1]!.id)?.grid.y).toBe(8);
  });

  const clean = (element: HTMLElement | null) =>
    element?.textContent?.replace(/[\u2068\u2069]/g, '').trim() ?? '';
  const HEAD =
    "Ce groupe contient plusieurs widgets « Bonjour », et un tableau n'en accepte qu'un.";

  it.each<[string, number, string]>([
    [
      'one',
      1,
      "Retirez d'abord le « Bonjour » affiché sur « Accueil » : il ira dans la corbeille.",
    ],
    [
      'several',
      2,
      "Retirez d'abord le « Bonjour » affiché sur « Accueil » et le « Bonjour » affiché sur « Pro » : ils iront dans la corbeille.",
    ],
  ])(
    'refuses a group of too many, keeps it intact, and the advice works: %s',
    async (_case, size, advice) => {
      const { render, seed, bin, trash, instances, dashboards, home, work } = await setup();
      // Three of them need two removals; two of them need one.
      const third = size === 2 ? await dashboards.create({ name: 'Jeux' }) : null;
      const homes = [home, work, ...(third ? [third] : [])];
      const ids: string[] = [];
      for (const d of homes) ids.push(await bin(seed(rect(0, 0), d, 'single')));
      trash.gather(ids[0]!, ...ids.slice(1));
      const current = homes.map((d) => seed(rect(4, 0), d, 'single'));
      const content = JSON.stringify(await trash.list());
      const rows = JSON.stringify(instances.items);

      const { q, all, click } = await render();
      await click('trash-restore');
      expect(q('trash-chooser-cancel')).toBeNull();
      const text = clean(q('trash-error'));
      expect(text).toBe(`${HEAD} ${advice} Puis restaurez de nouveau ce groupe.`);
      expect(text).not.toMatch(/définitivement|[Ss]upprim/);
      expect(JSON.stringify(await trash.list())).toBe(content);
      expect(JSON.stringify(instances.items)).toBe(rows);

      // Follow the advice, to the letter.
      for (const record of current.slice(0, size)) await bin(record);
      const index = all('trash-row').findIndex((r) => r.dataset['groupId'] === ids[0]);
      await click('trash-restore', index);
      expect(q('trash-error')).toBeNull();
      // One may still be asked about: a new dashboard takes it when no other can.
      if (q('trash-chooser-cancel')) {
        await click(q('trash-chooser-option') ? 'trash-chooser-option' : 'trash-chooser-new');
      }
      expect(trash.size).toBe(size);
    },
  );

  it('gives no advice when no removal would help', async () => {
    const { render, seed, bin, trash, instances, dashboards, work } = await setup();
    const old = await dashboards.create({ name: 'Ancien' });
    const ids = [
      await bin(seed(rect(0, 0), old, 'single')),
      await bin(seed(rect(4, 0), old, 'single')),
    ];
    trash.gather(ids[0]!, ids[1]!);
    await trash.trashDashboard('group-old', old.id);
    seed(rect(4, 0), work, 'single');
    const rows = JSON.stringify(instances.items);
    const content = JSON.stringify(await trash.list());
    const { q, all, click } = await render();
    const index = all('trash-row').findIndex((r) => r.dataset['groupId'] === ids[0]);
    await click('trash-restore', index);
    expect(q('trash-chooser-cancel')).toBeNull();
    expect(clean(q('trash-error'))).toBe(
      `${HEAD} Aucun tableau ne peut les recevoir ensemble pour le moment : le groupe reste dans la corbeille.`,
    );
    expect(JSON.stringify(await trash.list())).toBe(content);
    expect(JSON.stringify(instances.items)).toBe(rows);
  });

  it('does not advise to remove a widget that is not on screen', async () => {
    const { render, seed, bin, trash, home, work } = await setup();
    const ids = [
      await bin(seed(rect(0, 0), home, 'single')),
      await bin(seed(rect(0, 0), work, 'single')),
    ];
    trash.gather(ids[0]!, ids[1]!);
    for (const d of [home, work]) {
      // Six 4 x 4 widgets fill the grid: the last one has no room.
      for (const x of [0, 4, 8]) for (const y of [0, 4]) seed(rect(x, y, 4, 4), d);
      seed(rect(0, 8, 4, 4), d, 'single');
    }
    const { q, click } = await render();
    await click('trash-restore');
    expect(clean(q('trash-error'))).toContain('Aucun tableau ne peut les recevoir ensemble');
    expect(clean(q('trash-error'))).not.toContain('Retirez');
  });

  it('shows what an import replaced', async () => {
    const { render, seed, bin, trash } = await setup();
    await together(trash, bin, [seed(rect(0, 0)), seed(rect(4, 0))]);
    const [group] = await trash.list();
    vi.spyOn(trash, 'list').mockResolvedValue([{ ...group!, origin: 'import' }]);
    const { q } = await render();
    expect(q('trash-name')?.textContent).toContain('Éléments remplacés par un import');
    const content = q('trash-row')?.textContent?.replace(/[\u2068\u2069]/g, '') ?? '';
    expect(content).toContain('0 tableau(x)');
    expect(content).toContain('2 widget(s)');
    expect(content).toContain('Bonjour');
  });

  it('does not ask about a widget whose dashboard comes back with the group', async () => {
    const { render, trash } = await setup();
    const group: TrashGroup = {
      id: 'g',
      origin: 'import',
      deletedAt: '2026-01-01T00:00:00.000Z',
      purgeAfter: '2026-01-31T00:00:00.000Z',
      dashboards: [{ id: 'back', name: 'Ancien', icon: 'home', widgetCount: 0 }],
      widgets: [
        {
          id: 'w',
          widgetType: 'fixture',
          grid: rect(0, 0),
          home: { dashboardId: 'back', name: 'Ancien', visible: false },
          label: null,
          todoCount: null,
        },
      ],
    };
    vi.spyOn(trash, 'list').mockResolvedValue([group]);
    const restore = vi
      .spyOn(trash, 'restore')
      .mockResolvedValue({ dashboards: [], widgets: [], newDashboard: null });
    const { q, click } = await render();
    await click('trash-restore');
    expect(q('trash-chooser-cancel')).toBeNull();
    expect(restore.mock.calls[0]?.slice(0, 3)).toEqual(['g', [], []]);
  });

  it('offers no new dashboard at 100, and no dashboard holding 200 widgets', async () => {
    const { render, seed, fill, bin, dashboards, instances, home, work } = await setup();
    const record = seed(rect(0, 0));
    await bin(record);
    fill(home);
    for (let i = 0; i < 200; i++) seed(rect(0, 8), work);
    for (let i = 0; i < 98; i++) await dashboards.create({ name: `T${i}` });
    expect(instances.items.length).toBe(206);
    const { q, all, click } = await render();
    await click('trash-restore');
    expect(q('trash-chooser-cancel')).not.toBeNull();
    expect(q('trash-chooser-new')).toBeNull();
    const names = all('trash-chooser-option').map((o) => o.textContent?.trim());
    expect(names).toHaveLength(98);
    expect(names).not.toContain('Pro');
    expect(names).not.toContain('Accueil');
  });

  it('bounds a stored size to its type before looking for room', async () => {
    const { render, seed, bin, stored } = await setup();
    const record = seed(rect(0, 0, 8, 8), undefined, 'fixture');
    await bin(record);
    seed(rect(4, 0));
    const { click } = await render();
    await click('trash-restore');
    expect(stored(record.id)?.grid).toEqual(rect(0, 0, 4, 4));
  });

  it('says where the widget went when not back where it was', async () => {
    const { render, seed, fill, bin, home } = await setup();
    await bin(seed(rect(0, 0)));
    fill(home);
    const { q, click } = await render();
    await click('trash-restore');
    await click('trash-chooser-option');
    const text = q('trash-restored')?.textContent?.replace(/[\u2068\u2069]/g, '') ?? '';
    expect(text).toContain('Widget remis sur « Pro ».');
  });
});

describe('TrashSettingsComponent focus', () => {
  it('gives the focus to the previous row, then to the heading (CA-15)', async () => {
    const { render, seed, bin } = await setup();
    await bin(seed(rect(0, 0)));
    await bin(seed(rect(4, 0)));
    const { all, click } = await render();
    await click('trash-purge', 1);
    await click('trash-confirm-ok');
    expect(document.activeElement).toBe(all('trash-restore')[0]);
    await click('trash-purge', 0);
    await click('trash-confirm-ok');
    expect(document.activeElement?.id).toBe('trash-heading');
  });

  it('opens the choice on "Annuler", cancels on Escape and gives the focus back (CA-15)', async () => {
    const { render, seed, fill, bin, home, trash } = await setup();
    await bin(seed(rect(0, 0)));
    fill(home);
    const { q, click, settle } = await render();
    await click('trash-restore');
    expect(document.activeElement).toBe(q('trash-chooser-cancel'));
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await settle();
    expect(q('trash-chooser-cancel')).toBeNull();
    expect(document.activeElement).toBe(q('trash-restore'));
    expect(trash.size).toBe(1);
  });

  it('keeps the focus on the opener when the confirmation closes before its focus', async () => {
    const { render, seed, bin } = await setup();
    await bin(seed(rect(0, 0)));
    const { q, settle } = await render();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const opener = q('trash-purge')!;
    opener.focus();
    opener.click();
    TestBed.tick();
    expect(q('trash-confirm-cancel')).not.toBeNull();
    expect(document.activeElement).not.toBe(q('trash-confirm-cancel'));
    q('trash-confirm-cancel')!.click();
    // The pending focus runs before the dialog has left the DOM.
    await vi.advanceTimersByTimeAsync(1_000);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(q('trash-confirm-cancel')).toBeNull();
    expect(document.activeElement).toBe(opener);
    vi.useRealTimers();
    await settle();
  });

  it('keeps the focus on the opener when the chooser closes before its focus', async () => {
    const { render, seed, fill, bin, home } = await setup();
    await bin(seed(rect(0, 0)));
    fill(home);
    const { q, settle } = await render();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const opener = q('trash-restore')!;
    opener.focus();
    opener.click();
    // The fakes answer on microtasks: no timer has to run for the question to be asked.
    for (let i = 0; i < 200 && !q('trash-chooser-cancel'); i++) {
      await Promise.resolve();
      TestBed.tick();
    }
    expect(q('trash-chooser-cancel')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    for (let i = 0; i < 20; i++) await Promise.resolve();
    // The pending focus runs before the dialog has left the DOM.
    await vi.advanceTimersByTimeAsync(1_000);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(1_000);
    TestBed.tick();
    expect(q('trash-chooser-cancel')).toBeNull();
    expect(document.activeElement).toBe(q('trash-restore'));
    vi.useRealTimers();
    await settle();
  });

  it.each<[DataErrorKind, string]>([['not_found', "Cet élément n'est plus dans la corbeille"]])(
    'says that an erasure found nothing: %s',
    async (kind, text) => {
      const { render, seed, bin, trash } = await setup();
      await bin(seed(rect(0, 0)));
      vi.spyOn(trash, 'purge').mockRejectedValue(new DataError(kind, 'x'));
      const { q, click } = await render();
      await click('trash-purge');
      await click('trash-confirm-ok');
      expect(q('trash-error')?.textContent).toContain(text);
    },
  );

  it('says that an expired element goes at the next start', async () => {
    const { render, seed, bin, trash } = await setup();
    await bin(seed(rect(0, 0)));
    const [group] = await trash.list();
    vi.spyOn(trash, 'list').mockResolvedValue([
      { ...group!, purgeAfter: '2020-01-01T00:00:00.000Z' },
    ]);
    const { q } = await render();
    expect(q('trash-row')?.textContent).toContain('Effacé à un prochain démarrage');
  });
});
