import type { Goal, LocalDateIso } from '../../data';
import type { CalendarEvent } from '../../core/calendar/calendar-source';
import { compareLocalDates } from '../../core/time';

// Pure helper of the goals calendar source (spec goals-widget 5.4). No date arithmetic here.

function within(day: LocalDateIso, first: LocalDateIso, last: LocalDateIso): boolean {
  return compareLocalDates(day, first) >= 0 && compareLocalDates(day, last) <= 0;
}

/**
 * All-day events of the open goals (not archived, not reached) that have a due date. A due date in
 * the past is carried over to today (tone danger, status overdue, `originalOn` = due date), like the
 * todos; the id never changes.
 */
export function goalEvents(
  goals: readonly Goal[],
  days: { readonly firstOn: LocalDateIso; readonly lastOn: LocalDateIso },
  today: LocalDateIso,
): CalendarEvent[] {
  const events: CalendarEvent[] = [];
  for (const goal of goals) {
    const dueOn = goal.dueOn;
    if (goal.archivedAt !== null || goal.currentValue >= goal.targetValue || dueOn === null) {
      continue;
    }
    const overdue = compareLocalDates(dueOn, today) < 0;
    const day = overdue ? today : dueOn;
    if (!within(day, days.firstOn, days.lastOn)) continue;
    events.push({
      id: `goals:${goal.id}:`,
      sourceType: 'goals',
      sourceId: goal.id,
      occurrenceKey: null,
      title: goal.title,
      time: { kind: 'all-day', startOn: day, lastOn: day },
      tone: overdue ? 'danger' : 'attention',
      ...(overdue ? { status: 'overdue' as const, originalOn: dueOn } : {}),
    });
  }
  return events;
}
