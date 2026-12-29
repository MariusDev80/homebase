import { TestBed } from '@angular/core/testing';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { AppLauncherError } from '../../data/app-launchers';
import { APP_LAUNCHER_REPOSITORY } from '../../data/app-launchers.tokens';
import { FakeAppLauncherRepository, fakeAppId } from '../testing/fake-app-launcher.repository';
import { WidgetPermissionError } from '../widgets';
import type { WidgetContext } from '../widgets';
import { AppLauncherService } from './app-launcher.service';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

const allowed: Pick<WidgetContext, 'type' | 'permissions'> = {
  type: 'apps',
  permissions: new Set(['launch-apps']),
};
const denied: Pick<WidgetContext, 'type' | 'permissions'> = {
  type: 'apps',
  permissions: new Set(['open-url']),
};

function setup() {
  const repo = new FakeAppLauncherRepository();
  TestBed.configureTestingModule({
    providers: [{ provide: APP_LAUNCHER_REPOSITORY, useValue: repo }],
  });
  return { repo, service: TestBed.inject(AppLauncherService) };
}

describe('AppLauncherService', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue(undefined);
    vi.mocked(isTauri).mockReturnValue(true);
  });

  it('requires launch-apps on list and launch, before any call', async () => {
    const { repo, service } = setup();
    await expect(service.list(denied)).rejects.toBeInstanceOf(WidgetPermissionError);
    await expect(service.launch(denied, fakeAppId(1))).rejects.toBeInstanceOf(
      WidgetPermissionError,
    );
    expect(repo.calls).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('lists through the repository', async () => {
    const { repo, service } = setup();
    repo.seed({ label: 'Notes' });
    expect((await service.list(allowed)).map((app) => app.label)).toEqual(['Notes']);
  });

  it('launches with exactly { id }', async () => {
    const { service } = setup();
    await service.launch(allowed, fakeAppId(1));
    expect(vi.mocked(invoke).mock.calls).toEqual([['app_launcher_launch', { id: fakeAppId(1) }]]);
  });

  it('translates a rejection of Rust', async () => {
    const { service } = setup();
    vi.mocked(invoke).mockRejectedValue({ kind: 'throttled', retryAfterMs: 400 });
    await expect(service.launch(allowed, fakeAppId(1))).rejects.toMatchObject({
      kind: 'throttled',
      retryAfterMs: 400,
    });
    vi.mocked(invoke).mockRejectedValue({ kind: 'window_hidden' });
    await expect(service.launch(allowed, fakeAppId(1))).rejects.toMatchObject({
      kind: 'window_hidden',
    });
  });

  it('is unavailable outside Tauri, without any call', async () => {
    const { service } = setup();
    vi.mocked(isTauri).mockReturnValue(false);
    await expect(service.launch(allowed, fakeAppId(1))).rejects.toBeInstanceOf(AppLauncherError);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('exposes no other public method', () => {
    const { service } = setup();
    const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(service))
      .filter((name) => name !== 'constructor')
      .sort();
    expect(methods).toEqual(['launch', 'list']);
  });
});
