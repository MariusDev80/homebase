import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { FEED_API } from '../../core/feeds';
import { provideAppI18n } from '../../core/i18n';
import { UrlOpener } from '../../core/system';
import {
  FakeFeedApi,
  fakeFeedItemPayload,
  fakeFeedSnapshotPayload,
} from '../../core/testing/fake-feed-api';
import { FakeNetAccessRepository } from '../../core/testing/fake-net-access.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { SYSTEM_TIME_ZONE_READER } from '../../core/time';
import { ManualClock } from '../../core/time/testing/manual-clock';
import { WIDGET_CONTEXT } from '../../core/widgets';
import type { GridSize, WidgetContext } from '../../core/widgets';
import { CLOCK, SETTINGS_REPOSITORY } from '../../data';
import { NET_ACCESS_REPOSITORY } from '../../data/net.tokens';
import { RssComponent } from './rss.component';
import type { RssConfig } from './rss.config';

const NOW = '2026-12-10T10:30:00.000Z';
const MIN = 60_000;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = uuid(1);
const B = uuid(2);

type Payload = Record<string, unknown>;

function snap(targetId: string, items: Payload[], over: Payload = {}): Payload {
  return { ...fakeFeedSnapshotPayload(targetId, 0), items, ...over };
}
function art(n: number, over: Payload = {}): Payload {
  return { ...fakeFeedItemPayload(n), ...over };
}

interface Options {
  ids?: string[];
  /** Ids that exist as feed targets (default: all configured ids). */
  known?: string[];
  size?: GridSize;
  interval?: 15 | 30 | 60 | 120;
  prepare?: (api: FakeFeedApi, repo: FakeNetAccessRepository) => void;
}

