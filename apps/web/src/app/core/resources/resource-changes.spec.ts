import { ResourceChanges, type ResourceChange } from './resource-changes';

describe('ResourceChanges', () => {
  it('delivers to every subscriber until it unsubscribes', () => {
    const bus = new ResourceChanges();
    const first: ResourceChange[] = [];
    const second: ResourceChange[] = [];
    const stop = bus.subscribe((c) => first.push(c));
    bus.subscribe((c) => second.push(c));
    bus.notify({ kind: 'saved', id: 'a' });
    stop();
    bus.notify({ kind: 'reset' });
    expect(first).toEqual([{ kind: 'saved', id: 'a' }]);
    expect(second).toEqual([{ kind: 'saved', id: 'a' }, { kind: 'reset' }]);
  });

  it('isolates a failing listener', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bus = new ResourceChanges();
    const seen: ResourceChange[] = [];
    bus.subscribe(() => {
      throw new Error('boom');
    });
    bus.subscribe((c) => seen.push(c));
    expect(() => bus.notify({ kind: 'reset' })).not.toThrow();
    expect(seen).toHaveLength(1);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
