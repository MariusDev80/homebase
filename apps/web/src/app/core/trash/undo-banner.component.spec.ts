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
import { UndoNotice } from './undo-notice';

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
    expect(restore).toHaveBeenCalledWith(expect.any(String), [], undefined);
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

  it.each([
    ['no room', 'plus de place'],
    ['no home', "n'existe plus"],
    ['limit of instances', 'nombre maximal'],
  ])('stays with a message when there is %s', async (reason, text) => {
    const { seed, remove, click, failedWith, trash, dashboards, notices, home } = await setup();
    const record = seed(rect(0, 0), reason === 'limit of instances' ? 'single' : 'fixture');
    await remove(record);
    const notice = notices.current();
    if (reason === 'no room') {
      // Six 4 x 4 widgets fill the 12 x 8 grid.
      for (const x of [0, 4, 8]) for (const y of [0, 4]) seed(rect(x, y, 4, 4));
    }
    if (reason === 'no home') await trash.trashDashboard('group-home', home.id);
    if (reason === 'limit of instances') seed(rect(5, 5), 'single');
    const restore = vi.spyOn(trash, 'restore');
    const size = trash.size;
    click('undo-action');
    await failedWith(text);
    expect(restore).not.toHaveBeenCalled();
    expect(trash.size).toBe(size);
    expect(notices.current()).toBe(notice);
    expect(dashboards.items.length).toBeGreaterThan(0);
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