async function render(options: Options = {}) {
  TestBed.resetTestingModule();
  document.body.replaceChildren();
  const api = new FakeFeedApi();
  const repo = new FakeNetAccessRepository();
  const ids = options.ids ?? [A];
  (options.known ?? ids).forEach((id, index) =>
    repo.seed({ id, kind: 'feed', label: `Source ${index + 1}`, host: 'hypixel.net' }),
  );
  repo.settings = { feedIntervalMinutes: options.interval ?? 30 };
  options.prepare?.(api, repo);
  const clock = new ManualClock(NOW);
  const config = signal<RssConfig>({ targetIds: ids });
  const size = signal<GridSize>(options.size ?? { w: 4, h: 4 });
  const open = vi.fn<(ctx: unknown, url: string) => Promise<void>>(() => Promise.resolve());
  const ctx: WidgetContext<RssConfig> = {
    instanceId: 'inst-1',
    type: 'rss',
    config,
    size,
    permissions: new Set(['network', 'open-url']),
    updateConfig: (next) => {
      config.set(next);
      return Promise.resolve();
    },
  };
  TestBed.configureTestingModule({
    providers: [
      provideAppI18n(),
      provideRouter([]),
      { provide: WIDGET_CONTEXT, useValue: ctx },
      { provide: FEED_API, useValue: api },
      { provide: NET_ACCESS_REPOSITORY, useValue: repo },
      { provide: CLOCK, useValue: clock },
      { provide: UrlOpener, useValue: { open } },
      { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
      { provide: SYSTEM_TIME_ZONE_READER, useValue: () => 'Europe/Paris' },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(RssComponent);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
  const all = (id: string) => Array.from(el.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`));
  const text = (id: string) => q(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const settle = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  };
  const elapse = async (ms: number) => {
    clock.advance(ms);
    await settle(ms);
  };
  const click = async (target: HTMLElement | null) => {
    if (!target) throw new Error('element not found');
    target.click();
    await settle();
  };
  await settle();
  return { fixture, el, api, repo, clock, config, size, open, q, all, text, settle, elapse, click };
}

const titles = (t: Awaited<ReturnType<typeof render>>) =>
  t
    .all('rss-row')
    .map((row) =>
      row
        .querySelector(
          '[data-testid="rss-title-button"] > span:first-child, [data-testid="rss-title-text"]',
        )
        ?.textContent?.trim(),
    );

describe('RssComponent', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('1. shows the empty state, calls no feed, and lists the feed targets once the panel opens', async () => {
    const t = await render({
      ids: [],
      known: [A],
      prepare: (_api, repo) =>
        repo.seed({ kind: 'http_probe', label: 'NAS', host: '192.168.0.253' }),
    });
    expect(t.q('rss-empty')).not.toBeNull();
    expect(t.api.callCount).toBe(0);
    expect(t.repo.calls).toHaveLength(0);
    await t.click(t.q('rss-choose'));
    expect(t.q('rss-panel')?.getAttribute('role')).toBe('group');
    expect(t.all('rss-source-checkbox')).toHaveLength(1);
    expect(t.el.textContent).toContain('Source 1');
    expect(t.el.textContent).not.toContain('NAS');
    expect(t.api.callCount).toBe(0);
  });

  it('2. reads the history, then fetches, and shows the articles', async () => {
    const t = await render({
      prepare: (api) => {
        api.respondItems(snap(A, [art(1, { title: 'Old title' })]));
        api.respondFetch(snap(A, [art(1, { title: 'Hello' })]));
      },
    });
    expect(t.api.itemsCalls).toEqual([{ targetId: A }]);
    expect(t.api.fetchCalls).toEqual([{ targetId: A, force: false }]);
    expect(titles(t)).toEqual(['Hello']);
    expect(t.text('rss-author')).toBe('par Hypixel Team');
    expect(t.q('rss-time')?.getAttribute('datetime')).toBe('2026-12-10T09:00:00.000Z');
    expect(t.text('rss-time')).toContain('1 heure');
  });

  it('3. shows loading, not an empty list, while the first fetch is pending (RL1)', async () => {
    const t = await render({ prepare: (api) => api.respondItems(snap(A, [])) });
    expect(t.q('rss-loading')).not.toBeNull();
    expect(t.q('rss-empty-no-items')).toBeNull();
  });

  it('3b. shows the history as soon as it exists while the fetch is pending', async () => {
    const t = await render({
      prepare: (api) => api.respondItems(snap(A, [art(1, { title: 'Kept' })])),
    });
    expect(t.q('rss-loading')).toBeNull();
    expect(titles(t)).toEqual(['Kept']);
  });

  it('4. merges and sorts two sources and labels them; one source has no label', async () => {
    const t = await render({
      ids: [A, B],
      prepare: (api) => {
        api.respondItems(snap(A, []));
        api.respondItems(snap(B, []));
        api.respondFetch(
          snap(A, [art(1, { title: 'Older', publishedAt: '2026-12-09T09:00:00.000Z' })]),
        );
        api.respondFetch(
          snap(B, [art(2, { title: 'Newer', publishedAt: '2026-12-10T09:00:00.000Z' })]),
        );
      },
    });
    expect(titles(t)).toEqual(['Newer', 'Older']);
    expect(t.all('rss-source').map((s) => s.textContent?.trim())).toEqual(['Source 2', 'Source 1']);

    const single = await render({
      prepare: (api) => {
        api.respondItems(snap(A, []));
        api.respondFetch(snap(A, [art(1)]));
      },
    });
    expect(single.all('rss-source')).toHaveLength(0);
  });

  it('5. network failure keeps the articles with an offline banner; without article it is an error', async () => {
    const t = await render({
      prepare: (api) => {
        api.respondItems(snap(A, [art(1, { title: 'Kept' })]));
        api.failFetch({ kind: 'network' });
      },
    });
    expect(titles(t)).toEqual(['Kept']);
    expect(t.text('rss-banner')).toContain('Hors ligne');

    const e = await render({
      prepare: (api) => {
        api.respondItems(snap(A, []));
        api.failFetch({ kind: 'network' });
      },
    });
    expect(e.text('rss-error-message')).toBe('Connexion impossible.');
    await e.click(e.q('rss-retry'));
    expect(e.api.fetchCalls.at(-1)).toEqual({ targetId: A, force: true });
  });

  it('6. throttled shows the retry time and retries 5 s after retryAfterMs', async () => {
    const t = await render({
      prepare: (api) => {
        api.respondItems(snap(A, [art(1)]));
        api.failFetch({ kind: 'throttled', retryAfterMs: 120_000 });
      },
    });
    expect(t.text('rss-banner')).toContain('Nouvel essai vers');
    await t.elapse(124_000);
    expect(t.api.fetchCalls).toHaveLength(1);
    await t.elapse(1_000);
    expect(t.api.fetchCalls).toHaveLength(2);
    expect(t.api.fetchCalls[1].force).toBe(false);
  });

  it('6b. blocked adds the hint', async () => {
    const t = await render({
      prepare: (api) => {
        api.respondItems(snap(A, []));
        api.failFetch({ kind: 'blocked', retryAfterMs: 300_000 });
      },
    });
    expect(t.q('rss-blocked-hint')).not.toBeNull();
    expect(t.q('rss-retry-at')).not.toBeNull();
  });

  it('7. paces the next fetch with the interval of the settings (15 min) or 30 min on failure', async () => {
    const t = await render({
      interval: 15,
      prepare: (api) => {
        api.respondItems(snap(A, [art(1)]));
        api.respondFetch(snap(A, [art(1)]));
      },
    });
    await t.elapse(15 * MIN + 4_999);
    expect(t.api.fetchCalls).toHaveLength(1);
    await t.elapse(1);
    expect(t.api.fetchCalls).toHaveLength(2);
    document.body.replaceChildren();

    const f = await render({
      prepare: (api, repo) => {
        repo.getSettings = () => Promise.reject(new Error('settings'));
        api.respondItems(snap(A, [art(1)]));
        api.respondFetch(snap(A, [art(1)]));
      },
    });
    await f.elapse(30 * MIN + 4_999);
    expect(f.api.fetchCalls).toHaveLength(1);
    await f.elapse(1);
    expect(f.api.fetchCalls).toHaveLength(2);
  });

  it('8. Refresh: all-cached answers show upToDate; the button is aria-disabled (keeps the focus) only while in flight', async () => {
    const t = await render({
      prepare: (api) => {
        api.respondItems(snap(A, [art(1)]));
        api.respondFetch(snap(A, [art(1)]));
      },
    });
    const button = t.q<HTMLButtonElement>('rss-refresh');
    expect(button?.getAttribute('aria-disabled')).toBe('false');
    button?.focus();
    await t.click(button);
    expect(t.api.fetchCalls.at(-1)).toEqual({ targetId: A, force: true });
    const calls = t.api.fetchCalls.length;
    expect(button?.disabled).toBe(false);
    expect(button?.getAttribute('aria-disabled')).toBe('true');
    expect(button?.getAttribute('aria-busy')).toBe('true');
    expect(document.activeElement).toBe(button);
    await t.click(button);
    expect(t.api.fetchCalls).toHaveLength(calls);
    expect(t.q('rss-refreshing')).not.toBeNull();
    t.api.resolveNext(snap(A, [art(1)], { fromCache: true }));
    await t.settle();
    expect(button?.getAttribute('aria-disabled')).toBe('false');
    expect(t.q('rss-up-to-date')).not.toBeNull();
  });

  it('the settings button has no aria-expanded', async () => {
    const t = await render({ prepare: (api) => api.respondItems(snap(A, [])) });
    expect(t.q('rss-settings')?.hasAttribute('aria-expanded')).toBe(false);
  });

  it('9. online forces a fetch per source, none for a source in flight', async () => {
    const t = await render({
      ids: [A, B],
      prepare: (api) => {
        api.respondItems(snap(A, []));
        api.respondItems(snap(B, []));
        api.respondFetch(snap(A, [art(1)]));
        // B's first fetch stays pending.
      },
    });
    expect(t.api.fetchCalls).toHaveLength(2);
    window.dispatchEvent(new Event('online'));
    await t.settle();
    expect(t.api.fetchCalls).toHaveLength(3);
    expect(t.api.fetchCalls[2]).toEqual({ targetId: A, force: true });
  });

  it('10. not_found removes the source and stops calling it; an unknown id is never fetched', async () => {
    const t = await render({
      ids: [A, B],
      prepare: (api) => {
        api.respondItems(snap(A, [art(1, { title: 'Gone' })]));
        api.respondItems(snap(B, [art(2, { title: 'Stays' })]));
        api.failFetch({ kind: 'not_found' });
        api.respondFetch(snap(B, [art(2, { title: 'Stays' })]));
      },
    });
    expect(titles(t)).toEqual(['Stays']);
    expect(t.text('rss-missing')).toContain('Une source de ce widget a été retirée');
    await t.elapse(31 * MIN);
    expect(t.api.fetchCalls.filter((c) => c.targetId === A)).toHaveLength(1);

    const u = await render({ ids: [A], known: [] });
    expect(u.api.fetchCalls).toHaveLength(0);
    expect(u.q('rss-all-missing')).not.toBeNull();
  });

  it('11. unavailable shows the history with a banner and never retries', async () => {
    const t = await render({
      prepare: (api) => {
        api.respondItems(snap(A, [art(1, { title: 'History' })]));
        api.failFetch({ kind: 'unavailable' });
      },
    });
    expect(titles(t)).toEqual(['History']);
    expect(t.text('rss-banner')).toContain('Indisponible');
    await t.elapse(7 * 3_600_000);
    expect(t.api.fetchCalls).toHaveLength(1);

    const e = await render({
      prepare: (api) => {
        api.failItems({ kind: 'unavailable' });
        api.failItems({ kind: 'unavailable' });
        api.failFetch({ kind: 'unavailable' });
      },
    });
    expect(e.api.itemsCalls.length).toBe(2);
    expect(e.text('rss-error-message')).toContain('Indisponible');
  });

  it('12. a title opens through UrlOpener; no url means no button; a rejection shows linkError', async () => {
    const t = await render({
      prepare: (api) => {
        api.respondItems(snap(A, []));
        api.respondFetch(
          snap(A, [
            art(1, { title: 'Linked', url: 'https://example.com/a' }),
            art(2, { title: 'Plain', url: null, publishedAt: '2026-12-09T09:00:00.000Z' }),
          ]),
        );
      },
    });
    expect(t.all('rss-title-button')).toHaveLength(1);
    expect(t.all('rss-title-text')).toHaveLength(1);
    t.open.mockRejectedValueOnce(new Error('refused'));
    await t.click(t.q('rss-title-button'));
    expect(t.open).toHaveBeenCalledWith(expect.anything(), 'https://example.com/a');
    expect(t.q('rss-link-error')).not.toBeNull();
    await t.click(t.q('rss-title-button'));
    expect(t.q('rss-link-error')).toBeNull();
  });

  it('13. renders a hostile title as text', async () => {
    const t = await render({
      prepare: (api) => {
        api.respondItems(snap(A, [art(1, { title: '<img src=x onerror=alert(1)>' })]));
        api.respondFetch(snap(A, [art(1, { title: '<img src=x onerror=alert(1)>' })]));
      },
    });
    expect(t.el.querySelector('img')).toBeNull();
    expect(titles(t)).toEqual(['<img src=x onerror=alert(1)>']);
  });

  it('14. adapts to the card size', async () => {
    const prepare = (api: FakeFeedApi) => {
      api.respondItems(snap(A, []));
      api.respondFetch(snap(A, [art(1)]));
    };
    const small = await render({ size: { w: 2, h: 2 }, prepare });
    expect(small.q('rss-author')).toBeNull();
    expect(small.q('rss-excerpt')).toBeNull();
    expect(small.q('rss-time')).not.toBeNull();
    document.body.replaceChildren();
    TestBed.resetTestingModule();

    const normal = await render({ size: { w: 4, h: 4 }, prepare });
    expect(normal.q('rss-author')).not.toBeNull();
    expect(normal.q('rss-excerpt')).toBeNull();
    document.body.replaceChildren();
    TestBed.resetTestingModule();

    const large = await render({ size: { w: 5, h: 4 }, prepare });
    expect(large.q('rss-excerpt')).not.toBeNull();
  });

  it('15. ignores responses of a previous configuration and calls nothing after destruction', async () => {
    const t = await render({
      ids: [A, B],
      prepare: (api) => {
        api.respondItems(snap(A, []));
        api.respondItems(snap(B, []));
      },
    });
    // A and B fetches are pending (sequence 1); keep both sources, reorder them (sequence 2).
    t.config.set({ targetIds: [B, A] });
    t.fixture.detectChanges();
    await t.settle();
    expect(t.api.fetchCalls).toHaveLength(4);
    // Pending, oldest first: A1, B1 (previous configuration), then B2, A2.
    t.api.resolveNext(snap(A, [art(1, { title: 'Stale A' })]));
    t.api.resolveNext(snap(B, [art(2, { title: 'Stale B' })]));
    await t.settle();
    expect(titles(t)).toEqual([]);
    await t.elapse(31 * MIN);
    expect(t.api.fetchCalls).toHaveLength(4);
    t.api.resolveNext(snap(B, [art(2, { title: 'Fresh B' })]));
    t.api.resolveNext(snap(A, [art(1, { title: 'Fresh A' })]));
    await t.settle();
    expect(titles(t).sort()).toEqual(['Fresh A', 'Fresh B']);
    await t.elapse(30 * MIN + 5_000);
    expect(t.api.fetchCalls).toHaveLength(6);
    t.fixture.destroy();
    await t.elapse(7 * 3_600_000);
    expect(t.api.fetchCalls).toHaveLength(6);
  });

  it('16. an active filter with no article shows emptyFiltered and the filter icon', async () => {
    const t = await render({
      prepare: (api) => {
        api.respondItems(snap(A, []));
        api.respondFetch(snap(A, [], { filter: { authors: ['Hypixel Team'], titleContains: [] } }));
      },
    });
    expect(t.q('rss-empty-filtered')).not.toBeNull();
    expect(t.q('rss-edit-filter')).not.toBeNull();
    expect(t.q('rss-filter-icon')?.classList.contains('pi-filter')).toBe(true);
    expect(t.text('rss-filter-active')).toBe('Filtre actif');
  });

  it('17. closing the panel returns the focus to the settings button', async () => {
    const t = await render({
      prepare: (api) => {
        api.respondItems(snap(A, []));
        api.respondFetch(snap(A, [art(1)]));
      },
    });
    await t.click(t.q('rss-settings'));
    expect(t.q('rss-panel')).not.toBeNull();
    await t.click(t.q('rss-back'));
    await t.settle();
    expect(t.q('rss-panel')).toBeNull();
    expect(document.activeElement).toBe(t.q('rss-settings'));
  });

  it('18. the panel lists the feed targets only (probes excluded)', async () => {
    const t = await render({
      prepare: (api, repo) => {
        repo.seed({ kind: 'http_probe', label: 'NAS', host: '192.168.0.253' });
        api.respondItems(snap(A, []));
        api.respondFetch(snap(A, [art(1)]));
      },
    });
    await t.click(t.q('rss-settings'));
    expect(t.all('rss-source-checkbox')).toHaveLength(1);
    expect(t.el.textContent).not.toContain('NAS');
  });

  it('19. reads the history of the source again after a filter is saved', async () => {
    const t = await render({
      prepare: (api) => {
        api.respondItems(snap(A, []));
        api.respondFetch(snap(A, [art(1)]));
        api.respondFilter({ authors: ['Hypixel Team'], titleContains: [] });
        api.respondItems(snap(A, [art(1, { title: 'Filtered' })], { fromCache: true }));
      },
    });
    await t.click(t.q('rss-settings'));
    expect(t.api.itemsCalls).toHaveLength(1);
    await t.click(t.q('rss-filter-edit'));
    const field = t.q<HTMLTextAreaElement>('rss-filter-authors');
    if (!field) throw new Error('editor not open');
    field.value = 'Hypixel Team';
    field.dispatchEvent(new Event('input'));
    await t.settle();
    await t.click(t.q('rss-filter-save'));
    expect(t.api.itemsCalls).toHaveLength(2);
    await t.click(t.q('rss-back'));
    await t.settle();
    expect(titles(t)).toEqual(['Filtered']);
  });

  it('20. the panel never claims removed sources or no feed when list() fails, and can retry', async () => {
    let fail = true;
    const t = await render({
      ids: [A],
      prepare: (api, repo) => {
        const list = repo.list.bind(repo);
        repo.list = () => (fail ? Promise.reject(new Error('list')) : list());
        api.respondItems(snap(A, []));
        api.respondFetch(snap(A, [art(1, { title: 'Still shown' })]));
      },
    });
    // No source is deduced missing while the list is unknown.
    expect(t.api.fetchCalls).toHaveLength(1);
    expect(titles(t)).toEqual(['Still shown']);
    await t.click(t.q('rss-settings'));
    expect(t.q('rss-targets-error')?.textContent).toContain(
      'Impossible de lire la liste des flux.',
    );
    expect(t.el.textContent).not.toContain('Source retirée');
    expect(t.q('rss-no-feeds')).toBeNull();
    fail = false;
    await t.click(t.q('rss-targets-retry'));
    expect(t.q('rss-targets-error')).toBeNull();
    expect(t.all('rss-source-checkbox')).toHaveLength(1);
  });

  it('21. a failed refresh keeps a filtered, empty source: emptyFiltered, filter icon and banner', async () => {
    const t = await render({
      prepare: (api) => {
        api.respondItems(snap(A, []));
        api.respondFetch(snap(A, [], { filter: { authors: ['Hypixel Team'], titleContains: [] } }));
        api.failFetch({ kind: 'network' });
      },
    });
    expect(t.q('rss-empty-filtered')).not.toBeNull();
    await t.click(t.q('rss-refresh'));
    expect(t.q('rss-empty-filtered')).not.toBeNull();
    expect(t.q('rss-filter-icon')).not.toBeNull();
    expect(t.text('rss-banner')).toContain('Connexion impossible.');
  });

  it('22. a fetch started before a saved filter is not displayed but still reschedules', async () => {
    const t = await render({
      prepare: (api) => {
        api.respondItems(snap(A, [art(1, { title: 'Before' })]));
        // The first fetch stays pending.
        api.respondFilter({ authors: ['Hypixel Team'], titleContains: [] });
        api.respondItems(snap(A, [art(1, { title: 'Filtered' })]));
      },
    });
    await t.click(t.q('rss-settings'));
    await t.click(t.q('rss-filter-edit'));
    const field = t.q<HTMLTextAreaElement>('rss-filter-authors');
    if (!field) throw new Error('editor not open');
    field.value = 'Hypixel Team';
    field.dispatchEvent(new Event('input'));
    await t.settle();
    await t.click(t.q('rss-filter-save'));
    await t.click(t.q('rss-back'));
    expect(titles(t)).toEqual(['Filtered']);
    t.api.resolveNext(snap(A, [art(1, { title: 'Unfiltered' }), art(2, { title: 'Other' })]));
    await t.settle();
    expect(titles(t)).toEqual(['Filtered']);
    await t.elapse(30 * MIN + 5_000);
    expect(t.api.fetchCalls).toHaveLength(2);
  });

  it('23. focus returns to the button that opened the panel', async () => {
    const missing = await render({ ids: [A], known: [] });
    await missing.click(missing.q('rss-choose'));
    await missing.click(missing.q('rss-back'));
    await missing.settle();
    expect(document.activeElement).toBe(missing.q('rss-choose'));

    const filtered = await render({
      prepare: (api) => {
        api.respondItems(snap(A, []));
        api.respondFetch(snap(A, [], { filter: { authors: ['x'], titleContains: [] } }));
      },
    });
    await filtered.click(filtered.q('rss-edit-filter'));
    await filtered.click(filtered.q('rss-back'));
    await filtered.settle();
    expect(document.activeElement).toBe(filtered.q('rss-edit-filter'));
  });

  it.each(['focus', 'visibilitychange'])(
    '24. %s rereads the interval and relaunches only the sources that are due',
    async (eventName) => {
      const t = await render({
        ids: [A, B],
        prepare: (api) => {
          api.respondItems(snap(A, []));
          api.respondItems(snap(B, [art(2)]));
          api.respondFetch(snap(A, [art(1)]));
          api.failFetch({ kind: 'throttled', retryAfterMs: 2 * 3_600_000 });
        },
      });
      const settingsReads = () => t.repo.calls.filter((c) => c.method === 'getSettings').length;
      expect(settingsReads()).toBe(1);
      expect(t.api.fetchCalls).toHaveLength(2);
      // Time passes without the timers running (sleep): A is due, B is not.
      t.clock.advance(31 * MIN);
      const target = eventName === 'focus' ? window : document;
      target.dispatchEvent(new Event(eventName));
      await t.settle();
      expect(settingsReads()).toBe(2);
      expect(t.api.fetchCalls).toHaveLength(3);
      expect(t.api.fetchCalls[2]).toEqual({ targetId: A, force: false });
    },
  );

  it('25. shows errorsMany when no source loads, and missingMany for several removed sources', async () => {
    const C = uuid(3);
    const many = await render({
      ids: [A, B],
      prepare: (api) => {
        api.respondItems(snap(A, []));
        api.respondItems(snap(B, []));
        api.failFetch({ kind: 'network' });
        api.failFetch({ kind: 'dns' });
      },
    });
    expect(many.text('rss-error-message')).toBe("Aucun flux n'a pu être chargé.");

    const gone = await render({
      ids: [A, B, C],
      prepare: (api) => {
        api.respondItems(snap(A, []));
        api.respondItems(snap(B, []));
        api.respondItems(snap(C, [art(3)]));
        api.failFetch({ kind: 'not_found' });
        api.failFetch({ kind: 'wrong_kind' });
        api.respondFetch(snap(C, [art(3)]));
      },
    });
    expect(gone.text('rss-missing')).toContain('2 sources de ce widget ont été retirées');
  });

  it('26. upToDate is cleared by the next refresh and by a fresh response', async () => {
    const t = await render({
      prepare: (api) => {
        api.respondItems(snap(A, [art(1)]));
        api.respondFetch(snap(A, [art(1)]));
        api.respondFetch(snap(A, [art(1)], { fromCache: true }));
      },
    });
    await t.click(t.q('rss-refresh'));
    expect(t.q('rss-up-to-date')).not.toBeNull();
    await t.click(t.q('rss-refresh'));
    expect(t.q('rss-up-to-date')).toBeNull();
    expect(t.q('rss-refreshing')).not.toBeNull();
    t.api.resolveNext(snap(A, [art(1)]));
    await t.settle();
    expect(t.q('rss-up-to-date')).toBeNull();
    expect(t.q('rss-age')).not.toBeNull();
  });

  it('27. shows the full retry time (HH:MM, user time zone)', async () => {
    const t = await render({
      prepare: (api) => {
        api.respondItems(snap(A, [art(1)]));
        api.failFetch({ kind: 'throttled', retryAfterMs: 120_000 });
      },
    });
    // 10:30 UTC + 2 min = 11:32 in Paris.
    expect(t.text('rss-banner')).toContain('Nouvel essai vers 11:32.');
  });
});
