import { InjectionToken } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../../tauri-runtime';
import { FeedError } from './feed-error';
import type { FeedFilter } from './feed.types';

/**
 * Raw access to the Rust commands; payloads and rejections are unvalidated (see feed.schemas.ts and
 * feed-error.ts). None of them takes a URL, a host or a port: only the id of a consented target.
 */
export interface FeedApi {
  fetch(targetId: string, force: boolean): Promise<unknown>;
  items(targetId: string): Promise<unknown>;
  setFilter(targetId: string, filter: FeedFilter | null): Promise<unknown>;
}

function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (!isTauriRuntime()) {
    return Promise.reject(new FeedError('unavailable'));
  }
  return invoke(name, args);
}

/** The only place that invokes `feed_fetch` / `feed_items` / `feed_filter_set`. */
export const FEED_API = new InjectionToken<FeedApi>('FEED_API', {
  providedIn: 'root',
  factory: (): FeedApi => ({
    fetch: (targetId, force) => call('feed_fetch', { targetId, force }),
    items: (targetId) => call('feed_items', { targetId }),
    setFilter: (targetId, filter) =>
      call('feed_filter_set', {
        targetId,
        filter:
          filter === null
            ? null
            : { authors: [...filter.authors], titleContains: [...filter.titleContains] },
      }),
  }),
});
