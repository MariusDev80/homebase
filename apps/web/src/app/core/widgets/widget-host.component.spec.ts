import { ApplicationInitStatus, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import {
  DASHBOARD_REPOSITORY,
  DataError,
  SETTINGS_REPOSITORY,
  WIDGET_INSTANCE_REPOSITORY,
} from '../../data';
import { TRASH_REPOSITORY } from '../../data/trash.tokens';
import type { WidgetInstanceRecord } from '../../data';
import { DashboardStore } from '../dashboard/dashboard.store';
import { WidgetAddFlow } from '../dashboard/widget-add-flow';
import { WidgetFocus } from '../dashboard/widget-focus';
import { provideAppI18n } from '../i18n';
import { FakeDashboardRepository } from '../testing/fake-dashboard.repository';
import { FakeSettingsRepository } from '../testing/fake-settings.repository';
import { FakeTrashRepository } from '../testing/fake-trash.repository';
import { FakeWidgetInstanceRepository } from '../testing/fake-widget-instance.repository';
import { UndoNotice } from '../trash/undo-notice';
import { PendingWrites } from './pending-writes';
import { FixtureWidgetComponent, fixtureDefinition } from '../testing/fixture-definitions';
import { WIDGET_CONTEXT } from './widget-context';
import type { WidgetDefinition } from './widget-definition';
import { WidgetHostComponent } from './widget-host.component';
import { provideWidget } from './widget-registry';

@Component({
  imports: [WidgetHostComponent],
  template: '<app-widget-host [instance]="instance" />',
})
class TestHostComponent {
  instance!: WidgetInstanceRecord;
}

async function setup(definition: WidgetDefinition = fixtureDefinition() as WidgetDefinition) {
  const dashboards = new FakeDashboardRepository();
  const instances = new FakeWidgetInstanceRepository();
  const trash = new FakeTrashRepository(dashboards, instances);
  TestBed.configureTestingModule({
    providers: [
      provideAppI18n(),
      provideRouter([]),
      provideWidget(definition),
      { provide: DASHBOARD_REPOSITORY, useValue: dashboards },
      { provide: WIDGET_INSTANCE_REPOSITORY, useValue: instances },
      { provide: TRASH_REPOSITORY, useValue: trash },
      { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const store = TestBed.inject(DashboardStore);
  await store.open(null, 'Accueil');
  const dashboardId = store.dashboard()?.id as string;

  async function render(partial: Partial<WidgetInstanceRecord>) {
    const record = instances.seed({ dashboardId, widgetType: 'fixture', ...partial });
    await store.open(null, 'Accueil');
    const fixture = TestBed.createComponent(TestHostComponent);
    fixture.componentInstance.instance = record;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, el, record };
  }
  return { render, store, instances, trash, dashboardId };
}

/** Opens the menu of the card and chooses "Supprimer". */
function chooseRemove(fixture: { detectChanges(): void }, el: HTMLElement): void {
  (el.querySelector('[data-testid="widget-menu"]') as HTMLButtonElement).click();
  fixture.detectChanges();
  (el.querySelector('[data-testid="widget-menu-remove"]') as HTMLButtonElement).click();
  fixture.detectChanges();
}

describe('WidgetHostComponent', () => {
  it('renders the widget component with its context', async () => {
    const { render } = await setup();
    const { el } = await render({ config: { label: 'hello there' } });
    expect(el.querySelector('[data-testid="fixture-label"]')?.textContent).toBe('hello there');
    expect(el.textContent).toContain('Bonjour');
  });

  it('shows a placeholder for an unknown type', async () => {
    const { render } = await setup();
    const { el } = await render({ widgetType: 'ghost', config: {} });
    expect(el.querySelector('[data-testid="widget-unknown"]')?.textContent).toContain(
      'Widget inconnu : ghost',
    );
  });

  it('always renders the drag handle, placeholder included, outside the remove button', async () => {
    const { render } = await setup();
    for (const type of ['fixture', 'ghost']) {
      const { el } = await render({ widgetType: type, config: {} });
      const handle = el.querySelector('[data-testid="widget-drag-handle"]');
      expect(handle?.classList.contains('widget-drag-handle')).toBe(true);
      expect(
        el.querySelector('[data-testid="widget-menu"]')?.closest('.widget-drag-handle'),
      ).toBeNull();
    }
  });

  it('shows an invalid config placeholder and resets it', async () => {
    const { render, store } = await setup();
    const reset = vi.spyOn(store, 'resetConfig');
    const { el, record } = await render({ config: { label: 42 } });
    expect(el.querySelector('[data-testid="widget-invalid"]')?.textContent).toContain(
      'Configuration invalide',
    );
    (el.querySelector('[data-testid="widget-reset"]') as HTMLButtonElement).click();
    expect(reset).toHaveBeenCalledWith(record.id);
  });

  it('highlights the widget just added (isNew) until the add is finished', async () => {
    const { render, store } = await setup();
    const flow = TestBed.inject(WidgetAddFlow);
    const { el: otherEl } = await render({ config: { label: 'x' } });
    flow.open();
    await flow.pick('fixture');
    const added = store.instances().find((i) => i.id === flow.newInstanceId());
    expect(added).toBeDefined();
    const fixture = TestBed.createComponent(TestHostComponent);
    fixture.componentInstance.instance = added as WidgetInstanceRecord;
    fixture.detectChanges();
    await fixture.whenStable();
    const card = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="widget-card"]',
    ) as HTMLElement;
    expect(card.classList.contains('is-highlighted')).toBe(true);
    expect(otherEl.querySelector('.is-highlighted')).toBeNull();
    flow.finish();
    fixture.detectChanges();
    expect(card.classList.contains('is-highlighted')).toBe(false);
  });

  it('deletes from the menu without confirmation and offers the undo', async () => {
    const { render, store, trash, dashboardId } = await setup();
    const focus = vi.fn();
    TestBed.inject(WidgetAddFlow).registerTrigger(focus);
    const { fixture, el, record } = await render({ config: { label: 'x' } });
    chooseRemove(fixture, el);
    await vi.waitFor(() => expect(focus).toHaveBeenCalledTimes(1));
    expect(document.body.querySelector('[role="alertdialog"], [role="dialog"]')).toBeNull();
    expect(trash.size).toBe(1);
    expect(store.instances()).toEqual([]);
    expect(TestBed.inject(UndoNotice).current()).toMatchObject({
      kind: 'widget',
      name: 'Bonjour',
      widgetId: record.id,
      dashboardId,
      grid: record.grid,
    });
  });

  it('saves the pending inputs before the trash, the card being frozen', async () => {
    const { render, trash } = await setup();
    const calls: string[] = [];
    const { fixture, el } = await render({ config: { label: 'x' } });
    let release!: () => void;
    TestBed.inject(PendingWrites).register(async () => {
      await new Promise<void>((resolve) => (release = resolve));
      calls.push('flush');
    });
    const original = trash.trashWidget.bind(trash);
    const spy = vi.spyOn(trash, 'trashWidget').mockImplementation((group, id) => {
      calls.push('trash');
      return original(group, id);
    });
    const card = el.querySelector('[data-testid="widget-card"]') as HTMLElement;
    chooseRemove(fixture, el);
    expect(card.hasAttribute('inert')).toBe(true);
    // A second choice while the deletion runs does nothing.
    chooseRemove(fixture, el);
    expect(spy).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(calls).toEqual(['flush', 'trash']));
    await fixture.whenStable();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(trash.size).toBe(1);
  });

  it('deletes even when saving a pending input fails', async () => {
    const { render, trash } = await setup();
    const { fixture, el } = await render({ config: { label: 'x' } });
    TestBed.inject(PendingWrites).register(() => Promise.reject(new Error('disk')));
    chooseRemove(fixture, el);
    await vi.waitFor(() => expect(trash.size).toBe(1));
  });

  it.each([
    [new DataError('trash_full', 'full'), 'La corbeille est pleine'],
    [new Error('db down'), "L'opération a échoué."],
  ])('keeps the widget and says why on %s', async (error, text) => {
    const { render, trash, store } = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const focus = vi.fn();
    TestBed.inject(WidgetAddFlow).registerTrigger(focus);
    const { fixture, el } = await render({ config: { label: 'x' } });
    document.body.appendChild(el);
    trash.failNext(error);
    chooseRemove(fixture, el);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('[data-testid="widget-action-error"]')?.textContent).toContain(text);
    });
    expect(store.instances()).toHaveLength(1);
    expect(TestBed.inject(UndoNotice).current()).toBeNull();
    expect(focus).not.toHaveBeenCalled();
    expect(el.querySelector('[data-testid="widget-card"]')?.hasAttribute('inert')).toBe(false);
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(el.querySelector('[data-testid="widget-menu"]')),
    );
    el.remove();
  });

  it('saves the displayed position when it differs from the stored one', async () => {
    const { render, instances } = await setup();
    const { fixture, el, record } = await render({
      config: { label: 'x' },
      grid: { x: 0, y: 30, w: 2, h: 2 },
    });
    const layout = vi.spyOn(instances, 'updateLayout');
    chooseRemove(fixture, el);
    await vi.waitFor(() => expect(TestBed.inject(UndoNotice).current()).not.toBeNull());
    const shown = { x: 0, y: 6, w: 2, h: 2 };
    expect(layout).toHaveBeenCalledWith(record.dashboardId, [{ id: record.id, grid: shown }]);
    expect(TestBed.inject(UndoNotice).current()).toMatchObject({ grid: shown });
  });

  it('opens and closes the menu from its button', async () => {
    const { render } = await setup();
    const { fixture, el } = await render({ config: { label: 'x' } });
    document.body.appendChild(el);
    const button = el.querySelector('[data-testid="widget-menu"]') as HTMLButtonElement;
    const menu = el.querySelector('[role="menu"]') as HTMLElement;
    expect(button.getAttribute('aria-label')).toBe('Menu de Bonjour');
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(menu.closest('[data-testid="widget-card"]')).toBeNull();
    button.click();
    await fixture.whenStable();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(menu.classList.contains('hidden')).toBe(false);
    expect(document.activeElement?.textContent).toContain('Supprimer');
    button.click();
    await fixture.whenStable();
    expect(menu.classList.contains('hidden')).toBe(true);
    el.remove();
  });

  it('offers no reset for a future config version', async () => {
    const { render } = await setup();
    const { el } = await render({ configVersion: 99, config: { label: 'x' } });
    expect(el.textContent).toContain('version plus récente');
    expect(el.querySelector('[data-testid="widget-reset"]')).toBeNull();
  });

  it('shows a load error and retries', async () => {
    const loadComponent = vi
      .fn<WidgetDefinition['loadComponent']>()
      .mockRejectedValueOnce(new Error('chunk'))
      .mockResolvedValue(FixtureWidgetComponent);
    const { render } = await setup(fixtureDefinition({ loadComponent }) as WidgetDefinition);
    const { fixture, el } = await render({ config: { label: 'back' } });
    expect(el.querySelector('[data-testid="widget-load-error"]')).not.toBeNull();
    (el.querySelector('[data-testid="widget-retry"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('[data-testid="fixture-label"]')?.textContent).toBe('back');
    });
    expect(loadComponent).toHaveBeenCalledTimes(2);
  });
});

