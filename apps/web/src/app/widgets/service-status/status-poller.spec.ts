import { ProbeError } from '../../core/probes/probe-error';
import type { ProbeResult } from '../../core/probes/probe.types';
import { ManualClock } from '../../core/time/testing/manual-clock';
import { StatusPoller } from './status-poller';

const MIN = 60_000;

interface Pending {
  readonly id: string;
  resolve(result?: Partial<ProbeResult>): void;
  reject(error: unknown): void;
}

function build(options: { intervalMs?: number; cache?: Record<string, ProbeResult> } = {}) {
  const clock = new ManualClock('2026-01-01T12:00:00.000Z');
  const state = { intervalMs: options.intervalMs ?? 2 * MIN };
  const pending: Pending[] = [];
  const calls: string[] = [];
  const poller = new StatusPoller({
    run: (id) => {
      calls.push(id);
      return new Promise<ProbeResult>((resolve, reject) => {
        pending.push({
          id,
          resolve: (overrides) => resolve(probe(id, clock.nowIso(), overrides)),
          reject,
        });
      });
    },
    cached: (id) => options.cache?.[id] ?? null,
    nowIso: () => clock.nowIso(),
    intervalMs: () => state.intervalMs,
  });
  /** Answers every pending call, then lets the continuation run. */
  const settle = async (): Promise<void> => {
    for (const p of pending.splice(0)) p.resolve();
    await vi.advanceTimersByTimeAsync(0);
  };
  /** Moves both clocks together. */
  const advance = async (ms: number): Promise<void> => {
    clock.advance(ms);
    await vi.advanceTimersByTimeAsync(ms);
  };
  return { clock, state, pending, calls, poller, settle, advance };
}

function probe(id: string, checkedAt: string, overrides: Partial<ProbeResult> = {}): ProbeResult {
  return {
    targetId: id,
    checkedAt,
    fromCache: false,
    reachable: true,
    latencyMs: 5,
    httpStatus: 200,
    failure: null,
    minecraft: null,
    ...overrides,
  };
}

