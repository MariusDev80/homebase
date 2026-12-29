import { TestBed } from '@angular/core/testing';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { FEED_API } from './feed-api';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

describe('FEED_API', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue('raw');
    vi.mocked(isTauri).mockReturnValue(true);
  });

  it('sends only the target id (never a URL, host or port)', async () => {
    const api = TestBed.inject(FEED_API);
    await api.fetch('t1', true);
    await api.items('t1');
    await api.setFilter('t1', { authors: ['a'], titleContains: ['b'] });
    await api.setFilter('t1', null);
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ['feed_fetch', { targetId: 't1', force: true }],
      ['feed_items', { targetId: 't1' }],
      ['feed_filter_set', { targetId: 't1', filter: { authors: ['a'], titleContains: ['b'] } }],
      ['feed_filter_set', { targetId: 't1', filter: null }],
    ]);
  });

  it('returns the payload unvalidated and the rejection untouched', async () => {
    const api = TestBed.inject(FEED_API);
    expect(await api.items('t1')).toBe('raw');
    vi.mocked(invoke).mockRejectedValue({ kind: 'timeout' });
    await expect(api.fetch('t1', false)).rejects.toEqual({ kind: 'timeout' });
  });

  it('rejects with unavailable outside Tauri, without calling invoke', async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    const api = TestBed.inject(FEED_API);
    await expect(api.fetch('t1', false)).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(api.items('t1')).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(api.setFilter('t1', null)).rejects.toMatchObject({ kind: 'unavailable' });
    expect(invoke).not.toHaveBeenCalled();
  });
});
