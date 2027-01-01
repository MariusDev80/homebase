import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AppLauncherService } from '../../core/apps';
import { provideAppI18n } from '../../core/i18n';
import {
  FakeAppLauncherRepository,
  TINY_PNG_BASE64,
  fakeAppId,
} from '../../core/testing/fake-app-launcher.repository';
import { WIDGET_CONTEXT } from '../../core/widgets';
import type { WidgetContext } from '../../core/widgets';
import { AppLauncherError } from '../../data/app-launchers';
import { AppsComponent } from './apps.component';
import type { AppsConfig } from './apps.config';

interface Options {
  appIds?: string[];
  seed?: (repo: FakeAppLauncherRepository) => void;
}

async function render(options: Options = {}) {
  const repo = new FakeAppLauncherRepository();
  options.seed?.(repo);
  const launch = vi.fn<(ctx: unknown, id: string) => Promise<void>>(() => Promise.resolve());
  const service = { list: () => repo.list(), launch };
  const config = signal<AppsConfig>({ appIds: options.appIds ?? repo.apps.map((a) => a.id) });
  const updateConfig = vi.fn((next: AppsConfig): Promise<void> => {
    config.set(next);
    return Promise.resolve();
  });
  const ctx: WidgetContext<AppsConfig> = {
    instanceId: 'inst-1',
    type: 'apps',
    config,
    size: signal({ w: 3, h: 3 }),
    permissions: new Set(['launch-apps']),
    updateConfig,
  };
  TestBed.configureTestingModule({
    providers: [
      provideAppI18n(),
      provideRouter([]),
      { provide: WIDGET_CONTEXT, useValue: ctx },
      { provide: AppLauncherService, useValue: service },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(AppsComponent);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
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
  return { fixture, el, repo, ctx, launch, config, updateConfig, q, all, text, settle, click };
}

describe('AppsComponent', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('shows the empty state when nothing is chosen, and opens the panel from it', async () => {
    const t = await render({ appIds: [], seed: (r) => r.seed({ label: 'Notes' }) });
    expect(t.q('apps-empty')).not.toBeNull();
    await t.click(t.q('apps-choose'));
    expect(t.q('apps-panel')).not.toBeNull();
  });

  it('opens its settings from the cog', async () => {
    const t = await render({ seed: (r) => r.seed({ label: 'Notes' }) });
    await t.click(t.q('apps-settings'));
    expect(t.q('apps-panel')).not.toBeNull();
  });

  it('lists the chosen programs in the order of the config and ignores absent ids', async () => {
    const t = await render({
      appIds: [fakeAppId(2), 'gone', fakeAppId(1)],
      seed: (r) => {
        r.seed({ label: 'Alpha' });
        r.seed({ label: 'Beta' });
        r.seed({ label: 'Gamma' });
      },
    });
    const labels = t.all('apps-row').map((row) => row.querySelector('bdi')?.textContent);
    expect(labels).toEqual(['Beta', 'Alpha']);
  });

  it('launches through the service with the widget context and the id, then confirms for two seconds', async () => {
    const t = await render({ seed: (r) => r.seed({ label: 'Notes' }) });
    await t.click(t.q('apps-launch'));
    expect(t.launch).toHaveBeenCalledExactlyOnceWith(t.ctx, fakeAppId(1));
    expect(t.text('apps-launched')).toContain('Notes');
    expect(t.text('apps-launched')).toContain('lancement demandé');
    expect(t.text('apps-announce')).toContain('lancement demandé');
    await t.settle(2000);
    expect(t.q('apps-launched')).toBeNull();
  });

  it('shows throttled and window_hidden messages', async () => {
    const t = await render({ seed: (r) => r.seed({ label: 'Notes' }) });
    t.launch.mockRejectedValueOnce(new AppLauncherError('throttled', 'x', { retryAfterMs: 400 }));
    await t.click(t.q('apps-launch'));
    expect(t.text('apps-failure')).toContain('Lancement déjà demandé');
    expect(t.q('apps-failure')?.classList.contains('flash-attention')).toBe(true);
    t.launch.mockRejectedValueOnce(new AppLauncherError('window_hidden', 'x'));
    await t.click(t.q('apps-launch'));
    expect(t.text('apps-failure')).toContain('Affichez la fenêtre de Homebase');
  });

  it('shows a danger message for a failed launch and reads the list again when stale', async () => {
    const t = await render({ seed: (r) => r.seed({ label: 'Notes' }) });
    t.launch.mockRejectedValueOnce(new AppLauncherError('launch_failed', 'x'));
    await t.click(t.q('apps-launch'));
    expect(t.text('apps-failure')).toContain("Windows n'a pas pu lancer");
    expect(t.q('apps-failure')?.classList.contains('flash-danger')).toBe(true);

    const lists = () => t.repo.calls.filter((c) => c.method === 'list').length;
    const before = lists();
    t.repo.apps[0] = { ...t.repo.apps[0], status: 'changed' };
    t.launch.mockRejectedValueOnce(new AppLauncherError('changed', 'x'));
    await t.click(t.q('apps-launch'));
    expect(lists()).toBe(before + 1);
    expect(t.q('apps-launch')).toBeNull();
    expect(t.q('apps-verify')).not.toBeNull();
  });

  it('links a changed or unconfirmed program to Settings, never launching it', async () => {
    const t = await render({
      seed: (r) => {
        r.seed({ label: 'Changed', status: 'changed' });
        r.seed({ label: 'Pending', status: 'unconfirmed' });
      },
    });
    const links = t.all('apps-verify');
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      `/settings?app=${fakeAppId(1)}#apps`,
      `/settings?app=${fakeAppId(2)}#apps`,
    ]);
    expect(links[0].textContent?.trim()).toBe('Vérifier dans Réglages');
    expect(links[0].getAttribute('aria-label')).toBe('Vérifier \u2068Changed\u2069 dans Réglages');
    expect(t.all('apps-launch')).toEqual([]);
    expect(t.launch).not.toHaveBeenCalled();
  });

  it('shows a missing or invalid program as text with a link to Settings', async () => {
    const t = await render({
      seed: (r) => {
        r.seed({ label: 'Gone', status: 'missing' });
        r.seed({ label: 'Odd', status: 'invalid' });
      },
    });
    expect(t.all('apps-state').map((s) => s.textContent?.trim())).toEqual([
      'Introuvable',
      'Non pris en charge',
    ]);
    expect(t.all('apps-open-settings').map((a) => a.getAttribute('href'))).toEqual([
      '/settings#apps',
      '/settings#apps',
    ]);
    expect(t.all('apps-launch')).toEqual([]);
  });

  it('renders the icon as an image of the PNG data URL, else the initial', async () => {
    const t = await render({
      seed: (r) => {
        r.seed({ label: 'Iconic', iconPng: TINY_PNG_BASE64 });
        r.seed({ label: 'Plain' });
      },
    });
    const img = t.q<HTMLImageElement>('app-icon');
    expect(img?.getAttribute('src')).toBe(`data:image/png;base64,${TINY_PNG_BASE64}`);
    expect(img?.getAttribute('alt')).toBe('');
    expect(t.all('app-initial').map((s) => s.textContent?.trim())).toEqual(['P']);
    img?.dispatchEvent(new Event('error'));
    await t.settle();
    expect(t.q('app-icon')).toBeNull();
    expect(t.all('app-initial').map((s) => s.textContent?.trim())).toEqual(['I', 'P']);
  });

  it('isolates the label for bidi', async () => {
    const t = await render({ seed: (r) => r.seed({ label: 'abc' }) });
    expect(t.el.querySelector('[data-testid="apps-row"] bdi')?.textContent).toBe('abc');
    expect(t.q('apps-launch')?.getAttribute('aria-label')).toBe('Lancer \u2068abc\u2069');
  });

  it('is desktop-only outside Tauri', async () => {
    const repo = new FakeAppLauncherRepository();
    repo.nextFailure = new AppLauncherError('unavailable', 'no tauri');
    const t = await renderWith(repo);
    expect(t.q('apps-desktop-only')).not.toBeNull();
  });

  it('inside Tauri, unavailable shows the restore-or-outside wording', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    try {
      const repo = new FakeAppLauncherRepository();
      repo.nextFailure = new AppLauncherError('unavailable', 'restore pending');
      const t = await renderWith(repo);
      expect(t.q('apps-desktop-only')?.textContent).toContain('restauration en attente');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows a retryable error when the list fails', async () => {
    const repo = new FakeAppLauncherRepository();
    repo.nextFailure = new AppLauncherError('storage', 'boom');
    const t = await renderWith(repo);
    expect(t.q('apps-load-error')).not.toBeNull();
    await t.click(t.q('apps-retry'));
    expect(t.q('apps-load-error')).toBeNull();
    expect(t.q('apps-none-allowed')).not.toBeNull();
  });

  it('shows "none allowed" with a link to Settings when no program is consented', async () => {
    const t = await render({ appIds: [] });
    expect(t.q('apps-none-allowed')).not.toBeNull();
    expect(t.q('apps-empty')).toBeNull();
    expect(t.q('apps-choose')).toBeNull();
    expect(t.q('apps-open-settings-empty')?.getAttribute('href')).toBe('/settings#apps');
  });

  it('ignores a second click while a launch is pending', async () => {
    const t = await render({ seed: (r) => r.seed({ label: 'Notes' }) });
    let release: () => void = () => undefined;
    t.launch.mockReturnValueOnce(new Promise<void>((resolve) => (release = resolve)));
    t.q('apps-launch')?.click();
    await t.settle();
    t.q('apps-launch')?.click();
    await t.settle();
    expect(t.launch).toHaveBeenCalledTimes(1);
    release();
    await t.settle();
    await t.click(t.q('apps-launch'));
    expect(t.launch).toHaveBeenCalledTimes(2);
  });

  it('reads the list again on window focus when ready, not otherwise', async () => {
    const t = await render({ seed: (r) => r.seed({ label: 'Notes' }) });
    const lists = () => t.repo.calls.filter((c) => c.method === 'list').length;
    expect(lists()).toBe(1);
    window.dispatchEvent(new Event('focus'));
    await t.settle();
    expect(lists()).toBe(2);
  });

  it('does not read the list again on focus while in error', async () => {
    const repo = new FakeAppLauncherRepository();
    repo.nextFailure = new AppLauncherError('storage', 'boom');
    const failed = await renderWith(repo);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(failed.q('apps-load-error')).not.toBeNull();
    expect(repo.calls.filter((c) => c.method === 'list')).toHaveLength(1);
  });

  it('isolates the label in the launch notice and in the tooltip of an unavailable program', async () => {
    const t = await render({
      seed: (r) => {
        r.seed({ label: 'Notes' });
        r.seed({ label: 'Gone', status: 'missing' });
      },
    });
    await t.click(t.q('apps-launch'));
    expect(t.q('apps-launched')?.textContent).toContain('\u2068Notes\u2069 : lancement demandé');
    expect(t.q('apps-announce')?.textContent).toContain('\u2068Notes\u2069');
    expect(t.q('apps-label')?.parentElement?.getAttribute('title')).toBe('\u2068Gone\u2069');
  });

  it('renders a repeated failure as a new alert so it is announced again', async () => {
    const t = await render({ seed: (r) => r.seed({ label: 'Notes' }) });
    t.launch.mockRejectedValue(new AppLauncherError('throttled', 'x', { retryAfterMs: 400 }));
    await t.click(t.q('apps-launch'));
    const first = t.q('apps-failure');
    await t.click(t.q('apps-launch'));
    const second = t.q('apps-failure');
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
  });

  it('closes the panel on Escape and puts the focus back on the opener', async () => {
    const t = await render({ appIds: [], seed: (r) => r.seed({ label: 'Notes' }) });
    await t.click(t.q('apps-choose'));
    t.q('apps-panel')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await t.settle();
    expect(t.q('apps-panel')).toBeNull();
    expect(document.activeElement).toBe(t.q('apps-choose'));
  });
});

async function renderWith(repo: FakeAppLauncherRepository) {
  const config = signal<AppsConfig>({ appIds: [] });
  const ctx: WidgetContext<AppsConfig> = {
    instanceId: 'inst-1',
    type: 'apps',
    config,
    size: signal({ w: 3, h: 3 }),
    permissions: new Set(['launch-apps']),
    updateConfig: () => Promise.resolve(),
  };
  TestBed.configureTestingModule({
    providers: [
      provideAppI18n(),
      provideRouter([]),
      { provide: WIDGET_CONTEXT, useValue: ctx },
      { provide: AppLauncherService, useValue: { list: () => repo.list(), launch: vi.fn() } },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(AppsComponent);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
  const settle = async () => {
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };
  await settle();
  const click = async (target: HTMLElement | null) => {
    target?.click();
    await settle();
  };
  return { q, click };
}
