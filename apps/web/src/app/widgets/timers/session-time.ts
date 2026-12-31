import { durationBetween } from '../../core/time';
import type { InstantIso, TimeSession } from '../../data';

// Durations of a session (spec timers-ringing 3.2). Pauses never count; nothing is negative.

/** Time spent running, up to the end, the pause in progress or `now`. */
export function elapsedMs(session: TimeSession, now: InstantIso): number {
  const until = session.endedAt ?? session.pausedAt ?? now;
  return Math.max(0, durationBetween(session.startedAt, until) - session.pausedMs);
}

/** Planned duration of a countdown; null for a stopwatch. */
export function plannedMs(session: TimeSession): number | null {
  if (session.endsAt === null) return null;
  return Math.max(0, durationBetween(session.startedAt, session.endsAt) - session.pausedMs);
}

/** Time left of a countdown, frozen while paused, at most the planned one; null for a stopwatch. */
export function remainingMs(session: TimeSession, now: InstantIso): number | null {
  const planned = plannedMs(session);
  if (session.endsAt === null || planned === null) return null;
  const left = durationBetween(session.pausedAt ?? now, session.endsAt);
  return Math.min(planned, Math.max(0, left));
}

/** Elapsed share of the planned duration, between 0 and 1. */
export function progressRatio(session: TimeSession, now: InstantIso): number {
  const planned = plannedMs(session);
  if (planned === null) return 0;
  if (planned === 0) return 1;
  return Math.min(1, elapsedMs(session, now) / planned);
}
