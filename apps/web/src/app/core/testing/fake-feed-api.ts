import type { FeedApi } from '../feeds/feed-api';
import type { FeedFilter } from '../feeds/feed.types';

type Outcome = { readonly value: unknown } | { readonly error: unknown };

interface Deferred {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
}

/** A valid article payload (spec http-client §11.3). */
export function fakeFeedItemPayload(index = 1): Record<string, unknown> {
  return {
    id: index.toString(16).padStart(32, '0'),
    title: `Article ${index}`,
    url: `https://example.com/threads/${index}`,
    publishedAt: '2026-12-10T09:00:00.000Z',
    firstSeenAt: '2026-12-10T10:00:00.000Z',
    excerpt: 'A short excerpt.',
    author: 'Hypixel Team',
  };
}

/** A valid `FeedSnapshot` payload with `count` articles. */
export function fakeFeedSnapshotPayload(targetId = 'target-1', count = 2): Record<string, unknown> {
  return {
    targetId,
    fetchedAt: '2026-12-10T10:00:00.000Z',
    fromCache: false,
    notModified: false,
    finalHost: 'example.com',
    title: 'Example feed',
    siteUrl: 'https://example.com/',
    filter: null,
    items: Array.from({ length: count }, (_, i) => fakeFeedItemPayload(i + 1)),
  };
}

/**
 * Programmable FeedApi. A call takes the next queued outcome of its command; when none is queued it
 * stays pending until `resolveNext` / `rejectNext` settles the oldest pending call.
 */
export class FakeFeedApi implements FeedApi {
  readonly fetchCalls: { targetId: string; force: boolean }[] = [];
  readonly itemsCalls: { targetId: string }[] = [];
  readonly filterCalls: { targetId: string; filter: FeedFilter | null }[] = [];

  private readonly fetchOutcomes: Outcome[] = [];
  private readonly itemsOutcomes: Outcome[] = [];
  private readonly filterOutcomes: Outcome[] = [];
  private readonly pending: Deferred[] = [];

  get callCount(): number {
    return this.fetchCalls.length + this.itemsCalls.length + this.filterCalls.length;
  }

  respondFetch(value: unknown): void {
    this.fetchOutcomes.push({ value });
  }

  failFetch(error: unknown): void {
    this.fetchOutcomes.push({ error });
  }

  respondItems(value: unknown): void {
    this.itemsOutcomes.push({ value });
  }

  failItems(error: unknown): void {
    this.itemsOutcomes.push({ error });
  }

  respondFilter(value: unknown): void {
    this.filterOutcomes.push({ value });
  }

  failFilter(error: unknown): void {
    this.filterOutcomes.push({ error });
  }

  resolveNext(value: unknown): void {
    this.pending.shift()?.resolve(value);
  }

  rejectNext(error: unknown): void {
    this.pending.shift()?.reject(error);
  }

  fetch(targetId: string, force: boolean): Promise<unknown> {
    this.fetchCalls.push({ targetId, force });
    return this.answer(this.fetchOutcomes);
  }

  items(targetId: string): Promise<unknown> {
    this.itemsCalls.push({ targetId });
    return this.answer(this.itemsOutcomes);
  }

  setFilter(targetId: string, filter: FeedFilter | null): Promise<unknown> {
    this.filterCalls.push({ targetId, filter });
    return this.answer(this.filterOutcomes);
  }

  private answer(queue: Outcome[]): Promise<unknown> {
    const outcome = queue.shift();
    if (outcome) {
      return 'error' in outcome ? Promise.reject(outcome.error) : Promise.resolve(outcome.value);
    }
    return new Promise((resolve, reject) => this.pending.push({ resolve, reject }));
  }
}
