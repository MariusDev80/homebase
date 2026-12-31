import * as v from 'valibot';
import { WIDGET_TYPE_ID_PATTERN } from '../../core/widgets';

export const CALENDAR_AGENDA_DAYS = [7, 14, 31] as const;
export type CalendarAgendaDays = (typeof CALENDAR_AGENDA_DAYS)[number];
export type CalendarViewKind = 'agenda' | 'month';
export const CALENDAR_MAX_HIDDEN_SOURCES = 16;

/**
 * The navigation anchor is not stored: the widget always reopens on today.
 * `hiddenSources` (v2, O13) lists the widget types whose events are not shown; empty = all shown.
 */
export const calendarConfigSchema = v.object({
  view: v.picklist(['agenda', 'month']),
  agendaDays: v.picklist(CALENDAR_AGENDA_DAYS),
  hiddenSources: v.pipe(
    v.array(v.pipe(v.string(), v.regex(WIDGET_TYPE_ID_PATTERN))),
    v.maxLength(CALENDAR_MAX_HIDDEN_SOURCES),
  ),
});
export type CalendarConfig = v.InferOutput<typeof calendarConfigSchema>;
/** Version 1 (no `hiddenSources`) is no longer read: the only version is the current one. */
export const CALENDAR_CONFIG_VERSION = 2;
export const calendarDefaults = (): CalendarConfig => ({
  view: 'agenda',
  agendaDays: 14,
  hiddenSources: [],
});
