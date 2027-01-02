import { TestBed } from '@angular/core/testing';
import { CLOCK, DataError } from '../../data';
import { SOUND_REPOSITORY } from '../../data/schedule.tokens';
import { AppLock } from '../lock/app-lock';
import { FakeSoundRepository } from '../testing/fake-sound.repository';
import { SOUND_NOW, reminderAlert, sessionAlert } from '../testing/sound-alerts';
import { ManualClock } from '../time/testing/manual-clock';
import { addDuration } from '../time/zoned';
import { SoundChanges } from './sound-changes';
import { GestureGuard, ignoreKeyRepeat } from './gesture-guard';
import { SoundStore, alertKey } from './sound.store';

describe('SoundStore', () => {
  let clock: ManualClock;
  let repo: FakeSoundRepository;

  const flush = async (): Promise<void> => {
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
  };
  const elapse = async (ms: number): Promise<void> => {
    clock.advance(ms);
    await vi.advanceTimersByTimeAsync(ms);
  };
  const reads = (): number => repo.count('state');

  async function create(): Promise<SoundStore> {
    TestBed.configureTestingModule({
      providers: [
        { provide: CLOCK, useValue: clock },
        { provide: SOUND_REPOSITORY, useValue: repo },
      ],
    });
    const store = TestBed.inject(SoundStore);
    await flush();
    return store;
  }

  /** One read exactly `ms` after now, none before. */
  async function readsAt(ms: number): Promise<void> {
    const before = reads();
    await elapse(ms - 1);
    expect(reads()).toBe(before);
    await elapse(1);
    expect(reads()).toBe(before + 1);
  }

  function hide(hidden: boolean): void {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(hidden ? 'hidden' : 'visible');
    document.dispatchEvent(new Event('visibilitychange'));
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    clock = new ManualClock(SOUND_NOW);
    repo = new FakeSoundRepository();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('reads once at first use', async () => {
    repo.alerts = [reminderAlert('a')];
    const store = await create();
    expect(reads()).toBe(1);
    expect(store.state()?.alerts.map((a) => a.name)).toEqual(['a']);
  });

  it('reads 1 s after the next deadline', async () => {
    repo.nextDueAt = addDuration(SOUND_NOW, 10_000);
    await create();
    await readsAt(11_000);
  });

  it('reads every 30 s at most', async () => {
    repo.nextDueAt = addDuration(SOUND_NOW, 3_600_000);
    await create();
    await readsAt(30_000);
  });

  it('reads 5 s later while something rings, or 1 s after the end of the ring', async () => {
    repo.alerts = [reminderAlert('a', { leftMs: 60_000 })];
    await create();
    repo.alerts = [reminderAlert('a', { leftMs: 2_000 })];
    await readsAt(5_000);
    await readsAt(3_000);
  });

  it('retries a deadline already past after 1 s, then 2 s (launch)', async () => {
    repo.nextDueAt = addDuration(SOUND_NOW, -1_000);
    await create();
    await readsAt(1_000);
    await readsAt(2_000);
  });

  it('programs nothing while the window is hidden and reads once on return', async () => {
    repo.nextDueAt = addDuration(SOUND_NOW, 10_000);
    await create();
    hide(true);
    await elapse(3_600_000);
    expect(reads()).toBe(1);
    hide(false);
    await flush();
    expect(reads()).toBe(2);
  });

  it('reads when a store notifies a change', async () => {
    await create();
    TestBed.inject(SoundChanges).notify();
    await flush();
    expect(reads()).toBe(2);
  });

  it('keeps the last state after a failed read and retries 30 s later', async () => {
    repo.alerts = [reminderAlert('a')];
    const store = await create();
    repo.failNext('state');
    await store.refresh();
    expect(store.state()?.alerts).toHaveLength(1);
    await readsAt(30_000);
  });

  it('has no state and never reads again without a backend', async () => {
    repo.failNext('state', new DataError('unavailable', 'no Tauri'));
    const store = await create();
    expect(store.state()).toBeNull();
    await elapse(3_600_000);
    window.dispatchEvent(new Event('focus'));
    await store.refresh();
    expect(reads()).toBe(1);
  });

  it.each(['stop', 'close'] as const)('ignores a read that left before %s()', async (action) => {
    repo.alerts = [reminderAlert('a', { leftMs: 60_000 })];
    const store = await create();
    const release = repo.hold('state');
    const stale = store.refresh();
    const keys = [alertKey(repo.alerts[0])];
    await (action === 'stop' ? store.stop(keys) : store.close(keys));
    release();
    await stale;
    await flush();
    expect(store.state()?.alerts).toEqual([]);
  });

  it.each(['stop', 'close'] as const)(
    'ignores a read released while %s() is still closing',
    async (action) => {
      repo.alerts = [reminderAlert('a', { leftMs: 60_000 })];
      const store = await create();
      const keys = [alertKey(repo.alerts[0])];
      repo.alerts = [...repo.alerts, reminderAlert('later')];
      const releaseRead = repo.hold('state');
      const stale = store.refresh();
      const releaseClose = repo.hold('close');
      const done = action === 'stop' ? store.stop(keys) : store.close(keys);
      await flush();
      const during = store.state()?.alerts;
      releaseRead();
      await stale;
      expect(store.state()?.alerts).toEqual(during);
      releaseClose();
      await done;
    },
  );

  it('reads again 30 s after a read started by the timer failed', async () => {
    repo.nextDueAt = addDuration(SOUND_NOW, 10_000);
    await create();
    repo.failNext('state');
    await readsAt(11_000);
    await readsAt(30_000);
  });

  it('keeps following inside Tauri while Rust answers unavailable', async () => {
    (globalThis as Record<string, unknown>)['__TAURI_INTERNALS__'] = {};
    try {
      repo.alerts = [reminderAlert('a')];
      const store = await create();
      repo.failNext('state', new DataError('unavailable', 'restoring'));
      await store.refresh();
      expect(store.state()?.alerts).toHaveLength(1);
      await readsAt(30_000);
    } finally {
      delete (globalThis as Record<string, unknown>)['__TAURI_INTERNALS__'];
    }
  });

  it('follows a ring every 5 s even when the next deadline is already past', async () => {
    repo.nextDueAt = addDuration(SOUND_NOW, -1_000);
    repo.alerts = [reminderAlert('a', { leftMs: 60_000 })];
    await create();
    await readsAt(5_000);
    await readsAt(5_000);
  });

  it('keeps reading after an action that threw', async () => {
    const store = await create();
    vi.spyOn(TestBed.inject(AppLock), 'isLocked').mockImplementation(() => {
      throw new Error('unexpected');
    });
    await expect(store.stop([])).rejects.toThrow('unexpected');
    await flush();
    await store.refresh();
    expect(reads()).toBe(3);
  });

  it('holds the reads asked during an action, up to the end of sound_close', async () => {
    repo.alerts = [reminderAlert('a', { leftMs: 60_000 })];
    const store = await create();
    const releaseStop = repo.hold('stop');
    const releaseClose = repo.hold('close');
    const done = store.stop([alertKey(repo.alerts[0])]);
    const ask = async (): Promise<void> => {
      await store.refresh();
      TestBed.inject(SoundChanges).notify();
      window.dispatchEvent(new Event('focus'));
      await elapse(30_000);
    };
    await ask();
    releaseStop();
    await flush();
    await ask();
    expect(reads()).toBe(1);
    releaseClose();
    await done;
    await flush();
    expect(repo.log).toEqual(['state', 'stop', 'close', 'state']);
  });

  it('reads once when the last of two actions ends', async () => {
    repo.alerts = [reminderAlert('a'), reminderAlert('b')];
    const store = await create();
    const release = repo.hold('close');
    const first = store.close([alertKey(repo.alerts[0])]);
    await store.close([alertKey(repo.alerts[1])]);
    await flush();
    expect(reads()).toBe(1);
    release();
    await first;
    await flush();
    expect(reads()).toBe(2);
  });

  it('only silences when the application is locked', async () => {
    repo.alerts = [sessionAlert('t', 'countdown', { leftMs: 60_000 })];
    const store = await create();
    TestBed.inject(AppLock).lock('restore');
    expect(await store.stop([alertKey(repo.alerts[0])])).toBe('ok');
    expect(repo.count('stop')).toBe(1);
    expect(repo.count('close')).toBe(0);
    expect(store.state()?.alerts.map((a) => a.leftMs)).toEqual([null]);
  });

  it('never closes a line when muting, and restores the switch state on failure', async () => {
    repo.alerts = [reminderAlert('a', { leftMs: 60_000 })];
    const store = await create();
    expect(await store.setMuted(true)).toBe(true);
    await flush();
    expect(repo.count('close')).toBe(0);
    expect(store.state()).toMatchObject({ muted: true, total: 1 });
    repo.failNext('setMuted');
    expect(await store.setMuted(false)).toBe(false);
    await flush();
    expect(store.state()?.muted).toBe(true);
  });

  it('shows the new volume before the next read, and keeps the old one on failure', async () => {
    const store = await create();
    const releaseRead = repo.hold('state');
    expect(await store.setVolume(40)).toBe(true);
    expect(store.state()?.volume).toBe(40);
    releaseRead();
    await flush();
    repo.failNext('setVolume');
    expect(await store.setVolume(60)).toBe(false);
    await flush();
    expect(store.state()?.volume).toBe(40);
  });

  it('writes one volume at a time, then only the latest', async () => {
    const store = await create();
    const done = repo.hold('setVolume');
    const first = store.setVolume(60);
    void store.setVolume(50);
    const last = store.setVolume(20);
    expect(store.pendingVolume()).toBe(20);
    expect(repo.volumesWritten).toEqual([60]);
    done();
    expect(await first).toBe(true);
    expect(await last).toBe(true);
    expect(repo.volumesWritten).toEqual([60, 20]);
    expect(store.pendingVolume()).toBeNull();
    expect(store.volumeWrites()).toBeNull();
  });

  it('ignores a read that left before setVolume()', async () => {
    const store = await create();
    const release = repo.hold('state');
    const stale = store.refresh();
    await store.setVolume(30);
    release();
    await stale;
    expect(store.state()?.volume).toBe(30);
  });

  it('tests without reading the state again, and answers failed when refused', async () => {
    const store = await create();
    expect(await store.test(20)).toBe('played');
    repo.failNext('test');
    expect(await store.test(20)).toBe('failed');
    await flush();
    expect(reads()).toBe(1);
  });

  it('survives every command failing', async () => {
    const store = await create();
    for (const method of ['stop', 'close', 'setMuted'] as const) {
      repo.failNext(method, new DataError('unknown', 'Command not found'));
    }
    expect(await store.stop([])).toBe('stop-failed');
    expect(await store.close([])).toBe(false);
    expect(await store.setMuted(true)).toBe(false);
    expect(repo.closed).toHaveLength(1);
  });
});

describe('repeated gestures', () => {
  it('ignores the second click of a double click and 500 ms after a change', () => {
    const clock = new ManualClock(SOUND_NOW);
    const guard = new GestureGuard(clock);
    const click = (detail: number) => new MouseEvent('click', { detail });
    expect(guard.accepts(click(1))).toBe(true);
    expect(guard.accepts(click(2))).toBe(false);
    guard.changed();
    clock.advance(499);
    expect(guard.accepts(click(1))).toBe(false);
    expect(guard.accepts(click(0))).toBe(false);
    clock.advance(1);
    expect(guard.accepts(click(0))).toBe(true);
    // A clock set back does not freeze the buttons.
    guard.changed();
    clock.advance(-3_600_000);
    expect(guard.accepts(click(1))).toBe(true);
  });

  it('drops the repetitions of a held Enter or Space', () => {
    const press = (key: string, repeat: boolean): boolean => {
      const event = new KeyboardEvent('keydown', { key, repeat, cancelable: true });
      ignoreKeyRepeat(event);
      return event.defaultPrevented;
    };
    expect(press('Enter', false)).toBe(false);
    expect(press('Enter', true)).toBe(true);
    expect(press(' ', true)).toBe(true);
    expect(press('Tab', true)).toBe(false);
  });
});
