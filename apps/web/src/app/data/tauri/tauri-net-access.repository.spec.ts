import { invoke, isTauri } from '@tauri-apps/api/core';
import { NetAccessError, NET_ACCESS_ERROR_KINDS } from '../net-access';
import { TauriNetAccessRepository } from './tauri-net-access.repository';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

const DTO = {
  id: 'a1',
  kind: 'http_probe',
  scope: 'lan',
  label: 'NAS',
  url: 'http://192.168.0.253/',
  host: '192.168.0.253',
  port: null,
  consentedAt: '2026-12-10T10:00:00.000Z',
  createdAt: '2026-12-10T10:00:00.000Z',
  updatedAt: '2026-12-10T10:00:00.000Z',
};

describe('TauriNetAccessRepository', () => {
  let repo: TauriNetAccessRepository;

  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue(DTO);
    vi.mocked(isTauri).mockReturnValue(true);
    repo = new TauriNetAccessRepository(() => 'generated-id');
  });

  it('list calls net_target_list and returns the checked targets', async () => {
    vi.mocked(invoke).mockResolvedValue([DTO]);
    expect(await repo.list()).toEqual([DTO]);
    expect(invoke).toHaveBeenCalledWith('net_target_list', undefined);
  });

  it('request generates the id and sends the exact wire input', async () => {
    const result = await repo.request({
      kind: 'http_probe',
      url: 'http://192.168.0.253:80/',
      label: 'NAS',
    });
    expect(result.id).toBe('a1');
    expect(invoke).toHaveBeenCalledWith('net_target_request', {
      id: 'generated-id',
      input: { kind: 'http_probe', url: 'http://192.168.0.253:80/', label: 'NAS' },
    });
  });

  it('never sends a scope nor a label key when absent', async () => {
    await repo.request({ kind: 'tcp_probe', host: 'example.com', port: 22, scope: 'lan' } as never);
    expect(invoke).toHaveBeenLastCalledWith('net_target_request', {
      id: 'generated-id',
      input: { kind: 'tcp_probe', host: 'example.com', port: 22 },
    });
  });

  it('sends a Minecraft probe input as host and port, and reads a Minecraft DTO', async () => {
    vi.mocked(invoke).mockResolvedValue({
      ...DTO,
      kind: 'minecraft_probe',
      url: null,
      host: 'mc.example.com',
      port: 25565,
    });
    const result = await repo.request({
      kind: 'minecraft_probe',
      host: 'mc.example.com',
      port: 25565,
      label: 'Survie',
    });
    expect(result).toMatchObject({ kind: 'minecraft_probe', port: 25565, url: null });
    expect(invoke).toHaveBeenLastCalledWith('net_target_request', {
      id: 'generated-id',
      input: { kind: 'minecraft_probe', host: 'mc.example.com', port: 25565, label: 'Survie' },
    });
    await repo.update('a1', { kind: 'minecraft_probe', host: 'mc.example.com', port: 25566 });
    expect(invoke).toHaveBeenLastCalledWith('net_target_update', {
      id: 'a1',
      input: { kind: 'minecraft_probe', host: 'mc.example.com', port: 25566 },
    });
  });

  it('rejects a DTO of an unknown kind with corrupt_data', async () => {
    vi.mocked(invoke).mockResolvedValue([{ ...DTO, kind: 'minecraft' }]);
    await expect(repo.list()).rejects.toMatchObject({ kind: 'corrupt_data' });
  });

  it('update, rename and remove use their commands and arguments', async () => {
    await repo.update('a1', { kind: 'feed', url: 'https://example.com/rss' });
    expect(invoke).toHaveBeenLastCalledWith('net_target_update', {
      id: 'a1',
      input: { kind: 'feed', url: 'https://example.com/rss' },
    });
    await repo.rename('a1', 'Box');
    expect(invoke).toHaveBeenLastCalledWith('net_target_rename', { id: 'a1', label: 'Box' });
    vi.mocked(invoke).mockResolvedValue(null);
    await expect(repo.remove('a1')).resolves.toBeUndefined();
    expect(invoke).toHaveBeenLastCalledWith('net_target_delete', { id: 'a1' });
  });

  it('keeps every known kind and its details', async () => {
    const kinds = NET_ACCESS_ERROR_KINDS.filter((k) => k !== 'corrupt_data' && k !== 'unknown');
    for (const kind of kinds) {
      vi.mocked(invoke).mockRejectedValueOnce({ kind });
      await expect(repo.list()).rejects.toMatchObject({ name: 'NetAccessError', kind });
    }
    vi.mocked(invoke).mockRejectedValueOnce({ kind: 'forbidden_url', reason: 'lan_not_allowed' });
    await expect(repo.list()).rejects.toMatchObject({
      kind: 'forbidden_url',
      reason: 'lan_not_allowed',
    });
    vi.mocked(invoke).mockRejectedValueOnce({ kind: 'dialog_busy', retryAfterMs: 10000 });
    await expect(repo.list()).rejects.toMatchObject({ kind: 'dialog_busy', retryAfterMs: 10000 });
    vi.mocked(invoke).mockRejectedValueOnce({ kind: 'already_exists', id: 'other' });
    await expect(repo.list()).rejects.toMatchObject({
      kind: 'already_exists',
      existingId: 'other',
    });
    vi.mocked(invoke).mockRejectedValueOnce({ kind: 'invalid_input', field: 'id' });
    await expect(repo.list()).rejects.toMatchObject({ kind: 'invalid_input', field: 'id' });
  });

  it('falls back to a generic reason for an unknown forbidden_url reason', async () => {
    vi.mocked(invoke).mockRejectedValueOnce({ kind: 'forbidden_url', reason: 'brand_new' });
    await expect(repo.list()).rejects.toMatchObject({ kind: 'forbidden_url', reason: 'invalid' });
  });

  it('translates an "invalid args" rejection to invalid_input', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(
      'invalid args `input` for command `net_target_request`: unknown field `scope`',
    );
    await expect(repo.request({ kind: 'feed', url: 'https://a.example/' })).rejects.toMatchObject({
      kind: 'invalid_input',
    });
  });

  it('maps anything else to unknown', async () => {
    vi.mocked(invoke).mockRejectedValueOnce({ kind: 'something_new' });
    await expect(repo.list()).rejects.toMatchObject({ kind: 'unknown' });
    vi.mocked(invoke).mockRejectedValueOnce(new Error('boom'));
    await expect(repo.list()).rejects.toBeInstanceOf(NetAccessError);
  });

  it('is unavailable outside Tauri and makes no call', async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    await expect(repo.list()).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(repo.remove('a1')).rejects.toMatchObject({ kind: 'unavailable' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('rejects an unexpected DTO with corrupt_data', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ ...DTO, scope: 'moon' });
    await expect(repo.request({ kind: 'feed', url: 'https://a.example/' })).rejects.toMatchObject({
      kind: 'corrupt_data',
    });
    vi.mocked(invoke).mockResolvedValueOnce({ ...DTO, port: '80' });
    await expect(repo.rename('a1', 'x')).rejects.toMatchObject({ kind: 'corrupt_data' });
    vi.mocked(invoke).mockResolvedValueOnce(null);
    await expect(
      repo.update('a1', { kind: 'feed', url: 'https://a.example/' }),
    ).rejects.toMatchObject({ kind: 'corrupt_data' });
    vi.mocked(invoke).mockResolvedValueOnce({ not: 'an array' });
    await expect(repo.list()).rejects.toMatchObject({ kind: 'corrupt_data' });
    vi.mocked(invoke).mockResolvedValueOnce([{ ...DTO, url: 3 }]);
    await expect(repo.list()).rejects.toMatchObject({ kind: 'corrupt_data' });
  });

  it('getSettings calls net_settings_get and checks the shape', async () => {
    vi.mocked(invoke).mockResolvedValue({ feedIntervalMinutes: 60 });
    expect(await repo.getSettings()).toEqual({ feedIntervalMinutes: 60 });
    expect(invoke).toHaveBeenCalledWith('net_settings_get', undefined);
    for (const bad of [
      { feedIntervalMinutes: 7 },
      { feedIntervalMinutes: '30' },
      { feedIntervalMinutes: 30, extra: 1 },
      {},
      null,
    ]) {
      vi.mocked(invoke).mockResolvedValue(bad);
      await expect(repo.getSettings()).rejects.toMatchObject({ kind: 'corrupt_data' });
    }
  });

  it('setSettings sends the exact wire shape and returns the stored value', async () => {
    vi.mocked(invoke).mockResolvedValue({ feedIntervalMinutes: 15 });
    expect(await repo.setSettings({ feedIntervalMinutes: 15 })).toEqual({
      feedIntervalMinutes: 15,
    });
    expect(invoke).toHaveBeenCalledWith('net_settings_set', {
      settings: { feedIntervalMinutes: 15 },
    });
  });

  it('translates a settings rejection and works only inside Tauri', async () => {
    vi.mocked(invoke).mockRejectedValue({ kind: 'invalid_input', field: 'feedIntervalMinutes' });
    await expect(repo.setSettings({ feedIntervalMinutes: 15 })).rejects.toMatchObject({
      kind: 'invalid_input',
      field: 'feedIntervalMinutes',
    });
    vi.mocked(invoke).mockReset();
    vi.mocked(isTauri).mockReturnValue(false);
    await expect(repo.getSettings()).rejects.toMatchObject({ kind: 'unavailable' });
    expect(invoke).not.toHaveBeenCalled();
  });
});
