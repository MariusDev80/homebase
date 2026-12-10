import { Injectable, inject } from '@angular/core';
import { WidgetContext, assertWidgetPermission } from '../widgets';
import { FEED_API } from './feed-api';
import { FeedError, toFeedError } from './feed-error';
import { parseFilterPayload, parseSnapshotPayload } from './feed.schemas';
import type { FeedFilter, FeedSnapshot } from './feed.types';

/** At most 50 consented targets exist (spec §5.3); the memory copy never outgrows that. */
export const FEED_CACHE_MAX_ENTRIES = 50;

type FeedContext = Pick<WidgetContext, 'type' | 'permissions'>;

export interface FeedFetchOptions {
  /**
   * Bypasses the refresh interval (Refresh button, `online` event: L20). It does NOT bypass the
   * back-off nor the per-host throttling (§8.5): Rust stays the authority and then answers from the
   * history (`fromCache: true`, which carries no `retryAfterMs`) or rejects with `throttled`.
   */
  readonly force?: boolean;
}

/**
 * Gateway to the feed commands (permission `network`): validates every payload and keeps the last
 * snapshot per source in memory, so a failed refresh (offline, `blocked`, `throttled`) leaves the
 * widget its last articles (§8.4). A source that Rust reports as `not_found` or `wrong_kind` is
 * forgotten.
 *
 * Timers and the relaunch on the browser `online` event (L20) belong to the widget, like the weather
 * widget: the service has no timer and does not listen to the window. On `online`, a widget calls
 * `fetch(ctx, targetId, { force: true })`; the interval to pace its timer comes from
 * `NetAccessRepository.getSettings()`.
 */
@Injectable({ providedIn: 'root' })
export class FeedService {
  private readonly api = inject(FEED_API);
  /** Insertion order = recency (least recently stored first): the eviction order. */
  private readonly snapshots = new Map<string, FeedSnapshot>();
  /** Bumped by `setFilter`: an answer started before it describes the previous filter. */
  private readonly generations = new Map<string, number>();

  /** Last snapshot received for this source, without any access. */
  cached(ctx: FeedContext, targetId: string): FeedSnapshot | null {
    assertWidgetPermission(ctx, 'network');
    return this.snapshots.get(targetId) ?? null;
  }

  /** Fetch: refreshes when due, else answers from the history (`fromCache: true`). */
  async fetch(
    ctx: FeedContext,
    targetId: string,
    options: FeedFetchOptions = {},
  ): Promise<FeedSnapshot> {
    assertWidgetPermission(ctx, 'network');
    const generation = this.generation(targetId);
    const snapshot = await this.read(targetId, () =>
      this.api.fetch(targetId, options.force === true),
    );
    if (generation === this.generation(targetId)) {
      this.remember(snapshot);
    }
    return snapshot;
  }

  /** History: the stored articles, never a network request (start-up while offline). */
  async items(ctx: FeedContext, targetId: string): Promise<FeedSnapshot> {
    assertWidgetPermission(ctx, 'network');
    const generation = this.generation(targetId);
    const snapshot = await this.read(targetId, () => this.api.items(targetId));
    // History is never fresher than a snapshot already received.
    if (generation === this.generation(targetId) && !this.snapshots.has(targetId)) {
      this.remember(snapshot);
    }
    return snapshot;
  }

  /** Filter: `null` removes the filter. Returns the filter Rust stored. */
  async setFilter(
    ctx: FeedContext,
    targetId: string,
    filter: FeedFilter | null,
  ): Promise<FeedFilter | null> {
    assertWidgetPermission(ctx, 'network');
    let stored: FeedFilter | null;
    try {
      stored = parseFilterPayload(await this.api.setFilter(targetId, filter));
    } catch (error) {
      throw this.failed(targetId, error);
    }
    // The cached articles, and any answer still in flight, were filtered with the previous filter.
    this.generations.set(targetId, this.generation(targetId) + 1);
    this.snapshots.delete(targetId);
    return stored;
  }

  private async read(targetId: string, call: () => Promise<unknown>): Promise<FeedSnapshot> {
    try {
      const snapshot = parseSnapshotPayload(await call());
      if (snapshot.targetId !== targetId) {
        throw new FeedError('invalid_response');
      }
      return snapshot;
    } catch (error) {
      throw this.failed(targetId, error);
    }
  }

  private failed(targetId: string, error: unknown): FeedError {
    const failure = toFeedError(error);
    if (failure.kind === 'not_found' || failure.kind === 'wrong_kind') {
      this.snapshots.delete(targetId);
    }
    return failure;
  }

  private generation(targetId: string): number {
    return this.generations.get(targetId) ?? 0;
  }

  private remember(snapshot: FeedSnapshot): void {
    this.snapshots.delete(snapshot.targetId);
    this.snapshots.set(snapshot.targetId, snapshot);
    while (this.snapshots.size > FEED_CACHE_MAX_ENTRIES) {
      const oldest = this.snapshots.keys().next();
      if (oldest.done) break;
      this.snapshots.delete(oldest.value);
    }
  }
}