describe('StatusPoller', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('probes each target once on mount when nothing is cached', async () => {
    const { poller, calls, settle } = build();
    poller.setTargets(['a', 'b']);
    expect(calls).toEqual(['a', 'b']);
    expect(poller.states().get('a')).toEqual({ kind: 'checking' });
    expect(poller.inFlight()).toEqual(new Set(['a', 'b']));
    await settle();
    expect(poller.states().get('a')?.kind).toBe('result');
    expect(poller.inFlight().size).toBe(0);
    poller.destroy();
  });

  it('waits for checkedAt + interval when a fresh result is cached', async () => {
    const cached = probe('a', '2026-01-01T11:59:00.000Z');
    const { poller, calls, advance } = build({ cache: { a: cached } });
    poller.setTargets(['a']);
    expect(calls).toEqual([]);
    expect(poller.states().get('a')).toEqual({ kind: 'result', result: cached });
    // Cached one minute ago: due one minute from now.
    await advance(MIN - 1);
    expect(calls).toEqual([]);
    await advance(1);
    expect(calls).toEqual(['a']);
    poller.destroy();
  });

  it('probes at 0, 2 and 4 minutes with a 2 minute interval', async () => {
    const { poller, calls, settle, advance } = build();
    poller.setTargets(['a']);
    await settle();
    expect(calls).toHaveLength(1);
    await advance(2 * MIN);
    await settle();
    expect(calls).toHaveLength(2);
    await advance(2 * MIN);
    await settle();
    expect(calls).toHaveLength(3);
    poller.destroy();
  });

  it('never starts a second call for a target in flight, even by refresh', async () => {
    const { poller, calls, advance, settle } = build();
    poller.setTargets(['a']);
    await advance(10 * MIN);
    void poller.refresh();
    expect(calls).toEqual(['a']);
    await settle();
    poller.destroy();
  });

  it('refresh probes every target not in flight and resolves when they are done', async () => {
    const { poller, calls, pending, settle } = build();
    poller.setTargets(['a', 'b']);
    pending.find((p) => p.id === 'a')?.resolve();
    pending.splice(
      pending.findIndex((p) => p.id === 'a'),
      1,
    );
    await vi.advanceTimersByTimeAsync(0);
    let done = false;
    const refreshing = poller.refresh().then(() => (done = true));
    expect(calls).toEqual(['a', 'b', 'a']);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    await settle();
    await refreshing;
    expect(done).toBe(true);
    poller.destroy();
  });

  it('pauses without any timer, then resume probes only the due targets', async () => {
    const { poller, calls, settle, advance } = build();
    poller.setTargets(['a']);
    await settle();
    await advance(30_000);
    poller.pause();
    expect(vi.getTimerCount()).toBe(0);
    await advance(10 * MIN);
    expect(calls).toHaveLength(1);
    poller.setTargets(['a', 'b']);
    expect(calls).toHaveLength(1);
    poller.resume();
    // a is due; b has never been probed: both are due.
    expect(calls).toEqual(['a', 'a', 'b']);
    await settle();
    poller.pause();
    await advance(MIN);
    poller.resume();
    // Neither is due after one minute.
    expect(calls).toHaveLength(3);
    poller.destroy();
  });

  it.each([
    [5000, 5000],
    [0, 1000],
    [10 * MIN, 2 * MIN],
  ])('throttled with retryAfterMs %i retries after %i ms', async (retryAfterMs, expected) => {
    const { poller, calls, pending, advance } = build();
    poller.setTargets(['a']);
    pending[0].reject(new ProbeError('throttled', { retryAfterMs }));
    pending.splice(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(poller.states().get('a')).toEqual({ kind: 'checking' });
    await advance(expected - 1);
    expect(calls).toHaveLength(1);
    await advance(1);
    expect(calls).toHaveLength(2);
    poller.destroy();
  });

  it('turns not_found into missing and never probes it again', async () => {
    const { poller, calls, pending, advance } = build();
    poller.setTargets(['a']);
    pending[0].reject(new ProbeError('not_found'));
    pending.splice(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(poller.states().get('a')).toEqual({ kind: 'missing', reason: 'not_found' });
    await advance(30 * MIN);
    poller.resume();
    await poller.refresh();
    expect(calls).toHaveLength(1);
    poller.destroy();
  });

  it('turns wrong_kind into missing', async () => {
    const { poller, pending } = build();
    poller.setTargets(['a']);
    pending[0].reject(new ProbeError('wrong_kind'));
    await vi.advanceTimersByTimeAsync(0);
    expect(poller.states().get('a')).toEqual({ kind: 'missing', reason: 'wrong_kind' });
    poller.destroy();
  });

  it('stops calling after unavailable until resume', async () => {
    const { poller, calls, pending, advance } = build();
    poller.setTargets(['a']);
    pending[0].reject(new ProbeError('unavailable'));
    pending.splice(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(poller.states().get('a')?.kind).toBe('error');
    expect(vi.getTimerCount()).toBe(0);
    await advance(30 * MIN);
    expect(calls).toHaveLength(1);
    poller.resume();
    expect(calls).toHaveLength(2);
    poller.destroy();
  });

  it('keeps the result after another error and retries at the interval', async () => {
    const { poller, calls, pending, settle, advance } = build();
    poller.setTargets(['a']);
    await settle();
    await advance(2 * MIN);
    pending[0].reject(new ProbeError('busy'));
    pending.splice(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(poller.states().get('a')?.kind).toBe('result');
    await advance(2 * MIN);
    expect(calls).toHaveLength(3);
    poller.destroy();
  });

  it('shows an error when there is no result yet', async () => {
    const { poller, pending } = build();
    poller.setTargets(['a']);
    pending[0].reject(new ProbeError('busy'));
    await vi.advanceTimersByTimeAsync(0);
    const state = poller.states().get('a');
    expect(state?.kind).toBe('error');
    poller.destroy();
  });

  it('ignores the late result of a target removed in the meantime', async () => {
    const { poller, pending } = build();
    poller.setTargets(['a']);
    poller.setTargets([]);
    pending[0].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(poller.states().size).toBe(0);
    expect(poller.inFlight().size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    poller.destroy();
  });

  it('recomputes the due date after the interval went from 2 to 1 minute', async () => {
    const { poller, calls, state, settle, advance } = build();
    poller.setTargets(['a']);
    await settle();
    await advance(MIN + 1);
    expect(calls).toHaveLength(1);
    state.intervalMs = MIN;
    poller.reschedule();
    await advance(0);
    expect(calls).toHaveLength(2);
    poller.destroy();
  });

  it('does not lengthen a short throttled retry when the interval grows, nor wait longer', async () => {
    const { poller, calls, pending, state, advance } = build();
    poller.setTargets(['a']);
    pending[0].reject(new ProbeError('throttled', { retryAfterMs: 5000 }));
    pending.splice(0);
    await vi.advanceTimersByTimeAsync(0);
    state.intervalMs = 5 * MIN;
    poller.reschedule();
    await advance(5000);
    expect(calls).toHaveLength(2);
    poller.destroy();
  });

  it('shortens a throttled retry that exceeded a new, shorter interval', async () => {
    const { poller, calls, pending, state, advance } = build({ intervalMs: 15 * MIN });
    poller.setTargets(['a']);
    pending[0].reject(new ProbeError('throttled', { retryAfterMs: 10 * MIN }));
    pending.splice(0);
    await vi.advanceTimersByTimeAsync(0);
    state.intervalMs = MIN;
    poller.reschedule();
    await advance(MIN);
    expect(calls).toHaveLength(2);
    poller.destroy();
  });

  it('treats a clock set back by one hour as due', async () => {
    const { poller, calls, clock, settle } = build();
    poller.setTargets(['a']);
    await settle();
    clock.advance(-60 * MIN);
    poller.resume();
    expect(calls).toHaveLength(2);
    poller.destroy();
  });

  it('leaves no call and no timer after destroy', async () => {
    const { poller, calls, pending, advance } = build();
    poller.setTargets(['a']);
    poller.destroy();
    expect(vi.getTimerCount()).toBe(0);
    pending[0].resolve();
    await advance(10 * MIN);
    poller.resume();
    await poller.refresh();
    poller.setTargets(['a', 'b']);
    expect(calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
