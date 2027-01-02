import { invoke, isTauri } from '@tauri-apps/api/core';
import { TauriSoundRepository } from './tauri-sound.repository';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

describe('TauriSoundRepository', () => {
  const repo = new TauriSoundRepository();

  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue(null);
    vi.mocked(isTauri).mockReturnValue(true);
  });

  it('calls the six commands of the contract', async () => {
    await repo.state();
    expect(invoke).toHaveBeenLastCalledWith('sound_state', undefined);
    await repo.stop();
    expect(invoke).toHaveBeenLastCalledWith('sound_stop', undefined);
    await repo.setMuted(true);
    expect(invoke).toHaveBeenLastCalledWith('sound_set_muted', { muted: true });
    await repo.setVolume(70);
    expect(invoke).toHaveBeenLastCalledWith('sound_set_volume', { volume: 70 });
    vi.mocked(invoke).mockResolvedValueOnce('ringing');
    expect(await repo.test(30)).toBe('ringing');
    expect(invoke).toHaveBeenLastCalledWith('sound_test', { volume: 30 });
    const items = [{ kind: 'session', id: 's1' }] as const;
    await repo.close(items);
    expect(invoke).toHaveBeenLastCalledWith('sound_close', { items });
  });

  it('answers a DataError for a command that does not exist', async () => {
    vi.mocked(invoke).mockRejectedValue('Command sound_state not found');
    await expect(repo.state()).rejects.toMatchObject({ name: 'DataError', kind: 'unknown' });
  });

  it('is unavailable outside Tauri', async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    await expect(repo.stop()).rejects.toMatchObject({ kind: 'unavailable' });
    expect(invoke).not.toHaveBeenCalled();
  });
});
