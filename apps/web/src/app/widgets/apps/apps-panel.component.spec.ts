import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideAppI18n } from '../../core/i18n';
import { fakeAppId } from '../../core/testing/fake-app-launcher.repository';
import { WIDGET_CONTEXT } from '../../core/widgets';
import type { WidgetContext } from '../../core/widgets';
import type { AppLauncher } from '../../data/app-launchers';
import { AppsPanelComponent } from './apps-panel.component';
import type { AppsConfig } from './apps.config';

const NOW = '2026-12-11T10:00:00.000Z';

function app(n: number, over: Partial<AppLauncher> = {}): AppLauncher {
  return {
    id: fakeAppId(n),
    label: `App ${n}`,
    path: `C:\\Apps\\app${n}.exe`,
    fileName: `app${n}.exe`,
    status: 'ready',
    iconPng: null,
    consentedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

async function render(
  apps: readonly AppLauncher[] | null,
  appIds: string[] = [],
  updateConfig?: (next: AppsConfig) => Promise<void>,
) {
  const config = signal<AppsConfig>({ appIds });
  const save = vi.fn((next: AppsConfig): Promise<void> => {
    if (updateConfig) return updateConfig(next);
    config.set(next);
    return Promise.resolve();
  });
  const ctx: WidgetContext<AppsConfig> = {
    instanceId: 'inst-1',
    type: 'apps',
    config,
    size: signal({ w: 3, h: 3 }),
    permissions: new Set(['launch-apps']),
    updateConfig: save,
  };
  TestBed.configureTestingModule({
    providers: [provideAppI18n(), provideRouter([]), { provide: WIDGET_CONTEXT, useValue: ctx }],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(AppsPanelComponent);
  fixture.componentRef.setInput('apps', apps);
  const closed = vi.fn();
  fixture.componentInstance.closed.subscribe(closed);
  const el = fixture.nativeElement as HTMLElement;
  document.body.appendChild(el);
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  fixture.detectChanges();
  await settle();
  const q = <T extends HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
  const pick = (n: number) => q<HTMLInputElement>(`apps-pick-${fakeAppId(n)}`);
  return { fixture, el, config, save, closed, q, pick, settle };
}

describe('AppsPanelComponent', () => {
  afterEach(() => document.body.replaceChildren());

  it('lists every allowed program with a checkbox reflecting the config', async () => {
    const t = await render([app(1), app(2, { status: 'changed' })], [fakeAppId(2)]);
    expect(t.pick(1)?.checked).toBe(false);
    expect(t.pick(2)?.checked).toBe(true);
    expect(t.el.textContent).toContain('A changé');
  });

  it('checking appends to the config, unchecking removes it', async () => {
    const t = await render([app(1), app(2), app(3)], [fakeAppId(3)]);
    t.pick(1)!.click();
    await t.settle();
    expect(t.config()).toEqual({ appIds: [fakeAppId(3), fakeAppId(1)] });
    t.pick(3)!.click();
    await t.settle();
    expect(t.config()).toEqual({ appIds: [fakeAppId(1)] });
    expect(t.q('apps-panel-status')?.textContent).toContain('Enregistré');
  });

  it('drops ids that are no longer listed at the next save', async () => {
    const t = await render([app(1), app(2)], ['gone', fakeAppId(1)]);
    t.pick(2)!.click();
    await t.settle();
    expect(t.config()).toEqual({ appIds: [fakeAppId(1), fakeAppId(2)] });
  });

  it('disables unchecked boxes at the limit of 30', async () => {
    const apps = Array.from({ length: 31 }, (_, i) => app(i + 1));
    const t = await render(
      apps,
      apps.slice(0, 30).map((a) => a.id),
    );
    expect(t.pick(31)?.disabled).toBe(true);
    expect(t.pick(1)?.disabled).toBe(false);
    expect(t.q('apps-panel-limit')).not.toBeNull();
  });

  it('does not count stale ids against the limit', async () => {
    const t = await render(
      [app(1), app(2)],
      [...Array.from({ length: 29 }, (_, i) => `gone-${i}`), fakeAppId(1)],
    );
    expect(t.pick(2)?.disabled).toBe(false);
    expect(t.q('apps-panel-limit')).toBeNull();
  });

  it('shows an empty state with a link to Settings when nothing is allowed', async () => {
    const t = await render([]);
    expect(t.q('apps-panel-none')).not.toBeNull();
    expect(t.q('apps-panel-manage')?.getAttribute('href')).toBe('/settings#apps');
  });

  it('reports a failed save', async () => {
    const t = await render([app(1)], [], () => Promise.reject(new Error('boom')));
    t.pick(1)!.click();
    await t.settle();
    expect(t.q('apps-panel-error')).not.toBeNull();
  });

  it('focuses Back on open, closes with Back and Escape', async () => {
    const t = await render([app(1)]);
    expect(document.activeElement).toBe(t.q('apps-panel-back'));
    t.q('apps-panel-back')!.click();
    t.q('apps-panel')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(t.closed).toHaveBeenCalledTimes(2);
  });

  it('prefixes element ids with the widget instance', async () => {
    const t = await render([app(1)]);
    expect(t.pick(1)?.id).toBe(`apps-inst-1-pick-${fakeAppId(1)}`);
  });
});
