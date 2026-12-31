import type { TimeSession } from '../../data';
import { elapsedMs, plannedMs, progressRatio, remainingMs } from './session-time';

const MIN = 60_000;
const START = '2026-11-16T10:00:00.000Z';

function session(change: Partial<TimeSession> = {}): TimeSession {
  return {
    id: 's',
    kind: 'countdown',
    label: '',
    startedAt: START,
    endsAt: '2026-11-16T10:10:00.000Z',
    endedAt: null,
    endReason: null,
    pausedAt: null,
    pausedMs: 0,
    ringing: false,
    createdAt: START,
    updatedAt: START,
    ...change,
  };
}

describe('session durations', () => {
  it('follows a running countdown', () => {
    const now = '2026-11-16T10:04:00.000Z';
    expect(elapsedMs(session(), now)).toBe(4 * MIN);
    expect(remainingMs(session(), now)).toBe(6 * MIN);
    expect(plannedMs(session())).toBe(10 * MIN);
    expect(progressRatio(session(), now)).toBeCloseTo(0.4);
  });

  it('freezes during a pause', () => {
    const paused = session({ pausedAt: '2026-11-16T10:04:00.000Z' });
    const later = '2026-11-16T11:04:00.000Z';
    expect(elapsedMs(paused, later)).toBe(4 * MIN);
    expect(remainingMs(paused, later)).toBe(6 * MIN);
    expect(progressRatio(paused, later)).toBeCloseTo(0.4);
  });

  it('leaves the finished pauses out', () => {
    // Paused one hour after 4 minutes, then resumed: the end moved by one hour.
    const resumed = session({ endsAt: '2026-11-16T11:10:00.000Z', pausedMs: 60 * MIN });
    const now = '2026-11-16T11:04:00.000Z';
    expect(elapsedMs(resumed, now)).toBe(4 * MIN);
    expect(plannedMs(resumed)).toBe(10 * MIN);
    expect(remainingMs(resumed, now)).toBe(6 * MIN);
  });

  it('uses the end of a finished session', () => {
    const ended = session({
      endedAt: '2026-11-16T10:30:00.000Z',
      endReason: 'stopped',
      pausedMs: 20 * MIN,
    });
    expect(elapsedMs(ended, '2026-11-17T00:00:00.000Z')).toBe(10 * MIN);
  });

  it('never goes negative and keeps the ratio within 0 and 1', () => {
    expect(elapsedMs(session(), '2026-11-16T09:00:00.000Z')).toBe(0);
    expect(remainingMs(session(), '2026-11-16T12:00:00.000Z')).toBe(0);
    expect(remainingMs(session(), '2026-11-16T09:59:59.000Z')).toBe(10 * MIN);
    expect(progressRatio(session(), '2026-11-16T09:00:00.000Z')).toBe(0);
    expect(progressRatio(session(), '2026-11-16T12:00:00.000Z')).toBe(1);
  });

  it('has no planned duration for a stopwatch', () => {
    const stopwatch = session({ kind: 'stopwatch', endsAt: null });
    expect(plannedMs(stopwatch)).toBeNull();
    expect(remainingMs(stopwatch, START)).toBeNull();
    expect(progressRatio(stopwatch, START)).toBe(0);
  });
});
