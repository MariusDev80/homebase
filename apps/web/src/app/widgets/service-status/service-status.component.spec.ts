import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideAppI18n } from '../../core/i18n';
import { FakeNetAccessRepository } from '../../core/testing/fake-net-access.repository';
import { FakeProbeApi, fakeProbeResultPayload } from '../../core/testing/fake-probe-api';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { PROBE_API } from '../../core/probes';
import { SYSTEM_TIME_ZONE_READER } from '../../core/time';
import { ManualClock } from '../../core/time/testing/manual-clock';
import { WIDGET_CONTEXT } from '../../core/widgets';
import type { GridSize, WidgetContext } from '../../core/widgets';
import { CLOCK, SETTINGS_REPOSITORY } from '../../data';
import { NetAccessError } from '../../data/net-access';
import { NET_ACCESS_REPOSITORY } from '../../data/net.tokens';
import { ServiceStatusComponent } from './service-status.component';
import type { ServiceStatusConfig } from './service-status.config';

const MIN = 60_000;
const NOON = '2026-10-21T10:00:00.000Z';

interface Options {
  targetIds?: string[];
  size?: GridSize;
  seed?: (repo: FakeNetAccessRepository) => void;
  prepare?: (api: FakeProbeApi) => void;
  listFailure?: NetAccessError;
  updateConfig?: (next: ServiceStatusConfig) => Promise<void>;
}

const HTTP_OK = (id: string) =>
  fakeProbeResultPayload(id, { httpStatus: 200, latencyMs: 12, checkedAt: NOON });
const REFUSED = (id: string) =>
  fakeProbeResultPayload(id, {
    checkedAt: NOON,
    reachable: false,
    latencyMs: null,
    httpStatus: null,
    failure: 'refused',
  });
const MINECRAFT = (id: string, motdLines: string[]) =>
  fakeProbeResultPayload(id, {
    checkedAt: NOON,
    httpStatus: null,
    latencyMs: 140,
    minecraft: { motdLines, versionName: '1.21', playersOnline: 31245, playersMax: 200000 },
  });

