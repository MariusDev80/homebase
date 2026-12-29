import { TestBed } from '@angular/core/testing';
import { CLOCK, DataError, SETTINGS_REPOSITORY, type GoalInput } from '../../data';
import { GOAL_REPOSITORY } from '../../data/goals.tokens';
import { CalendarChanges } from '../calendar/calendar-changes';
import { FakeGoalRepository } from '../testing/fake-goal.repository';
import { FakeSettingsRepository } from '../testing/fake-settings.repository';
import { ManualClock } from '../time/testing/manual-clock';
import { SYSTEM_TIME_ZONE_READER } from '../time/time-zone';
import { GoalStore } from './goal.store';

const INPUT: GoalInput = {
  title: 'Level 30',
  tag: 'SkyBlock',
  unit: 'levels',
  currentValue: 23,
  targetValue: 30,
  dueOn: null,
};

describe('GoalStore (CA-G2-3)', () => {
  let clock: ManualClock;
  let repo: FakeGoalRepository;

  const flush = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(0);
  };

  async function create(): Promise<GoalStore> {
    TestBed.configureTestingModule({
      providers: [
        { provide: CLOCK, useValue: clock },
        { provide: GOAL_REPOSITORY, useValue: repo },
        { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
        { provide: SYSTEM_TIME_ZONE_READER, useValue: () => 'Europe/Paris' },
      ],
    });
    const store = TestBed.inject(GoalStore);
    TestBed.tick();
    await flush();
    return store;
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    clock = new ManualClock('2026-12-10T10:00:00.000Z');
    repo = new FakeGoalRepository(clock);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('reads at first use', async () => {
    const goal = await repo.create(INPUT);
    repo.calls.list = 0;
    const store = await create();
    expect(repo.calls.list).toBe(1);
    expect(store.goals().map((g) => g.id)).toEqual([goal.id]);
    expect(store.loading()).toBe(false);
    expect(store.error()).toBeNull();
  });

  it('re-reads on focus', async () => {
    await create();
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(repo.calls.list).toBe(2);
  });

  it('exposes a failed read without rejecting, and recovers on the next one', async () => {
    repo.failNext(new DataError('unavailable', 'no'));
    const store = await create();
    expect(store.error()?.kind).toBe('unavailable');
    expect(store.loading()).toBe(false);
    await store.refresh();
    expect(store.error()).toBeNull();
  });

  it('replaces the row with the answer and notifies the calendar, without re-reading', async () => {
    const store = await create();
    const changes = TestBed.inject(CalendarChanges);
    const before = changes.version();
    const created = await store.create(INPUT);
    expect(store.goals()).toEqual([created]);
    expect(changes.version()).toBe(before + 1);

    const stepped = await store.addProgress(created.id, 7);
    expect(stepped.currentValue).toBe(30);
    expect(stepped.completedAt).not.toBeNull();
    expect(store.goals()).toEqual([stepped]);

    const updated = await store.update(created.id, {
      ...INPUT,
      title: 'Renamed',
      currentValue: 30,
    });
    expect(store.goals()[0]?.title).toBe('Renamed');
    expect(updated.completedAt).toBe(stepped.completedAt);

    const archived = await store.setArchived(created.id, true);
    expect(store.goals()[0]?.archivedAt).toBe(archived.archivedAt);

    expect(await store.remove(created.id)).toBe(true);
    expect(store.goals()).toEqual([]);
    expect(changes.version()).toBe(before + 5);
    expect(repo.calls.list).toBe(1);
  });

  it('a failure rejects without touching the list or error', async () => {
    const store = await create();
    const created = await store.create(INPUT);
    const changes = TestBed.inject(CalendarChanges);
    const before = changes.version();
    repo.failNext(new DataError('forbidden', 'limit'));
    await expect(store.addProgress(created.id, 1)).rejects.toMatchObject({ kind: 'forbidden' });
    expect(store.goals()).toEqual([created]);
    expect(store.error()).toBeNull();
    expect(changes.version()).toBe(before);
    await expect(store.create({ ...INPUT, title: '' })).rejects.toMatchObject({
      kind: 'invalid_input',
    });
    expect(store.error()).toBeNull();
  });

  it('not_found re-reads', async () => {
    const store = await create();
    const created = await store.create(INPUT);
    repo.items = [];
    repo.calls.list = 0;
    await expect(store.addProgress(created.id, 1)).rejects.toMatchObject({ kind: 'not_found' });
    await flush();
    expect(repo.calls.list).toBe(1);
    expect(store.goals()).toEqual([]);
  });

  it('re-reads after a write when a read is in flight, and ignores the stale answer', async () => {
    const store = await create();
    const created = await store.create(INPUT);
    const stale = [created];
    let release!: (rows: typeof stale) => void;
    vi.spyOn(repo, 'list').mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    void store.refresh();
    const listCalls = vi.mocked(repo.list).mock.calls.length;
    await store.addProgress(created.id, 2);
    await flush();
    expect(vi.mocked(repo.list).mock.calls.length).toBe(listCalls + 1);
    release(stale);
    await flush();
    expect(store.goals()[0]?.currentValue).toBe(25);
  });

  it('never replaces a row with an older answer (out-of-order writes)', async () => {
    const store = await create();
    const created = await store.create(INPUT);
    let releaseFirst!: () => void;
    const original = repo.addProgress.bind(repo);
    vi.spyOn(repo, 'addProgress').mockImplementationOnce(async (id, delta) => {
      const row = await original(id, delta);
      await new Promise<void>((resolve) => (releaseFirst = resolve));
      return row;
    });
    const first = store.addProgress(created.id, 1);
    await flush();
    clock.advance(1000);
    const second = await store.addProgress(created.id, 1);
    expect(store.goals()[0]?.currentValue).toBe(25);
    releaseFirst();
    await first;
    expect(store.goals()[0]).toEqual(second);
  });
});
