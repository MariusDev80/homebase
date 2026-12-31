import { invoke, isTauri } from '@tauri-apps/api/core';
import { TauriResourceLinkRepository } from './tauri-resource-link.repository';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

const ID = '00000000-0000-4000-8000-000000000001';
const AT = '2026-12-30T10:00:00.000Z';
const ROW = {
  id: ID,
  url: 'https://a.example/',
  choice: 'blocked',
  createdAt: AT,
  updatedAt: AT,
};

describe('TauriResourceLinkRepository', () => {
  let repo: TauriResourceLinkRepository;

  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(isTauri).mockReturnValue(true);
    repo = new TauriResourceLinkRepository(() => ID);
  });

  it('list, set and remove send exact arguments', async () => {
    vi.mocked(invoke).mockResolvedValue([ROW]);
    expect(await repo.list()).toEqual([ROW]);
    expect(invoke).toHaveBeenLastCalledWith('resource_link_list', {});
    vi.mocked(invoke).mockResolvedValue(ROW);
    expect(await repo.set(ROW.url, 'blocked')).toEqual(ROW);
    expect(invoke).toHaveBeenLastCalledWith('resource_link_set', {
      input: { id: ID, url: ROW.url, choice: 'blocked' },
    });
    vi.mocked(invoke).mockResolvedValue(true);
    expect(await repo.remove(ID)).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith('resource_link_delete', { id: ID });
  });

  it('revalidates responses', async () => {
    vi.mocked(invoke).mockResolvedValue({ ...ROW, choice: 'maybe' });
    await expect(repo.set(ROW.url, 'trusted')).rejects.toMatchObject({ kind: 'corrupt_data' });
  });
});
