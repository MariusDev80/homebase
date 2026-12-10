import { TestBed } from '@angular/core/testing';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { PROBE_API } from './probe-api';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

describe('PROBE_API', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue('raw');
    vi.mocked(isTauri).mockReturnValue(true);
  });

  it('sends only the target id (never a URL, host or port)', async () => {
    await TestBed.inject(PROBE_API).run('t1');
    expect(vi.mocked(invoke).mock.calls).toEqual([['probe_run', { targetId: 't1' }]]);
  });

  it('returns the payload unvalidated and the rejection untouched', async () => {
    const api = TestBed.inject(PROBE_API);
    expect(await api.run('t1')).toBe('raw');
    vi.mocked(invoke).mockRejectedValue({ kind: 'busy' });
    await expect(api.run('t1')).rejects.toEqual({ kind: 'busy' });
  });

  it('rejects with unavailable outside Tauri, without calling invoke', async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    await expect(TestBed.inject(PROBE_API).run('t1')).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});
