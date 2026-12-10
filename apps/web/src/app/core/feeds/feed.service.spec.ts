import { TestBed } from '@angular/core/testing';
import { FakeFeedApi, fakeFeedSnapshotPayload } from '../testing/fake-feed-api';
import { WidgetPermissionError } from '../widgets';
import type { WidgetContext } from '../widgets';
import { FEED_API } from './feed-api';
import { FeedError } from './feed-error';
import { FEED_CACHE_MAX_ENTRIES, FeedService } from './feed.service';

const allowed: Pick<WidgetContext, 'type' | 'permissions'> = {
  type: 'rss',
  permissions: new Set(['network']),
};
const denied: Pick<WidgetContext, 'type' | 'permissions'> = {
  type: 'rss',
  permissions: new Set(),
};

function setup() {
  const api = new FakeFeedApi();
  TestBed.configureTestingModule({ providers: [{ provide: FEED_API, useValue: api }] });
  return { api, service: TestBed.inject(FeedService) };
}

async function kindOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error instanceof FeedError ? error.kind : `other:${String(error)}`;
  }
}

describe('FeedService', () => {
  it('requires the network permission on every method, before any call', async () => {
    const { api, service } = setup();
    expect(() => service.cached(denied, 't')).toThrow(WidgetPermissionError);
    await expect(service.fetch(denied, 't')).rejects.toBeInstanceOf(WidgetPermissionError);
    await expect(service.items(denied, 't')).rejects.toBeInstanceOf(WidgetPermissionError);
    await expect(service.setFilter(denied, 't', null)).rejects.toBeInstanceOf(
      WidgetPermissionError,
    );
    expect(api.callCount).toBe(0);
  });

  it('fetches with the force flag (false by default) and remembers the snapshot', async () => {
    const { api, service } = setup();
    expect(service.cached(allowed, 'target-1')).toBeNull();
    api.respondFetch(fakeFeedSnapshotPayload('target-1', 3));
    const snapshot = await service.fetch(allowed, 'target-1');
    expect(snapshot.items).toHaveLength(3);
    expect(api.fetchCalls).toEqual([{ targetId: 'target-1', force: false }]);
    expect(service.cached(allowed, 'target-1')).toBe(snapshot);

    api.respondFetch(fakeFeedSnapshotPayload('target-1', 1));
    await service.fetch(allowed, 'target-1', { force: true });
    expect(api.fetchCalls[1]).toEqual({ targetId: 'target-1', force: true });
  });

  it('keeps the last snapshot when a refresh fails (offline, blocked)', async () => {
    const { api, service } = setup();
    api.respondFetch(fakeFeedSnapshotPayload('target-1'));
    const first = await service.fetch(allowed, 'target-1');
    api.failFetch({ kind: 'network' });
    expect(await kindOf(service.fetch(allowed, 'target-1', { force: true }))).toBe('network');
    expect(service.cached(allowed, 'target-1')).toBe(first);
  });

  it('translates rejections, with their fields', async () => {
    const { api, service } = setup();
    api.failFetch({ kind: 'blocked', retryAfterMs: 3_600_000 });
    await expect(service.fetch(allowed, 't')).rejects.toMatchObject({
      kind: 'blocked',
      retryAfterMs: 3_600_000,
    });
    api.failItems({ kind: 'not_found' });
    expect(await kindOf(service.items(allowed, 't'))).toBe('not_found');
    api.failFetch('weird');
    expect(await kindOf(service.fetch(allowed, 't'))).toBe('unknown');
  });

  it('turns an unexpected payload into invalid_response and caches nothing', async () => {
    const { api, service } = setup();
    api.respondFetch({ ...fakeFeedSnapshotPayload('t'), unexpected: true });
    expect(await kindOf(service.fetch(allowed, 't'))).toBe('invalid_response');
    api.respondFetch({ ...fakeFeedSnapshotPayload('t'), siteUrl: 'javascript:alert(1)' });
    expect(await kindOf(service.fetch(allowed, 't'))).toBe('invalid_response');
    api.respondItems('nope');
    expect(await kindOf(service.items(allowed, 't'))).toBe('invalid_response');
    expect(service.cached(allowed, 't')).toBeNull();
  });

  it('items reads the history and never replaces a snapshot already received', async () => {
    const { api, service } = setup();
    api.respondItems({ ...fakeFeedSnapshotPayload('t', 1), fromCache: true, fetchedAt: null });
    const history = await service.items(allowed, 't');
    expect(history.fromCache).toBe(true);
    expect(service.cached(allowed, 't')).toBe(history);

    api.respondFetch(fakeFeedSnapshotPayload('t', 2));
    const fresh = await service.fetch(allowed, 't');
    api.respondItems({ ...fakeFeedSnapshotPayload('t', 1), fromCache: true });
    await service.items(allowed, 't');
    expect(service.cached(allowed, 't')).toBe(fresh);
  });

  it('setFilter sends the filter, returns the stored one and drops the stale snapshot', async () => {
    const { api, service } = setup();
    api.respondFetch(fakeFeedSnapshotPayload('t'));
    await service.fetch(allowed, 't');
    const filter = { authors: ['Hypixel Team'], titleContains: [] };
    api.respondFilter(filter);
    expect(await service.setFilter(allowed, 't', filter)).toEqual(filter);
    expect(api.filterCalls).toEqual([{ targetId: 't', filter }]);
    expect(service.cached(allowed, 't')).toBeNull();

    api.respondFilter(null);
    expect(await service.setFilter(allowed, 't', { authors: [], titleContains: [] })).toBeNull();
    api.respondFilter({ authors: Array(11).fill('x'), titleContains: [] });
    expect(await kindOf(service.setFilter(allowed, 't', null))).toBe('invalid_response');
  });

  it('bounds its memory', async () => {
    const { api, service } = setup();
    for (let i = 0; i <= FEED_CACHE_MAX_ENTRIES; i++) {
      api.respondFetch(fakeFeedSnapshotPayload(`t${i}`, 0));
      await service.fetch(allowed, `t${i}`);
    }
    expect(service.cached(allowed, 't0')).toBeNull();
    expect(service.cached(allowed, `t${FEED_CACHE_MAX_ENTRIES}`)).not.toBeNull();
  });

  it('forgets a source that Rust reports as removed or not a feed (fetch and items)', async () => {
    const { api, service } = setup();
    for (const kind of ['not_found', 'wrong_kind']) {
      api.respondFetch(fakeFeedSnapshotPayload('t', 1));
      await service.fetch(allowed, 't');
      api.failFetch({ kind });
      expect(await kindOf(service.fetch(allowed, 't'))).toBe(kind);
      expect(service.cached(allowed, 't')).toBeNull();

      api.respondFetch(fakeFeedSnapshotPayload('t', 1));
      await service.fetch(allowed, 't');
      api.failItems({ kind });
      expect(await kindOf(service.items(allowed, 't'))).toBe(kind);
      expect(service.cached(allowed, 't')).toBeNull();
    }
  });

  it('keeps the snapshot when items fails for another reason', async () => {
    const { api, service } = setup();
    api.respondFetch(fakeFeedSnapshotPayload('t'));
    const first = await service.fetch(allowed, 't');
    api.failItems({ kind: 'storage' });
    expect(await kindOf(service.items(allowed, 't'))).toBe('storage');
    expect(service.cached(allowed, 't')).toBe(first);
  });

  it('refuses an answer for another source and remembers nothing', async () => {
    const { api, service } = setup();
    api.respondFetch(fakeFeedSnapshotPayload('other'));
    expect(await kindOf(service.fetch(allowed, 't'))).toBe('invalid_response');
    api.respondItems(fakeFeedSnapshotPayload('other'));
    expect(await kindOf(service.items(allowed, 't'))).toBe('invalid_response');
    expect(service.cached(allowed, 't')).toBeNull();
    expect(service.cached(allowed, 'other')).toBeNull();
  });

  it('does not remember an answer that was in flight while the filter changed', async () => {
    const { api, service } = setup();
    const pendingFetch = service.fetch(allowed, 't');
    await Promise.resolve();
    api.respondFilter(null);
    await service.setFilter(allowed, 't', null);
    api.resolveNext(fakeFeedSnapshotPayload('t', 2));
    expect((await pendingFetch).items).toHaveLength(2);
    expect(service.cached(allowed, 't')).toBeNull();

    const pendingItems = service.items(allowed, 't');
    await Promise.resolve();
    api.respondFilter(null);
    await service.setFilter(allowed, 't', null);
    api.resolveNext(fakeFeedSnapshotPayload('t', 1));
    await pendingItems;
    expect(service.cached(allowed, 't')).toBeNull();

    // A call started after the change is remembered again.
    api.respondFetch(fakeFeedSnapshotPayload('t', 3));
    await service.fetch(allowed, 't');
    expect(service.cached(allowed, 't')?.items).toHaveLength(3);
  });

  it('evicts the least recently stored source: a refetched one moves to the front', async () => {
    const { api, service } = setup();
    for (let i = 0; i < FEED_CACHE_MAX_ENTRIES; i++) {
      api.respondFetch(fakeFeedSnapshotPayload(`t${i}`, 0));
      await service.fetch(allowed, `t${i}`);
    }
    api.respondFetch(fakeFeedSnapshotPayload('t0', 1));
    await service.fetch(allowed, 't0');
    api.respondFetch(fakeFeedSnapshotPayload('extra', 0));
    await service.fetch(allowed, 'extra');
    expect(service.cached(allowed, 't0')).not.toBeNull();
    expect(service.cached(allowed, 't1')).toBeNull();
    expect(service.cached(allowed, 'extra')).not.toBeNull();
  });
});
