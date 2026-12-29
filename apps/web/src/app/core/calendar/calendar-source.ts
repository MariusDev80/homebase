import type { InstantIso, LocalDateIso, TimeZoneId } from '../../data';

// Temporal part frozen by ADR-003 section 3.7; `tone` added by ADR-004 section 3.2.1 (no link and
// no editability field in v1).

/** Closed set of semantic tones; the view maps each to --hb-* tokens (a tinted card redefines
 *  them). Never a raw colour: no hex, no user-chosen colour in v1. */
export type CalendarTone = 'neutral' | 'accent' | 'success' | 'attention' | 'danger';

export const CALENDAR_TONES: readonly CalendarTone[] = [
  'neutral',
  'accent',
  'success',
  'attention',
  'danger',
];

/** Range [from, to); at most 62 days (MAX_CALENDAR_RANGE_DAYS). timeZone = display (user) zone, used to place
 *  all-day events. */
export interface CalendarRange {
  readonly from: InstantIso;
  readonly to: InstantIso;
  readonly timeZone: TimeZoneId;
}

export type CalendarEventTime =
  | {
      readonly kind: 'timed';
      readonly start: InstantIso;
      readonly end: InstantIso | null;
      readonly timeZone: TimeZoneId;
    }
  /** lastOn is inclusive (>= startOn); the calendar library adapter converts to an exclusive end. */
  | { readonly kind: 'all-day'; readonly startOn: LocalDateIso; readonly lastOn: LocalDateIso };

/** Optional semantic status (ADR-004 3.2.1 amendment). Drives the wording ("en retard", "fait"...),
 *  never the tone alone. */
export type CalendarEventStatus = 'overdue' | 'projected' | 'done' | 'planned';

export const CALENDAR_STATUSES: readonly CalendarEventStatus[] = [
  'overdue',
  'projected',
  'done',
  'planned',
];

export interface CalendarEvent {
  /** `${sourceType}:${sourceId}:${occurrenceKey ?? ''}`: stable between two calls. */
  readonly id: string;
  readonly sourceType: string;
  readonly sourceId: string;
  /** Occurrence key (ADR-003 3.5.4) or null for a non-recurring item. */
  readonly occurrenceKey: string | null;
  /** User data: rendered by interpolation, never as raw HTML. */
  readonly title: string;
  readonly time: CalendarEventTime;
  readonly tone: CalendarTone;
  /** Absent: an ordinary event. */
  readonly status?: CalendarEventStatus;
  /** Original date of an item shown on another day (an overdue todo carried over to today). Valid
   *  local date, checked by the aggregator; ignored by sources that do not carry items over. */
  readonly originalOn?: LocalDateIso;
}

export interface CalendarSource {
  /**
   * Rejects with DataError. A timed event is returned when its start is in [from, to) (no source
   * emits an `end`, so one that began before `from` is not returned); an all-day event is returned
   * when its days overlap the range.
   */
  listEvents(range: CalendarRange): Promise<readonly CalendarEvent[]>;
}
