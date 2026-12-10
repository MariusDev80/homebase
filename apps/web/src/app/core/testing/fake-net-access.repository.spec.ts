import { NetAccessError } from '../../data/net-access';
import { FakeNetAccessRepository } from './fake-net-access.repository';

describe('FakeNetAccessRepository', () => {
  it('adds, renames, updates and removes targets', async () => {
    const repo = new FakeNetAccessRepository();
    const added = await repo.request({ kind: 'http_probe', url: 'http://192.168.0.253:80/' });
    expect(added).toMatchObject({ scope: 'lan', host: '192.168.0.253', label: '192.168.0.253' });
    const renamed = await repo.rename(added.id, 'NAS');
    expect(renamed.label).toBe('NAS');
    const moved = await repo.update(added.id, {
      kind: 'tcp_probe',
      host: '192.168.0.253',
      port: 22,
    });
    expect(moved).toMatchObject({ id: added.id, kind: 'tcp_probe', port: 22, url: null });
    await repo.remove(added.id);
    expect(await repo.list()).toEqual([]);
    expect(repo.calls.map((c) => c.method)).toEqual([
      'request',
      'rename',
      'update',
      'remove',
      'list',
    ]);
  });

  it('fails once with the scripted error, and waits for the open dialog', async () => {
    const repo = new FakeNetAccessRepository();
    repo.nextFailure = new NetAccessError('declined', 'no');
    await expect(
      repo.request({ kind: 'feed', url: 'https://a.example/rss' }),
    ).rejects.toMatchObject({
      kind: 'declined',
    });
    let release!: () => void;
    repo.dialog = new Promise((resolve) => (release = resolve));
    let done = false;
    const pending = repo.request({ kind: 'feed', url: 'https://a.example/rss' }).then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    release();
    await pending;
    expect(repo.targets).toHaveLength(1);
  });

  it('reports not_found for an unknown id', async () => {
    const repo = new FakeNetAccessRepository();
    await expect(repo.rename('nope', 'x')).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps the interval in memory and refuses a value outside the list', async () => {
    const repo = new FakeNetAccessRepository();
    expect(await repo.getSettings()).toEqual({ feedIntervalMinutes: 30 });
    await repo.setSettings({ feedIntervalMinutes: 120 });
    expect(await repo.getSettings()).toEqual({ feedIntervalMinutes: 120 });
    await expect(repo.setSettings({ feedIntervalMinutes: 7 as never })).rejects.toMatchObject({
      kind: 'invalid_input',
      field: 'feedIntervalMinutes',
    });
  });
});