describe('WidgetHostComponent focus request', () => {
  afterEach(() => vi.useRealTimers());

  it('focuses and briefly highlights the requested instance only, without scrolling', async () => {
    const { render, store } = await setup();
    const { fixture, el, record } = await render({ config: { label: 'x' } });
    const scroll = vi.fn();
    document.body.appendChild(el);
    (el.querySelector('app-widget-host') as HTMLElement).scrollIntoView = scroll;
    const card = el.querySelector('[data-testid="widget-card"]') as HTMLElement;
    const focus = TestBed.inject(WidgetFocus);

    expect(await focus.focusInstance('ghost')).toBe('not-found');
    fixture.detectChanges();
    expect(card.classList.contains('is-highlighted')).toBe(false);

    vi.useFakeTimers();
    expect(await focus.focusInstance(record.id)).toBe('focused');
    expect(store.instances().some((i) => i.id === record.id)).toBe(true);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    expect(scroll).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(card);
    expect(card.classList.contains('is-highlighted')).toBe(true);

    await vi.advanceTimersByTimeAsync(2100);
    fixture.detectChanges();
    expect(card.classList.contains('is-highlighted')).toBe(false);
  });

  async function requestThenRender(closeFirst: boolean) {
    const { store, instances } = await setup();
    const record = instances.seed({
      dashboardId: store.dashboard()?.id as string,
      widgetType: 'fixture',
      config: { label: 'x' },
    });
    await store.open(null, 'Accueil');
    const focus = TestBed.inject(WidgetFocus);
    expect(await focus.focusInstance(record.id)).toBe('focused');
    const request = focus.request();
    if (closeFirst) store.close();
    // The host is created after the request.
    const fixture = TestBed.createComponent(TestHostComponent);
    fixture.componentInstance.instance = record;
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const card = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="widget-card"]',
    ) as HTMLElement;
    return { focus, request, card, fixture };
  }

  it('consumes a request made before the host existed, once', async () => {
    const { focus, request, card } = await requestThenRender(false);
    expect(card.classList.contains('is-highlighted')).toBe(true);
    expect(document.activeElement).toBe(card);
    expect(focus.claim(request as NonNullable<typeof request>)).toBe(false);
  });

  it('ignores a request from another session', async () => {
    const { focus, request, card } = await requestThenRender(true);
    expect(card.classList.contains('is-highlighted')).toBe(false);
    expect(focus.claim(request as NonNullable<typeof request>)).toBe(false);
  });
});

describe('WidgetHostComponent configuration writes', () => {
  it('waits for a slow configuration write before the trash', async () => {
    const { render, instances, trash } = await setup();
    const { fixture, el, record } = await render({ config: { label: 'x' } });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const write = instances.updateConfig.bind(instances);
    vi.spyOn(instances, 'updateConfig').mockImplementation(async (id, config, version) => {
      await gate;
      return write(id, config, version);
    });
    const trashed = vi.spyOn(trash, 'trashWidget');
    const host = fixture.debugElement.query(By.directive(FixtureWidgetComponent));
    const context = host.injector.get(WIDGET_CONTEXT);
    const saving = context.updateConfig({ label: 'typed' });
    chooseRemove(fixture, el);
    await new Promise((resolve) => setTimeout(resolve));
    expect(trashed).not.toHaveBeenCalled();
    release();
    await saving;
    await vi.waitFor(() => expect(trashed).toHaveBeenCalledWith(expect.any(String), record.id));
    expect(instances.items).toEqual([]);
  });
});
