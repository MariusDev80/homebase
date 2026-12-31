import { ApplicationInitStatus } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import {
  DASHBOARD_REPOSITORY,
  DataError,
  SETTINGS_REPOSITORY,
  WIDGET_INSTANCE_REPOSITORY,
} from '../../data';
import type { Dashboard, GridRect, WidgetInstanceRecord } from '../../data';
import { TRASH_REPOSITORY } from '../../data/trash.tokens';
import { CalendarChanges } from '../calendar/calendar-changes';
import { DashboardListStore } from '../dashboard/dashboard-list.store';
import { DashboardStore } from '../dashboard/dashboard.store';
import { WidgetAddFlow } from '../dashboard/widget-add-flow';
import { WidgetFocus } from '../dashboard/widget-focus';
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
import { UNDO_BANNER_MS, UndoBannerComponent } from './undo-banner.component';
import { IMPORT_TRASH_KEY, UndoNotice } from './undo-notice';

const rect = (x: number, y: number, w = 2, h = 2): GridRect => ({ x, y, w, h });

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
  const store = TestBed.inject(DashboardStore);
  const list = TestBed.inject(DashboardListStore);
  const service = TestBed.inject(TrashService);
  const notices = TestBed.inject(UndoNotice);
  await list.load('Accueil');
  const fixture: ComponentFixture<UndoBannerComponent> =
    TestBed.createComponent(UndoBannerComponent);
  const el = fixture.nativeElement as HTMLElement;
  document.body.appendChild(el);
  await fixture.whenStable();

  const seed = (grid: GridRect, type = 'fixture', dashboard: Dashboard = home) =>
    instances.seed({ dashboardId: dashboard.id, widgetType: type, grid, config: { label: 'x' } });
  /** Opens the dashboard of the widget, deletes it and waits for the banner. */
  const remove = async (record: WidgetInstanceRecord): Promise<void> => {
    await store.open(record.dashboardId, 'Accueil');
    await service.trashWidget(record, 'Bonjour');
    TestBed.tick();
  };
  const q = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
    el.querySelector<T>(`[data-testid="${id}"]`);
  const click = (id: string): void => (q(id) as HTMLButtonElement).click();
  const ctrlZ = (target: EventTarget = document.body): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    return event;
  };
  const restored = () => vi.waitFor(() => expect(notices.current()).toBeNull());
  const failedWith = (text: string) =>
    vi.waitFor(() => {
      TestBed.tick();
      expect(q('undo-error')?.textContent).toContain(text);
    });
  const stored = (id: string) => instances.items.find((i) => i.id === id);

  return {
    work,
    fixture,
    el,
    dashboards,
    instances,
    trash,
    store,
    list,
    service,
    notices,
    home,
    seed,
    remove,
    q,
    click,
    ctrlZ,
    restored,
    failedWith,
    stored,
  };
}

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('UndoBannerComponent', () => {
  it('names what was deleted, mentions Ctrl+Z and never takes the focus', async () => {
    const { seed, remove, q } = await setup();
    const before = document.activeElement;
    await remove(seed(rect(0, 0)));
    expect(q('undo-message')?.textContent).toContain('Widget « Bonjour » supprimé');
    expect(q('undo-banner')?.textContent).toContain('Ctrl+Z pour annuler');
    expect(q('undo-action')?.textContent).toContain('Annuler');
    expect(q('undo-banner')?.querySelector('.btn-primary')).toBeNull();
    expect(document.activeElement).toBe(before);
  });

  it('puts the widget back in place, identical, notifies and focuses it', async () => {
    const { seed, remove, click, restored, stored, store, trash } = await setup();
    const record = seed(rect(3, 1));
    await remove(record);
    const restore = vi.spyOn(trash, 'restore');
    const focus = vi.spyOn(TestBed.inject(WidgetFocus), 'focusInstance');
    const version = TestBed.inject(CalendarChanges).version();
    click('undo-action');
    await restored();
    expect(restore).toHaveBeenCalledWith(expect.any(String), [], [], undefined);
    expect(stored(record.id)).toEqual(record);
    expect(store.instances()).toEqual([record]);
    expect(TestBed.inject(CalendarChanges).version()).toBe(version + 1);
    await vi.waitFor(() => expect(focus).toHaveBeenCalledWith(record.id));
  });

  it('takes the first free area when the place was taken meanwhile', async () => {
    const { seed, remove, click, restored, stored, trash } = await setup();
    const record = seed(rect(0, 0));
    await remove(record);
    seed(rect(0, 0));
    const restore = vi.spyOn(trash, 'restore');
    click('undo-action');
    await restored();
    expect(restore.mock.calls[0]?.[1]).toEqual([
      { widgetId: record.id, dashboardId: record.dashboardId, grid: rect(2, 0) },
    ]);
    expect(stored(record.id)?.grid).toEqual(rect(2, 0));
  });

  it('gives its place back when only an unplaced widget fills it', async () => {
    const { seed, remove, click, restored, stored, store, trash } = await setup();
    // Six 4 x 4 widgets fill the grid; the seventh is stored on the second one and has no room.
    const [first] = [0, 4, 8].flatMap((x) => [0, 4].map((y) => seed(rect(x, y, 4, 4))));
    const record = first as WidgetInstanceRecord;
    const unplaced = seed(rect(0, 4, 4, 4));
    await remove(record);
    expect(store.layout().placed.get(unplaced.id)).toEqual(record.grid);
    const restore = vi.spyOn(trash, 'restore');
    click('undo-action');
    await restored();
    expect(restore.mock.calls[0]?.[1]).toEqual([]);
    expect(stored(record.id)?.grid).toEqual(record.grid);
    expect(store.layout().placed.get(record.id)).toEqual(record.grid);
    expect(store.layout().unplaced).toEqual([unplaced.id]);
  });

  describe('choice of a dashboard', () => {
    const chooser = (id: string) =>
      document.body.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
    const asked = () =>
      vi.waitFor(() => {
        TestBed.tick();
        expect(chooser('trash-chooser-cancel')).not.toBeNull();
      });
    afterEach(() => (document.body.innerHTML = ''));

    it('keeps the focus on the opener when closed before its initial focus', async () => {
      const { seed, remove, q, trash, home } = await setup();
      await remove(seed(rect(0, 0)));
      await trash.trashDashboard('group-home', home.id);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const opener = q<HTMLButtonElement>('undo-action')!;
      opener.focus();
      opener.click();
      // The fakes answer on microtasks: no timer has to run for the question to be asked.
      for (let i = 0; i < 200 && !chooser('trash-chooser-cancel'); i++) {
        await Promise.resolve();
        TestBed.tick();
      }
      expect(chooser('trash-chooser-cancel')).not.toBeNull();
      expect(document.activeElement).not.toBe(chooser('trash-chooser-cancel'));
      chooser('trash-chooser-cancel')!.click();
      for (let i = 0; i < 20; i++) await Promise.resolve();
      // The pending focus runs before the dialog has left the DOM.
      await vi.advanceTimersByTimeAsync(1_000);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(chooser('trash-chooser-cancel')).toBeNull();
      expect(document.activeElement).toBe(q('undo-action'));
    });

    it('gives the focus back when the restoration fails after the choice', async () => {
      const { seed, remove, click, failedWith, q, trash, home } = await setup();
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await remove(seed(rect(0, 0)));
      await trash.trashDashboard('group-home', home.id);
      click('undo-action');
      await asked();
      vi.spyOn(trash, 'restore').mockRejectedValue(new DataError('busy', 'x'));
      chooser('trash-chooser-option')?.click();
      await failedWith("Impossible d'annuler");
      await vi.waitFor(() => expect(document.activeElement).toBe(q('undo-action')));
    });

    it.each(['no home', 'limit of instances'])('is asked when there is %s', async (reason) => {
      const context = await setup();
      const { seed, remove, click, restored, trash, notices, home, work, stored, q } = context;
      const focus = vi.fn();
      TestBed.inject(WidgetAddFlow).registerTrigger(focus);
      const record = seed(rect(0, 0), reason === 'no home' ? 'fixture' : 'single');
      await remove(record);
      const notice = notices.current();
      if (reason === 'no home') await trash.trashDashboard('group-home', home.id);
      else seed(rect(5, 5), 'single');
      const size = trash.size;

      click('undo-action');
      await asked();
      const options = document.body.querySelectorAll('[data-testid="trash-chooser-option"]');
      expect(Array.from(options, (o) => o.textContent?.trim())).toEqual(['Pro']);
      // Cancelling changes nothing and keeps the group in the trash.
      chooser('trash-chooser-cancel')?.click();
      await vi.waitFor(() => expect(document.activeElement).toBe(q('undo-action')));
      expect(trash.size).toBe(size);
      expect(notices.current()).toBe(notice);
      expect(q('undo-error')).toBeNull();

      click('undo-action');
      await asked();
      chooser('trash-chooser-option')?.click();
      await restored();
      expect(stored(record.id)?.dashboardId).toBe(work.id);
      TestBed.tick();
      expect(q('undo-moved')?.textContent).toContain('Pro');
      expect(focus).toHaveBeenCalled();
    });
  });

  it('says that a widget came back without room, and focuses the add button', async () => {
    const { seed, remove, click, restored, store, home, q } = await setup();
    const focus = vi.fn();
    TestBed.inject(WidgetAddFlow).registerTrigger(focus);
    const record = seed(rect(0, 0));
    await remove(record);
    for (const x of [0, 4, 8]) for (const y of [0, 4]) seed(rect(x, y, 4, 4));
    store.close();
    await store.open(home.id, 'Accueil');
    click('undo-action');
    await restored();
    await vi.waitFor(() => {
      TestBed.tick();
      expect(q('undo-moved')?.textContent).toContain('sans place');
    });
    expect(focus).toHaveBeenCalled();
    click('undo-close');
    TestBed.tick();
    expect(q('undo-moved')).toBeNull();
  });

  it('links to the trash page when the undo fails', async () => {
    const { seed, remove, click, failedWith, trash, q } = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await remove(seed(rect(0, 0)));
    trash.failNext(new DataError('unknown', 'x'));
    click('undo-action');
    await failedWith("Impossible d'annuler");
    expect(q('undo-trash-link')?.getAttribute('href')).toBe('/settings#trash');
  });

  it('offers to recover what an import replaced, by its button only', async () => {
    const { seed, trash, notices, q, click, ctrlZ, restored, stored } = await setup();
    const record = seed(rect(0, 0));
    await trash.trashWidget('import-group', record.id);
    notices.current.set({ kind: 'import', groupId: 'import-group' });
    TestBed.tick();
    expect(q('undo-action')?.textContent).toContain('Récupérer les éléments remplacés');
    expect(q('undo-banner')?.textContent).not.toContain('Ctrl+Z');
    expect(ctrlZ().defaultPrevented).toBe(false);
    click('undo-action');
    await restored();
    expect(stored(record.id)).toEqual(record);
  });

  it.each([
    [new DataError('forbidden', 'x'), 'une limite'],
    [new DataError('not_found', 'x'), "n'est plus dans la corbeille"],
    [new DataError('unknown', 'x'), "Impossible d'annuler la suppression."],
  ])('reports the refusal of the restoration %s', async (error, text) => {
    const { seed, remove, click, failedWith, trash, instances } = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await remove(seed(rect(0, 0)));
    trash.failNext(error);
    click('undo-action');
    await failedWith(text);
    expect(instances.items).toEqual([]);
  });

  it('restores after a change of page, then goes back to the widget', async () => {
    const { seed, remove, click, restored, stored, store } = await setup();
    const record = seed(rect(0, 0));
    await remove(record);
    store.close();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
    click('undo-action');
    await restored();
    expect(stored(record.id)).toEqual(record);
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(['/dashboards', record.dashboardId]),
    );
  });

  it('restores a dashboard, rereads the list, reopens it and focuses its bubble', async () => {
    const { seed, service, click, restored, list, dashboards, instances, work } = await setup();
    const widget = seed(rect(0, 0), 'fixture', work);
    await service.trashDashboard(work);
    TestBed.tick();
    const bubble = document.createElement('a');
    bubble.dataset['dashboardId'] = work.id;
    bubble.tabIndex = 0;
    document.body.appendChild(bubble);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
    expect(list.dashboards()).toHaveLength(1);
    click('undo-action');
    await restored();
    expect(list.dashboards().map((d) => d.id)).toContain(work.id);
    expect(dashboards.items).toContainEqual(work);
    expect(instances.items).toEqual([widget]);
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(['/dashboards', work.id]));
    await vi.waitFor(() => expect(document.activeElement).toBe(bubble));
  });

  it('replaces the previous notice; only the last deletion is undone', async () => {
    const { seed, remove, click, restored, stored, trash } = await setup();
    const first = seed(rect(0, 0));
    const second = seed(rect(4, 0));
    await remove(first);
    await remove(second);
    click('undo-action');
    await restored();
    expect(stored(second.id)).toBeDefined();
    expect(stored(first.id)).toBeUndefined();
    expect(trash.size).toBe(1);
  });

  it('restores once on a double click', async () => {
    const { seed, remove, click, restored, trash } = await setup();
    await remove(seed(rect(0, 0)));
    const restore = vi.spyOn(trash, 'restore');
    click('undo-action');
    click('undo-action');
    await restored();
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it('closes itself after 10 s', async () => {
    const { seed, remove, notices } = await setup();
    const record = seed(rect(0, 0));
    vi.useFakeTimers();
    await remove(record);
    await vi.advanceTimersByTimeAsync(UNDO_BANNER_MS - 1);
    expect(notices.current()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(notices.current()).toBeNull();
  });

  it.each([
    ['the focus', 'focusin', 'focusout'],
    ['the pointer', 'mouseenter', 'mouseleave'],
  ])('stops counting while it has %s', async (_name, enter, leave) => {
    const { seed, remove, notices, q } = await setup();
    const record = seed(rect(0, 0));
    vi.useFakeTimers();
    await remove(record);
    await vi.advanceTimersByTimeAsync(4_000);
    const banner = q('undo-banner') as HTMLElement;
    banner.dispatchEvent(new Event(enter, { bubbles: enter === 'focusin' }));
    await vi.advanceTimersByTimeAsync(3 * UNDO_BANNER_MS);
    expect(notices.current()).not.toBeNull();
    banner.dispatchEvent(new Event(leave, { bubbles: leave === 'focusout' }));
    await vi.advanceTimersByTimeAsync(5_999);
    expect(notices.current()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(notices.current()).toBeNull();
  });

  it('keeps a failure until it is closed, then gives the focus to the add button', async () => {
    const { notices, q, click } = await setup();
    const focus = vi.fn();
    TestBed.inject(WidgetAddFlow).registerTrigger(focus);
    vi.useFakeTimers();
    notices.failure.set('dashboards.remove.error');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(3 * UNDO_BANNER_MS);
    expect(q('undo-failure')?.textContent).toContain('Impossible de supprimer');
    expect(q('undo-action')).toBeNull();
    click('undo-close');
    TestBed.tick();
    expect(q('undo-banner')).toBeNull();
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('keeps a full word of 100 characters inside the banner', async () => {
    const { notices, q } = await setup();
    notices.current.set({
      kind: 'dashboard',
      groupId: 'g',
      name: 'x'.repeat(100),
      dashboardId: 'd',
    });
    TestBed.tick();
    expect(q('undo-message')?.classList).toContain('min-w-0');
    expect(q('undo-message')?.classList).toContain('break-words');
  });

  it('writes a new message for each deletion, keeping the buttons and their focus', async () => {
    const { seed, remove, q } = await setup();
    await remove(seed(rect(0, 0)));
    const message = q('undo-message');
    const action = q('undo-action') as HTMLButtonElement;
    action.focus();
    await remove(seed(rect(4, 0)));
    expect(q('undo-message')?.textContent).toBe(message?.textContent);
    expect(q('undo-message')).not.toBe(message);
    expect(q('undo-action')).toBe(action);
    expect(document.activeElement).toBe(action);
  });

  describe('a failed deletion beside a pending undo (T-D5)', () => {
    const FAILURE = 'dashboards.remove.error';
    async function both() {
      const context = await setup();
      const record = context.seed(rect(0, 0));
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await context.remove(record);
      const pending = context.notices.current();
      context.trash.failNext(new DataError('unknown', 'x'));
      expect(await context.service.trashDashboard(context.work)).toBe(false);
      TestBed.tick();
      return { ...context, record, pending };
    }

    it('shows both, the notice unchanged', async () => {
      const { notices, pending, q } = await both();
      expect(notices.current()).toBe(pending);
      expect(q('undo-message')).not.toBeNull();
      expect(q('undo-action')).not.toBeNull();
      expect(q('undo-failure')?.textContent).toContain('Impossible de supprimer');
    });

    it.each(['button', 'Ctrl+Z'])('undoes by %s and keeps the failure', async (way) => {
      const { click, ctrlZ, restored, stored, record, q } = await both();
      if (way === 'button') click('undo-action');
      else ctrlZ();
      await restored();
      TestBed.tick();
      expect(stored(record.id)).toEqual(record);
      expect(q('undo-action')).toBeNull();
      expect(q('undo-failure')).not.toBeNull();
    });

    it('keeps the failure once the notice expires, and counts a later notice', async () => {
      const context = await setup();
      const { notices, q, seed, remove } = context;
      const record = seed(rect(0, 0));
      vi.useFakeTimers();
      await remove(record);
      notices.failure.set(FAILURE);
      await vi.advanceTimersByTimeAsync(UNDO_BANNER_MS);
      TestBed.tick();
      expect(notices.current()).toBeNull();
      expect(q('undo-failure')).not.toBeNull();
      await remove(seed(rect(4, 0)));
      expect(q('undo-failure')).toBeNull();
      await vi.advanceTimersByTimeAsync(UNDO_BANNER_MS);
      expect(notices.current()).toBeNull();
    });

    it('closes everything with "Fermer", pointer and focus forgotten', async () => {
      const { notices, q, click, seed, remove } = await both();
      q('undo-banner')?.dispatchEvent(new Event('mouseenter'));
      click('undo-close');
      TestBed.tick();
      expect(notices.current()).toBeNull();
      expect(notices.failure()).toBeNull();
      expect(q('undo-banner')).toBeNull();
      vi.useFakeTimers();
      await remove(seed(rect(4, 4)));
      await vi.advanceTimersByTimeAsync(UNDO_BANNER_MS);
      expect(notices.current()).toBeNull();
    });
  });

  describe('Ctrl+Z', () => {
    it('undoes the deletion', async () => {
      const { seed, remove, ctrlZ, restored, stored } = await setup();
      const record = seed(rect(0, 0));
      await remove(record);
      expect(ctrlZ().defaultPrevented).toBe(true);
      await restored();
      expect(stored(record.id)).toEqual(record);
    });

    it('is left to text fields and modal windows (CA-25), and to a frozen application', async () => {
      const { seed, remove, ctrlZ, trash } = await setup();
      await remove(seed(rect(0, 0)));
      const restore = vi.spyOn(trash, 'restore');
      const host = document.createElement('div');
      host.innerHTML =
        '<input type="text"><textarea></textarea><div contenteditable="true"></div>' +
        '<div role="dialog"><button></button></div>';
      document.body.appendChild(host);
      for (const selector of ['input', 'textarea', '[contenteditable]', 'button']) {
        const event = ctrlZ(host.querySelector(selector) as HTMLElement);
        expect(event.defaultPrevented, selector).toBe(false);
      }
      const mask = document.createElement('div');
      mask.className = 'p-dialog-mask p-overlay-mask';
      document.body.appendChild(mask);
      expect(ctrlZ().defaultPrevented).toBe(false);
      mask.remove();
      TestBed.inject(AppLock).lock('import');
      expect(ctrlZ().defaultPrevented).toBe(false);
      await Promise.resolve();
      expect(restore).not.toHaveBeenCalled();
    });

    it('does nothing once the banner is gone', async () => {
      const { seed, remove, ctrlZ, notices } = await setup();
      await remove(seed(rect(0, 0)));
      notices.current.set(null);
      expect(ctrlZ().defaultPrevented).toBe(false);
    });
  });
});

describe('UndoBannerComponent after the reload of an import', () => {
  afterEach(() => sessionStorage.clear());

  it.each([
    ['00000000-0000-4000-8000-000000000001', true],
    [null, false],
  ])('shows the banner for the stored group %s', async (groupId, shown) => {
    if (groupId) sessionStorage.setItem(IMPORT_TRASH_KEY, groupId);
    const { q } = await setup();
    TestBed.tick();
    expect(q('undo-banner') !== null).toBe(shown);
    expect(
      q('undo-action')?.textContent?.includes('Récupérer les éléments remplacés') ?? false,
    ).toBe(shown);
  });
});
