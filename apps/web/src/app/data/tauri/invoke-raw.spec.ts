import { invoke, isTauri } from '@tauri-apps/api/core';
import { invokeRaw } from './invoke-raw';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

describe('invokeRaw (CA-R4-4)', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    vi.mocked(isTauri).mockReturnValue(true);
  });

  it('passes the bytes and the headers as given and returns the result', async () => {
    vi.mocked(invoke).mockResolvedValue('ok');
    const bytes = new Uint8Array([1, 2, 3]);
    await expect(invokeRaw('cmd', bytes, { 'x-a': '1' })).resolves.toBe('ok');
    expect(invoke).toHaveBeenCalledWith('cmd', bytes, { headers: { 'x-a': '1' } });
    expect(vi.mocked(invoke).mock.calls[0][1]).toBe(bytes);
  });

  it('translates the Rust error', async () => {
    const rustError = { kind: 'storage' };
    vi.mocked(invoke).mockRejectedValue(rustError);
    await expect(invokeRaw('cmd', new Uint8Array(), {})).rejects.toMatchObject({
      name: 'DataError',
      kind: 'storage',
      cause: rustError,
    });
  });

  it('is unavailable outside Tauri and never calls invoke', async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    await expect(invokeRaw('cmd', new Uint8Array(), {})).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});
