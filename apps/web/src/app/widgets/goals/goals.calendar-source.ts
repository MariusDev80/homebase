import { Injectable, inject } from '@angular/core';
import { GOAL_REPOSITORY } from '../../data/goals.tokens';
import { rangeLocalDates } from '../../core/calendar/calendar-range';
import type {
  CalendarEvent,
  CalendarRange,
  CalendarSource,
} from '../../core/calendar/calendar-source';
import { Today } from '../../core/time';
import { goalEvents } from './goal-calendar';

/**
 * Calendar source of the goals widget (spec goals-widget 5.4): the due date of each open goal.
 * Reads the repository, not `GoalStore`.
 */
@Injectable({ providedIn: 'root' })
export class GoalsCalendarSource implements CalendarSource {
  private readonly repository = inject(GOAL_REPOSITORY);
  private readonly today = inject(Today);

  /** A rejection of the read rejects the source. */
  async listEvents(range: CalendarRange): Promise<readonly CalendarEvent[]> {
    const goals = await this.repository.list();
    return goalEvents(goals, rangeLocalDates(range), this.today.date());
  }
}
