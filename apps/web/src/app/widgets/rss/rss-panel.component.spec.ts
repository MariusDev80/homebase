import { ApplicationInitStatus, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { FEED_API } from '../../core/feeds';
import type { FeedSnapshot } from '../../core/feeds';
import { provideAppI18n } from '../../core/i18n';
import { FakeFeedApi, fakeFeedSnapshotPayload } from '../../core/testing/fake-feed-api';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { SYSTEM_TIME_ZONE_READER } from '../../core/time';
import { WIDGET_CONTEXT } from '../../core/widgets';
import type { WidgetContext } from '../../core/widgets';
import { SETTINGS_REPOSITORY } from '../../data';
import type { NetTarget } from '../../data/net-access';
import { RssPanelComponent } from './rss-panel.component';
import type { RssConfig } from './rss.config';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function target(n: number): NetTarget {
  return {
    id: uuid(n),
    kind: 'feed',
    scope: 'public',
    label: `Flux ${n}`,
    url: `https://hypixel.net/${n}.rss`,
    host: 'hypixel.net',
    port: null,
    consentedAt: '2026-12-10T10:00:00.000Z',
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
  };
}

interface Options {
  targets?: NetTarget[];
  selected?: string[];
  snapshots?: Map<string, FeedSnapshot>;
  updateConfig?: (next: RssConfig) => Promise<void>;
  prepare?: (api: FakeFeedApi) => void;
}

async function render(options: Options = {}) {
  TestBed.resetTestingModule();
  document.body.replaceChildren();
  const api = new FakeFeedApi();
  options.prepare?.(api);
  const config = signal<RssConfig>({ targetIds: options.selected ?? [] });
  const updateConfig = vi.fn((next: RssConfig): Promise<void> => {
    if (options.updateConfig) return options.updateConfig(next);
    config.set(next);
    return Promise.resolve();
  });
  const ctx: WidgetContext<RssConfig> = {
    instanceId: 'inst-1',
    type: 'rss',
    config,
    size: signal({ w: 4, h: 4 }),
    permissions: new Set(['network', 'open-url']),
    updateConfig,
  };
  TestBed.configureTestingModule({
    providers: [
      provideAppI18n(),
      provideRouter([]),
      { provide: WIDGET_CONTEXT, useValue: ctx },
      { provide: FEED_API, useValue: api },
      { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
      { provide: SYSTEM_TIME_ZONE_READER, useValue: () => 'Europe/Paris' },
    ],
  });
  await TestBed.inject(ApplicationInitStatus).donePromise;
  const fixture = TestBed.createComponent(RssPanelComponent);
  fixture.componentRef.setInput('targets', options.targets ?? [target(1), target(2), target(3)]);
  fixture.componentRef.setInput('snapshots', options.snapshots ?? new Map());
  const closed = vi.fn();
  const filterSaved = vi.fn();
  fixture.componentInstance.closed.subscribe(closed);
  fixture.componentInstance.filterSaved.subscribe(filterSaved);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
  const text = (id: string) => q(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const boxes = () =>
    Array.from(el.querySelectorAll<HTMLInputElement>('[data-testid="rss-source-checkbox"]'));
  const click = async (node: HTMLElement | null) => {
    if (!node) throw new Error('element not found');
    node.click();
    await settle();
  };
  const type = async (id: string, value: string) => {
    const field = q<HTMLTextAreaElement>(id);
    if (!field) throw new Error(`missing ${id}`);
    field.value = value;
    field.dispatchEvent(new Event('input'));
    await settle();
  };
  const openEditor = async () => {
    await click(q('rss-filter-edit'));
    expect(q('rss-filter-editor')).not.toBeNull();
  };
  await settle();
  return {
    fixture,
    el,
    api,
    config,
    updateConfig,
    closed,
    filterSaved,
    q,
    text,
    boxes,
    click,
    type,
    openEditor,
    settle,
  };
}

const FILTER = { authors: ['Hypixel Team'], titleContains: [] as string[] };
const withFilter = (id: string, filter: typeof FILTER | null) =>
  new Map<string, FeedSnapshot>([
    [id, { ...fakeFeedSnapshotPayload(id, 0), filter } as unknown as FeedSnapshot],
  ]);

describe('RssPanelComponent', () => {
  afterEach(() => document.body.replaceChildren());

  it('lists the given feed targets with their host and a group label', async () => {
    const t = await render();
    expect(t.boxes()).toHaveLength(3);
    expect(t.el.textContent).toContain('Flux 1');
    expect(t.el.textContent).toContain('hypixel.net');
    expect(t.q('rss-panel')?.getAttribute('role')).toBe('group');
  });

  it('checking saves the ids in the order of list()', async () => {
    const t = await render({ selected: [uuid(3)] });
    await t.click(t.boxes()[0]);
    expect(t.updateConfig).toHaveBeenLastCalledWith({ targetIds: [uuid(1), uuid(3)] });
    expect(t.text('rss-save-status')).toBe('Enregistré');
  });

  it('disables the unchecked boxes when 10 are checked', async () => {
    const targets = Array.from({ length: 11 }, (_, i) => target(i + 1));
    const t = await render({ targets, selected: targets.slice(0, 10).map((x) => x.id) });
    const boxes = t.boxes();
    expect(boxes.slice(0, 10).every((box) => !box.disabled)).toBe(true);
    expect(boxes[10].disabled).toBe(true);
    expect(t.q('rss-max-sources')).not.toBeNull();
  });

  it('shows a removed id as checked and lets it be unchecked', async () => {
    const gone = uuid(9);
    const t = await render({ selected: [uuid(1), gone] });
    const box = t.boxes().find((b) => b.dataset['targetId'] === gone);
    expect(box?.checked).toBe(true);
    expect(t.el.textContent).toContain('Source retirée');
    await t.click(box ?? null);
    expect(t.updateConfig).toHaveBeenLastCalledWith({ targetIds: [uuid(1)] });
  });

  it('keeps the removed ids after the known ones when another box is checked', async () => {
    const gone = uuid(9);
    const t = await render({ selected: [gone] });
    await t.click(t.boxes()[1]);
    expect(t.updateConfig).toHaveBeenLastCalledWith({ targetIds: [uuid(2), gone] });
  });

  it('restores the box and shows an error when the save is rejected', async () => {
    const t = await render({ updateConfig: () => Promise.reject(new Error('disk')) });
    await t.click(t.boxes()[0]);
    expect(t.boxes()[0].checked).toBe(false);
    expect(t.q('rss-save-error')).not.toBeNull();
  });

  it('says there is no feed when none is authorized', async () => {
    const t = await render({ targets: [] });
    expect(t.q('rss-no-feeds')).not.toBeNull();
  });

  it('links to the network access settings', async () => {
    const t = await render();
    expect(t.q('rss-manage-sources')?.getAttribute('href')).toBe('/settings#network-access');
  });

  it('offers a filter only for the checked sources and prefills the editor', async () => {
    const t = await render({ selected: [uuid(1)], snapshots: withFilter(uuid(1), FILTER) });
    expect(t.el.querySelectorAll('[data-testid="rss-filter-source"]')).toHaveLength(1);
    expect(t.text('rss-filter-summary')).toBe('Auteurs : Hypixel Team');
    await t.openEditor();
    expect(t.q<HTMLTextAreaElement>('rss-filter-authors')?.value).toBe('Hypixel Team');
    expect(t.q<HTMLTextAreaElement>('rss-filter-title')?.value).toBe('');
    expect(t.text('rss-filter-shared')).toContain('tous les widgets');
  });

  it('reads the history when the snapshot is unknown, and reports a failure', async () => {
    const ok = await render({
      selected: [uuid(1)],
      prepare: (api) =>
        api.respondItems({ ...fakeFeedSnapshotPayload(uuid(1), 0), filter: FILTER }),
    });
    await ok.openEditor();
    expect(ok.api.itemsCalls).toHaveLength(1);
    expect(ok.q<HTMLTextAreaElement>('rss-filter-authors')?.value).toBe('Hypixel Team');

    const ko = await render({
      selected: [uuid(1)],
      prepare: (api) => api.failItems({ kind: 'storage' }),
    });
    await ko.click(ko.q('rss-filter-edit'));
    expect(ko.q('rss-filter-editor')).toBeNull();
    expect(ko.q('rss-filter-load-error')).not.toBeNull();
  });

  it('saves a filter, shows the value returned by Rust and emits filterSaved', async () => {
    const t = await render({
      selected: [uuid(1)],
      snapshots: withFilter(uuid(1), null),
      prepare: (api) => api.respondFilter({ authors: ['Hypixel Team'], titleContains: [] }),
    });
    await t.openEditor();
    await t.type('rss-filter-authors', 'Hypixel Team');
    await t.click(t.q('rss-filter-save'));
    expect(t.api.filterCalls).toEqual([
      { targetId: uuid(1), filter: { authors: ['Hypixel Team'], titleContains: [] } },
    ]);
    expect(t.filterSaved).toHaveBeenCalledWith(uuid(1));
    expect(t.q('rss-filter-editor')).toBeNull();
    expect(t.text('rss-filter-summary')).toBe('Auteurs : Hypixel Team');
  });

  it('sends null when both fields are empty', async () => {
    const t = await render({
      selected: [uuid(1)],
      snapshots: withFilter(uuid(1), FILTER),
      prepare: (api) => api.respondFilter(null),
    });
    await t.openEditor();
    await t.type('rss-filter-authors', '');
    await t.click(t.q('rss-filter-save'));
    expect(t.api.filterCalls).toEqual([{ targetId: uuid(1), filter: null }]);
    expect(t.text('rss-filter-summary')).toBe('Aucun filtre');
  });

  it('refuses 11 lines under the field without calling Rust', async () => {
    const t = await render({ selected: [uuid(1)], snapshots: withFilter(uuid(1), null) });
    await t.openEditor();
    await t.type('rss-filter-title', Array.from({ length: 11 }, (_, i) => `m${i}`).join('\n'));
    await t.click(t.q('rss-filter-save'));
    expect(t.text('rss-filter-title-error')).toBe('10 lignes au plus.');
    expect(t.q('rss-filter-title')?.getAttribute('aria-invalid')).toBe('true');
    expect(t.api.filterCalls).toHaveLength(0);
  });

  it('shows the message of a rejected save and keeps the editor open', async () => {
    const t = await render({
      selected: [uuid(1)],
      snapshots: withFilter(uuid(1), null),
      prepare: (api) => api.failFilter({ kind: 'invalid_input', field: 'authors' }),
    });
    await t.openEditor();
    await t.type('rss-filter-authors', 'x');
    await t.click(t.q('rss-filter-save'));
    expect(t.text('rss-filter-error')).toBe('Valeur refusée.');
    expect(t.q('rss-filter-editor')).not.toBeNull();
    expect(t.filterSaved).not.toHaveBeenCalled();
  });

  it('ignores a double click on save', async () => {
    const t = await render({ selected: [uuid(1)], snapshots: withFilter(uuid(1), null) });
    await t.openEditor();
    await t.type('rss-filter-authors', 'x');
    const save = t.q('rss-filter-save');
    save?.click();
    save?.click();
    await t.settle();
    expect(t.api.filterCalls).toHaveLength(1);
  });

  it('Escape closes the editor alone, then the panel', async () => {
    const t = await render({ selected: [uuid(1)], snapshots: withFilter(uuid(1), null) });
    await t.openEditor();
    t.q('rss-filter-authors')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await t.settle();
    expect(t.q('rss-filter-editor')).toBeNull();
    expect(t.closed).not.toHaveBeenCalled();
    t.q('rss-back')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await t.settle();
    expect(t.closed).toHaveBeenCalledTimes(1);
  });

  it('links the field errors to their textarea with aria-describedby (with the hint)', async () => {
    const t = await render({ selected: [uuid(1)], snapshots: withFilter(uuid(1), null) });
    await t.openEditor();
    await t.type('rss-filter-title', Array.from({ length: 11 }, (_, i) => `m${i}`).join('\n'));
    await t.click(t.q('rss-filter-save'));
    const field = t.q('rss-filter-title');
    const error = t.q('rss-filter-title-error');
    const described = (field?.getAttribute('aria-describedby') ?? '').split(' ');
    expect(error?.id).toBeTruthy();
    expect(described).toContain(error?.id);
    expect(described).toHaveLength(2);
  });

  it('puts an unchecked box back to checked when unchecking fails to save', async () => {
    const t = await render({
      selected: [uuid(1)],
      updateConfig: () => Promise.reject(new Error('disk')),
    });
    await t.click(t.boxes()[0]);
    expect(t.boxes()[0].checked).toBe(true);
  });

  it('shows an error with a retry, never "removed" or "no feed", while the list is unknown', async () => {
    const t = await render({ targets: [], selected: [uuid(9)] });
    t.fixture.componentRef.setInput('targetsState', 'error');
    t.fixture.detectChanges();
    expect(t.q('rss-targets-error')).not.toBeNull();
    expect(t.q('rss-no-feeds')).toBeNull();
    expect(t.el.textContent).not.toContain('Source retirée');
    const retry = vi.fn();
    t.fixture.componentInstance.retryTargets.subscribe(retry);
    await t.click(t.q('rss-targets-retry'));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
