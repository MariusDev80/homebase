import {
  ApplicationInitStatus,
  EnvironmentInjector,
  createComponent,
  createEnvironmentInjector,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideAppI18n } from '../../core/i18n';
import { WIDGET_CONTEXT } from '../../core/widgets';
import type { WidgetContext } from '../../core/widgets';
import type { NetTarget } from '../../data/net-access';
import { ServiceStatusPanelComponent } from './service-status-panel.component';
import type { ServiceStatusConfig } from './service-status.config';

const NOW = '2026-12-11T10:00:00.000Z';

function target(id: string, label: string, over: Partial<NetTarget> = {}): NetTarget {
  return {
    id,
    kind: 'http_probe',
    scope: 'public',
    label,
    url: null,
    host: 'example.com',
    port: null,
    consentedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

async function render(
  targets: readonly NetTarget[] | null,
  targetIds: string[] = [],
  updateConfig?: (next: ServiceStatusConfig) => Promise<void>,
) {
  const config = signal<ServiceStatusConfig>({ targetIds });
  const save = vi.fn((next: ServiceStatusConfig): Promise<void> => {
    if (updateConfig) return updateConfig(next);
    config.set(next);
    return Promise.resolve();
  });
  const ctx: WidgetContext<ServiceStatusConfig> = {
    instanceId: 'inst-1',
    type: 'service-status',
    config,
    size: signal({ w: 3, h: 3 }),
    permissions: new Set(['network']),
    updateConfig: save,
  };
  TestBed.configureTestingModule({
    providers: [provideAppI18n(), provideRouter([]), { provide: WIDGET_CONTEXT, useValue: ctx }],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(ServiceStatusPanelComponent);
  fixture.componentRef.setInput('targets', targets);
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
  const all = (id: string) => Array.from(el.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`));
  return { fixture, el, config, save, closed, q, all, settle };
}

describe('ServiceStatusPanelComponent', () => {
  afterEach(() => document.body.replaceChildren());

  it('lists the probe targets by label, without feeds, with their type and the LAN badge', async () => {
    const t = await render([
      target('b', 'Zeta'),
      target('a', 'Alpha', { kind: 'tcp_probe', scope: 'lan', port: 22 }),
      target('f', 'Flux', { kind: 'feed' }),
    ]);
    const rows = Array.from(t.el.querySelectorAll('[data-testid="ss-panel-available"] li'));
    expect(rows.map((row) => row.querySelector('label span')?.textContent?.trim())).toEqual([
      'Alpha',
      'Zeta',
    ]);
    expect(rows[0].textContent).toContain('Réseau local');
    expect(rows[0].textContent).toContain('Port TCP');
    expect(t.q('ss-pick-f')).toBeNull();
  });

  it('checks a target: updateConfig with the id appended, then "Enregistré"', async () => {
    const t = await render([target('a', 'Alpha'), target('b', 'Beta')], ['a']);
    t.q<HTMLInputElement>('ss-pick-b')!.click();
    await t.settle();
    expect(t.save).toHaveBeenCalledWith({ targetIds: ['a', 'b'] });
    expect(t.q('ss-panel-status')?.textContent).toContain('Enregistré');
    expect(t.q('ss-panel-status')?.getAttribute('role')).toBe('status');
  });

  it('unchecks a target', async () => {
    const t = await render([target('a', 'Alpha'), target('b', 'Beta')], ['a', 'b']);
    t.q<HTMLInputElement>('ss-pick-a')!.click();
    await t.settle();
    expect(t.save).toHaveBeenCalledWith({ targetIds: ['b'] });
  });

  it('moves a target up and down', async () => {
    const t = await render([target('a', 'Alpha'), target('b', 'Beta')], ['a', 'b']);
    const rows = t.all('ss-panel-order-row');
    rows[1].querySelector<HTMLButtonElement>('[data-testid="ss-panel-up"]')!.click();
    await t.settle();
    expect(t.config().targetIds).toEqual(['b', 'a']);
    t.all('ss-panel-order-row')[0]
      .querySelector<HTMLButtonElement>('[data-testid="ss-panel-down"]')!
      .click();
    await t.settle();
    expect(t.config().targetIds).toEqual(['a', 'b']);
    expect(t.q('ss-panel-up')?.getAttribute('aria-label')).toBe('Monter Alpha');
  });

  it('stops at 20: unchecked boxes are disabled and the limit is shown', async () => {
    const targets = Array.from({ length: 21 }, (_, i) => target(`t${i}`, `Target ${i}`));
    const t = await render(
      targets,
      targets.slice(0, 20).map((x) => x.id),
    );
    expect(t.q<HTMLInputElement>('ss-pick-t20')?.disabled).toBe(true);
    expect(t.q<HTMLInputElement>('ss-pick-t0')?.disabled).toBe(false);
    expect(t.q('ss-panel-limit')?.textContent).toContain('20 services au plus');
  });

  it('removes an unknown id from the order list', async () => {
    const t = await render([target('a', 'Alpha')], ['a', 'gone']);
    expect(t.all('ss-panel-order-row')[1].textContent).toContain('Service inconnu');
    t.q<HTMLButtonElement>('ss-panel-remove')!.click();
    await t.settle();
    expect(t.config().targetIds).toEqual(['a']);
  });

  it('shows an alert when saving fails', async () => {
    const t = await render([target('a', 'Alpha')], [], () => Promise.reject(new Error('x')));
    t.q<HTMLInputElement>('ss-pick-a')!.click();
    await t.settle();
    expect(t.q('ss-panel-error')?.getAttribute('role')).toBe('alert');
  });

  it('links to the network access settings and shows a message without targets', async () => {
    const t = await render([]);
    expect(t.q('ss-panel-manage')?.getAttribute('href')).toContain('/settings#network-access');
    expect(t.q('ss-panel-none')).not.toBeNull();
  });

  it('closes on Escape and on Back', async () => {
    const t = await render([target('a', 'Alpha')]);
    t.q('ss-panel')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    t.q<HTMLButtonElement>('ss-panel-back')!.click();
    expect(t.closed).toHaveBeenCalledTimes(2);
  });

  it('gives the focus to Back when it opens', async () => {
    const t = await render([target('a', 'Alpha')]);
    expect(document.activeElement).toBe(t.q('ss-panel-back'));
  });

  it('keeps the permanent status region while the text changes', async () => {
    const t = await render([target('a', 'Alpha')]);
    const region = t.q('ss-panel-status');
    expect(region?.textContent?.trim()).toBe('');
    t.q<HTMLInputElement>('ss-pick-a')!.click();
    await t.settle();
    expect(t.q('ss-panel-status')).toBe(region);
  });

  it('ignores a change event beyond the limit of 20', async () => {
    const targets = Array.from({ length: 21 }, (_, i) => target(`t${i}`, `Target ${i}`));
    const t = await render(
      targets,
      targets.slice(0, 20).map((x) => x.id),
    );
    const extra = t.q<HTMLInputElement>('ss-pick-t20')!;
    extra.checked = true;
    extra.dispatchEvent(new Event('change'));
    await t.settle();
    expect(t.save).not.toHaveBeenCalled();
    expect(t.config().targetIds).toHaveLength(20);
  });

  it('uses ids that are unique across two instances', async () => {
    await render([target('a', 'Alpha')]);
    const env = createEnvironmentInjector(
      [
        {
          provide: WIDGET_CONTEXT,
          useValue: {
            instanceId: 'inst-2',
            type: 'service-status',
            config: signal({ targetIds: ['a'] }),
            size: signal({ w: 3, h: 3 }),
            permissions: new Set(['network']),
            updateConfig: () => Promise.resolve(),
          },
        },
      ],
      TestBed.inject(EnvironmentInjector),
    );
    const second = createComponent(ServiceStatusPanelComponent, { environmentInjector: env });
    second.setInput('targets', [target('a', 'Alpha')]);
    second.changeDetectorRef.detectChanges();
    document.body.appendChild(second.location.nativeElement as HTMLElement);
    const ids = Array.from(document.body.querySelectorAll('[id]')).map((node) => node.id);
    expect(ids.length).toBeGreaterThan(3);
    expect(new Set(ids).size).toBe(ids.length);
    for (const section of Array.from(document.body.querySelectorAll('section'))) {
      const title = section.getAttribute('aria-labelledby');
      expect(section.querySelector(`#${title}`)).not.toBeNull();
    }
    second.destroy();
  });
});