async function render(options: Options = {}) {
  const api = new FakeProbeApi();
  const repo = new FakeNetAccessRepository();
  options.seed?.(repo);
  options.prepare?.(api);
  if (options.listFailure) repo.nextFailure = options.listFailure;
  const clock = new ManualClock(NOON);
  const config = signal<ServiceStatusConfig>({
    targetIds: options.targetIds ?? repo.targets.map((target) => target.id),
  });
  const size = signal<GridSize>(options.size ?? { w: 3, h: 3 });
  const updateConfig = vi.fn((next: ServiceStatusConfig): Promise<void> => {
    if (options.updateConfig) return options.updateConfig(next);
    config.set(next);
    return Promise.resolve();
  });
  const ctx: WidgetContext<ServiceStatusConfig> = {
    instanceId: 'inst-1',
    type: 'service-status',
    config,
    size,
    permissions: new Set(['network']),
    updateConfig,
  };
  TestBed.configureTestingModule({
    providers: [
      provideAppI18n(),
      provideRouter([]),
      { provide: WIDGET_CONTEXT, useValue: ctx },
      { provide: PROBE_API, useValue: api },
      { provide: NET_ACCESS_REPOSITORY, useValue: repo },
      { provide: CLOCK, useValue: clock },
      { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
      { provide: SYSTEM_TIME_ZONE_READER, useValue: () => 'Europe/Paris' },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const mount = () => {
    const fixture = TestBed.createComponent(ServiceStatusComponent);
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    return fixture;
  };
  const fixture = mount();
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
  const all = (id: string) => Array.from(el.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`));
  const text = (id: string) => q(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const settle = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };
  const click = async (target: HTMLElement | null) => {
    if (!target) throw new Error('element not found');
    target.click();
    await settle();
  };
  await settle();
  return {
    fixture,
    mount,
    el,
    api,
    repo,
    clock,
    config,
    size,
    updateConfig,
    q,
    all,
    text,
    settle,
    click,
  };
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

function threeTargets(repo: FakeNetAccessRepository): void {
  repo.seed({
    kind: 'http_probe',
    scope: 'lan',
    label: 'OpenMediaVault',
    url: 'http://192.168.0.253/',
    host: '192.168.0.253',
  });
  repo.seed({ kind: 'tcp_probe', scope: 'lan', label: 'SSH', host: '192.168.0.253', port: 22 });
  repo.seed({ kind: 'minecraft_probe', label: 'Hypixel', host: 'mc.hypixel.net', port: 25565 });
}

function threeAnswers(api: FakeProbeApi, lines = ['Hello', 'World']): void {
  api.respond(HTTP_OK('net-1'));
  api.respond(REFUSED('net-2'));
  api.respond(MINECRAFT('net-3', lines));
}

describe('ServiceStatusComponent', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
    setVisibility('visible');
  });

  it('shows an empty state when nothing is watched, and opens the panel', async () => {
    const t = await render({ targetIds: [] });
    expect(t.q('ss-empty')).not.toBeNull();
    expect(t.api.callCount).toBe(0);
    await t.click(t.q('ss-choose'));
    expect(t.q('ss-panel')).not.toBeNull();
  });

  it('lists the targets in the order of the config with an icon and a text per state', async () => {
    const t = await render({ seed: threeTargets, prepare: threeAnswers });
    const rows = t.all('ss-row');
    expect(rows.map((row) => row.querySelector('span')?.textContent?.trim())).toEqual([
      'OpenMediaVault',
      'SSH',
      'Hypixel',
    ]);
    expect(rows.map((row) => row.dataset['level'])).toEqual(['online', 'offline', 'online']);
    const icons = rows.map((row) => row.querySelector('i')?.className);
    expect(icons[0]).toContain('pi-check-circle');
    expect(icons[0]).toContain('text-success');
    expect(icons[1]).toContain('pi-times-circle');
    expect(icons[1]).toContain('text-danger');
    expect(rows[0].textContent).toContain('En ligne');
    expect(rows[0].textContent).toContain('HTTP 200');
    expect(rows[1].textContent).toContain('Hors ligne');
    expect(rows[1].textContent).toContain('Connexion refusée');
    expect(t.api.runCalls.map((call) => call.targetId)).toEqual(['net-1', 'net-2', 'net-3']);
  });

  it('compact: no MOTD, the level text is screen reader only', async () => {
    const t = await render({
      seed: threeTargets,
      prepare: threeAnswers,
      size: { w: 2, h: 3 },
    });
    expect(t.q('ss-motd')).toBeNull();
    for (const level of t.all('ss-level')) expect(level.className).toContain('sr-only');
    expect(t.all('ss-level')[0].textContent).toContain('En ligne');
    expect(t.q('ss-detail')).toBeNull();
  });

  it('normal: first line of the MOTD, players and version', async () => {
    const t = await render({ seed: threeTargets, prepare: threeAnswers });
    const motd = t.all('ss-motd');
    expect(motd).toHaveLength(1);
    expect(motd[0].querySelectorAll('span')).toHaveLength(1);
    expect(motd[0].textContent).toContain('Hello');
    const format = new Intl.NumberFormat('fr-FR');
    const mc = t.all('ss-row')[2].textContent ?? '';
    expect(mc).toContain(`${format.format(31245)} / ${format.format(200000)} joueurs`);
    expect(mc).toContain('Version 1.21');
    expect(mc).toContain('140 ms');
  });

  it('large: every line of the MOTD', async () => {
    const t = await render({
      seed: threeTargets,
      prepare: threeAnswers,
      size: { w: 4, h: 4 },
    });
    expect(t.all('ss-motd')[0].querySelectorAll('span')).toHaveLength(2);
    expect(t.all('ss-age').length).toBeGreaterThan(0);
  });

  it('renders a hostile MOTD as literal text', async () => {
    const t = await render({
      seed: threeTargets,
      prepare: (api) => threeAnswers(api, ['<img src=x onerror=alert(1)>']),
    });
    expect(t.q('ss-motd')?.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(t.el.querySelector('img')).toBeNull();
  });

  it('shows a removed access and removes it from the widget', async () => {
    const t = await render({
      seed: threeTargets,
      targetIds: ['net-1', 'gone'],
      prepare: (api) => api.respond(HTTP_OK('net-1')),
    });
    const rows = t.all('ss-row');
    expect(rows[1].textContent).toContain('Accès retiré');
    expect(rows[1].textContent).toContain('Service inconnu');
    expect(t.api.callCount).toBe(1);
    await t.click(t.q('ss-remove-missing'));
    expect(t.updateConfig).toHaveBeenCalledWith({ targetIds: ['net-1'] });
    expect(t.all('ss-row')).toHaveLength(1);
  });

  it('never probes a feed', async () => {
    const t = await render({
      seed: (repo) => repo.seed({ kind: 'feed', label: 'Flux', url: 'https://a.example/rss' }),
    });
    expect(t.api.callCount).toBe(0);
    expect(t.all('ss-row')[0].textContent).toContain('Accès retiré');
  });

  it('outside Tauri: desktop only message and no probe', async () => {
    const t = await render({
      seed: threeTargets,
      listFailure: new NetAccessError('unavailable', 'x'),
    });
    expect(t.q('ss-desktop-only')?.textContent).toContain('uniquement dans l');
    expect(t.api.callCount).toBe(0);
  });

  it('inside Tauri, unavailable shows the restore-or-outside wording', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    try {
      const t = await render({
        seed: threeTargets,
        listFailure: new NetAccessError('unavailable', 'x'),
      });
      expect(t.q('ss-desktop-only')?.textContent).toContain('restauration en attente');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a list read error offers a retry', async () => {
    const t = await render({
      seed: threeTargets,
      prepare: threeAnswers,
      listFailure: new NetAccessError('busy', 'x'),
    });
    expect(t.q('ss-load-error')).not.toBeNull();
    await t.click(t.q('ss-retry'));
    expect(t.q('ss-load-error')).toBeNull();
    expect(t.all('ss-row')).toHaveLength(3);
  });

  it('refresh probes each target and is aria-disabled, not disabled, during the call', async () => {
    const t = await render({
      seed: threeTargets,
      prepare: threeAnswers,
    });
    expect(t.api.callCount).toBe(3);
    const button = t.q<HTMLButtonElement>('ss-refresh');
    await t.click(button);
    expect(t.api.callCount).toBe(6);
    expect(button?.disabled).toBe(false);
    expect(button?.getAttribute('aria-disabled')).toBe('true');
    expect(button?.getAttribute('aria-busy')).toBe('true');
    await t.click(button);
    expect(t.api.callCount).toBe(6);
    t.api.resolveNext(HTTP_OK('net-1'));
    t.api.resolveNext(HTTP_OK('net-2'));
    t.api.resolveNext(HTTP_OK('net-3'));
    await t.settle();
    expect(button?.getAttribute('aria-disabled')).toBe('false');
  });

  it('pauses while the window is hidden and resumes the late targets when visible', async () => {
    const t = await render({ seed: threeTargets, prepare: threeAnswers });
    expect(t.api.callCount).toBe(3);
    setVisibility('hidden');
    await t.settle();
    t.clock.advance(10 * MIN);
    await t.settle(10 * MIN);
    expect(t.api.callCount).toBe(3);
    setVisibility('visible');
    await t.settle();
    expect(t.api.callCount).toBe(6);
  });

  it('announces a change of level after one second, not the first result', async () => {
    const t = await render({
      seed: (repo) =>
        repo.seed({
          kind: 'http_probe',
          scope: 'lan',
          label: 'OpenMediaVault',
          url: 'http://192.168.0.253/',
          host: '192.168.0.253',
        }),
      prepare: (api) => api.respond(HTTP_OK('net-1')),
    });
    await t.settle(2000);
    expect(t.text('ss-announce')).toBe('');
    t.api.respond(REFUSED('net-1'));
    await t.click(t.q('ss-refresh'));
    expect(t.text('ss-announce')).toBe('');
    await t.settle(1000);
    expect(t.text('ss-announce')).toBe('OpenMediaVault : Hors ligne.');
    expect(t.q('ss-announce')?.getAttribute('role')).toBe('status');
  });

  it('opens the panel and gives the focus back to the button on Escape', async () => {
    const t = await render({ seed: threeTargets, prepare: threeAnswers });
    const settings = t.q<HTMLButtonElement>('ss-settings');
    settings?.focus();
    await t.click(settings);
    expect(t.q('ss-panel')).not.toBeNull();
    expect(document.activeElement).toBe(t.q('ss-panel-back'));
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await t.settle();
    expect(t.q('ss-panel')).toBeNull();
    expect(document.activeElement).toBe(t.q('ss-settings'));
  });

  it('a second instance shows the cached result at once, without a new call', async () => {
    const t = await render({
      seed: (repo) =>
        repo.seed({
          kind: 'http_probe',
          label: 'NAS',
          url: 'http://192.168.0.253/',
          host: '192.168.0.253',
        }),
      prepare: (api) => api.respond(fakeProbeResultPayload('net-1', { checkedAt: NOON })),
    });
    expect(t.api.callCount).toBe(1);
    const second = t.mount();
    await vi.advanceTimersByTimeAsync(0);
    second.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    second.detectChanges();
    const row = (second.nativeElement as HTMLElement).querySelector('[data-testid="ss-row"]');
    expect(row?.getAttribute('data-level')).toBe('online');
    expect(t.api.callCount).toBe(1);
  });

  function nas(repo: FakeNetAccessRepository): void {
    repo.seed({
      kind: 'http_probe',
      scope: 'lan',
      label: 'NAS',
      url: 'http://192.168.0.253/',
      host: '192.168.0.253',
    });
  }

  it('shows no age label for a fresh result, even when it is newer than the last tick', async () => {
    const fresh = await render({ seed: nas, prepare: (api) => api.respond(HTTP_OK('net-1')) });
    expect(fresh.q('ss-age')).toBeNull();
    TestBed.resetTestingModule();
    document.body.replaceChildren();
    const ahead = await render({
      seed: nas,
      prepare: (api) =>
        api.respond(fakeProbeResultPayload('net-1', { checkedAt: '2026-10-21T10:00:20.000Z' })),
    });
    expect(ahead.q('ss-age')).toBeNull();
  });

  it('shows the age in attention tone once the result is older than twice the interval', async () => {
    const t = await render({ seed: nas, prepare: (api) => api.respond(HTTP_OK('net-1')) });
    t.clock.advance(4 * MIN);
    await t.settle(4 * MIN);
    const age = t.q('ss-age');
    expect(age?.className).toContain('text-attention');
    expect(age?.textContent).toContain('Donnée ancienne');
    expect(age?.textContent).toContain('Vérifié il y a 4 minutes');
  });

  it('shows a dated label once the result is older than 30 days', async () => {
    const t = await render({
      seed: nas,
      prepare: (api) =>
        api.respond(fakeProbeResultPayload('net-1', { checkedAt: '2026-09-01T10:00:00.000Z' })),
    });
    const age = t.q('ss-age');
    expect(age?.textContent).toContain('Vérifié le ');
    expect(age?.textContent).toContain('2026');
    expect(age?.textContent).not.toContain('Vérifié 0');
  });

  it('pauses when offline and resumes when back online', async () => {
    const t = await render({ seed: threeTargets, prepare: threeAnswers });
    window.dispatchEvent(new Event('offline'));
    t.clock.advance(10 * MIN);
    await t.settle(10 * MIN);
    expect(t.api.callCount).toBe(3);
    window.dispatchEvent(new Event('online'));
    await t.settle();
    expect(t.api.callCount).toBe(6);
  });

  it('announces at most three changes, then the number of the others', async () => {
    const t = await render({
      seed: (repo) => {
        for (let i = 1; i <= 5; i++) {
          repo.seed({ kind: 'tcp_probe', label: `S${i}`, host: 'example.com', port: 22 });
        }
      },
      prepare: (api) => {
        for (let i = 1; i <= 5; i++) api.respond(HTTP_OK(`net-${i}`));
        for (let i = 1; i <= 5; i++) api.respond(REFUSED(`net-${i}`));
      },
    });
    await t.click(t.q('ss-refresh'));
    await t.settle(1000);
    expect(t.text('ss-announce')).toBe(
      'S1 : Hors ligne. S2 : Hors ligne. S3 : Hors ligne. Et 2 autres changements.',
    );
  });

  it('leaves no timer behind after destroy, even with an announcement pending', async () => {
    const t = await render({
      seed: nas,
      prepare: (api) => {
        api.respond(HTTP_OK('net-1'));
        api.respond(REFUSED('net-1'));
      },
    });
    await t.click(t.q('ss-refresh'));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    t.fixture.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('announces nothing while the window is hidden', async () => {
    const t = await render({
      seed: nas,
      prepare: (api) => {
        api.respond(HTTP_OK('net-1'));
        api.respond(REFUSED('net-1'));
      },
    });
    setVisibility('hidden');
    await t.click(t.q('ss-refresh'));
    await t.settle(1000);
    expect(t.text('ss-announce')).toBe('');
  });
});
