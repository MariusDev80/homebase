import { invoke, isTauri } from '@tauri-apps/api/core';
import { AppLauncherError } from '../app-launchers';
import { TauriAppLauncherRepository } from './tauri-app-launcher.repository';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

const DTO = {
  id: '11111111-1111-4111-8111-111111111111',
  label: 'Bloc-notes',
  path: 'C:\\Windows\\notepad.exe',
  fileName: 'notepad.exe',
  status: 'ready',
  iconPng: null,
  consentedAt: '2026-12-10T10:00:00.000Z',
  createdAt: '2026-12-10T10:00:00.000Z',
  updatedAt: '2026-12-10T10:00:00.000Z',
};
const ID = DTO.id;

async function failure(promise: Promise<unknown>): Promise<AppLauncherError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppLauncherError) return error;
    throw error;
  }
  throw new Error('did not reject');
}

describe('TauriAppLauncherRepository', () => {
  let repo: TauriAppLauncherRepository;

  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue(DTO);
    vi.mocked(isTauri).mockReturnValue(true);
    repo = new TauriAppLauncherRepository(() => 'generated-id');
  });

  it('list calls app_launcher_list and returns the checked programs', async () => {
    vi.mocked(invoke).mockResolvedValue([DTO]);
    expect(await repo.list()).toEqual([DTO]);
    expect(invoke).toHaveBeenCalledWith('app_launcher_list', undefined);
  });

  it('request sends the generated id and the time zone, never a path', async () => {
    await repo.request('Europe/Paris');
    expect(invoke).toHaveBeenCalledWith('app_launcher_request', {
      id: 'generated-id',
      timeZone: 'Europe/Paris',
    });
  });

  it('reconfirm, rename and remove send exactly their arguments', async () => {
    await repo.reconfirm(ID, 'Europe/Paris');
    await repo.rename(ID, 'Notes');
    vi.mocked(invoke).mockResolvedValue(undefined);
    await repo.remove(ID);
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ['app_launcher_reconfirm', { id: ID, timeZone: 'Europe/Paris' }],
      ['app_launcher_rename', { id: ID, label: 'Notes' }],
      ['app_launcher_delete', { id: ID }],
    ]);
  });

  it('translates a rejection of Rust', async () => {
    vi.mocked(invoke).mockRejectedValue({ kind: 'unsupported_file', reason: 'network' });
    expect(await failure(repo.request('UTC'))).toMatchObject({
      kind: 'unsupported_file',
      reason: 'network',
    });
    vi.mocked(invoke).mockRejectedValue({ kind: 'dialog_busy', retryAfterMs: 8000 });
    expect(await failure(repo.reconfirm(ID, 'UTC'))).toMatchObject({
      kind: 'dialog_busy',
      retryAfterMs: 8000,
    });
  });

  it('rejects a response of the wrong shape with corrupt_data', async () => {
    vi.mocked(invoke).mockResolvedValue({ ...DTO, consentMac: 'x' });
    expect((await failure(repo.rename(ID, 'x'))).kind).toBe('corrupt_data');
    vi.mocked(invoke).mockResolvedValue('nope');
    expect((await failure(repo.list())).kind).toBe('corrupt_data');
  });

  it('is unavailable outside Tauri, without any call', async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    expect((await failure(repo.list())).kind).toBe('unavailable');
    expect((await failure(repo.request('UTC'))).kind).toBe('unavailable');
    expect(invoke).not.toHaveBeenCalled();
  });
});
