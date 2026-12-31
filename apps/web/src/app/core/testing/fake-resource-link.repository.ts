import { type Clock } from '../../data';
import type { LinkChoice, ResourceLinkChoice, ResourceLinkRepository } from '../../data/resources';
import { ManualClock } from '../time/testing/manual-clock';
import { fakeResourceId } from './fake-resource.repository';

/** In-memory ResourceLinkRepository following the Rust commands (spec resources 2.5). */
export class FakeResourceLinkRepository implements ResourceLinkRepository {
  items: ResourceLinkChoice[] = [];
  /** Number of calls per method. */
  readonly calls = { list: 0, set: 0, remove: 0 };
  private counter = 0;
  private nextFailure: unknown;

  constructor(private readonly clock: Clock = new ManualClock()) {}

  /** The next call rejects with `error`. */
  failNext(error: unknown): void {
    this.nextFailure = error;
  }

  async list(): Promise<ResourceLinkChoice[]> {
    this.enter('list');
    return [...this.items].sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
  }

  async set(url: string, choice: LinkChoice): Promise<ResourceLinkChoice> {
    this.enter('set');
    const now = this.clock.nowIso();
    const existing = this.items.find((item) => item.url === url);
    const next: ResourceLinkChoice = existing
      ? { ...existing, choice, updatedAt: now }
      : { id: fakeResourceId(++this.counter), url, choice, createdAt: now, updatedAt: now };
    this.items = [...this.items.filter((item) => item.url !== url), next];
    return next;
  }

  async remove(id: string): Promise<boolean> {
    this.enter('remove');
    const before = this.items.length;
    this.items = this.items.filter((item) => item.id !== id);
    return this.items.length < before;
  }

  private enter(method: 'list' | 'set' | 'remove'): void {
    this.calls[method]++;
    if (this.nextFailure !== undefined) {
      const error = this.nextFailure;
      this.nextFailure = undefined;
      throw error;
    }
  }
}
