import { JsonObject } from './json';
import type { InstantIso, LocalDateIso, LocalDateTimeIso, TimeZoneId } from './time-formats';

export const DEFAULT_DASHBOARD_ICON = 'th-large';
/** Same shape as the CHECK of V4. The closed list lives in core/dashboard/dashboard-icons.ts. */
export const DASHBOARD_ICON_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

/** Same bound as the CHECK of V5, in code points of the serialized object. */
export const MAX_DASHBOARD_THEME_CHARS = 4096;
/** Same as the DEFAULT of V5. */
export const DEFAULT_DASHBOARD_THEME_VERSION = 1;

export interface Dashboard {
  id: string;
  name: string;
  sortOrder: number;
  icon: string;
  /** Opaque versioned object (V5); interpreted by core/dashboard/dashboard-theme.ts. */
  theme: JsonObject;
  themeVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface GridRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WidgetInstanceRecord {
  id: string;
  dashboardId: string;
  widgetType: string;
  grid: GridRect;
  config: JsonObject;
  configVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface NewDashboard {
  id?: string;
  name: string;
  icon?: string;
  /** Copied as is (e.g. the overflow dashboard inherits it); default {} and version 1. */
  theme?: JsonObject;
  themeVersion?: number;
}

export interface DashboardPatch {
  name: string;
  icon: string;
}

export interface NewWidgetInstance {
  id?: string;
  dashboardId: string;
  widgetType: string;
  grid: GridRect;
  config: JsonObject;
  configVersion: number;
}

export interface LayoutItem {
  id: string;
  grid: GridRect;
}

export interface Note {
  id: string;
  /** Owning widget instance (the note is deleted with it); null = standalone. */
  widgetInstanceId: string | null;
  title: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

export interface NewNote {
  id?: string;
  widgetInstanceId?: string | null;
  title?: string;
  body?: string;
}

export interface Shortcut {
  id: string;
  label: string;
  url: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface NewShortcut {
  id?: string;
  label: string;
  url: string;
}

export interface ShortcutFields {
  label: string;
  url: string;
}

export interface TodoList {
  id: string;
  /** Owning widget instance (the list is deleted with it); null = standalone. */
  widgetInstanceId: string | null;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface NewTodoList {
  id?: string;
  widgetInstanceId?: string | null;
  name: string;
}

/** Same bound as the CHECK of V6 (the repository counts UTF-16 units, which is stricter). */
export const TODO_DESCRIPTION_MAX = 10_000;
/** Title length bounds, after trim (CHECK of V3). */
export const TODO_TITLE_MAX = 500;
/** Repetition rule length bounds (CHECK of V6). */
export const TODO_RRULE_MIN = 10;
export const TODO_RRULE_MAX = 256;

export interface Todo {
  id: string;
  listId: string;
  title: string;
  /** Plain text, '' when none (V6). Rendered by interpolation only. */
  description: string;
  /** Wall-clock due date `YYYY-MM-DD` (ADR-003), or null. */
  dueOn: LocalDateIso | null;
  /** Repetition rule (canonical subset of core/time/date-rule.ts, no DTSTART), anchored on dueOn;
   *  null = no repetition. Never set without dueOn (CHECK of V6). Not interpreted here. */
  rrule: string | null;
  /** Flag shown on the row (V6, stored 0/1). */
  important: boolean;
  /** Instant `YYYY-MM-DDTHH:MM:SS.sssZ` of completion, or null when not completed. */
  completedAt: InstantIso | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface NewTodo {
  id?: string;
  listId: string;
  title: string;
  dueOn?: string | null;
}

/** Search hit on a note; `excerpt` is a short plain-text extract (may be empty). */
export interface NoteSearchHit {
  id: string;
  title: string;
  widgetInstanceId: string | null;
  excerpt: string;
}

/** Search hit on a todo; `widgetInstanceId` is the one of its list. */
export interface TodoSearchHit {
  id: string;
  title: string;
  listId: string;
  widgetInstanceId: string | null;
  completedAt: InstantIso | null;
  /** Short plain-text extract of the description (may be empty). */
  excerpt: string;
}

export interface TodoChanges {
  title?: string;
  /** undefined keeps the current value; null clears it, and the rule with it. */
  dueOn?: string | null;
  /** undefined keeps the current value; '' clears it. */
  description?: string;
  /** undefined keeps the current value; null removes the repetition. A rule needs a due date. */
  rrule?: string | null;
  /** undefined keeps the current value; null is invalid_input. Sent as a JSON boolean (Rust `Option<bool>`). */
  important?: boolean;
}

// Timers and reminders (spec timers-reminders 4.7). Rows are owned by the Rust scheduler: the
// front only reads and writes them through typed commands (data/tauri).

export type ReminderStatus = 'scheduled' | 'finished' | 'disabled' | 'invalid';

export interface Reminder {
  readonly id: string;
  readonly title: string;
  readonly startLocal: LocalDateTimeIso;
  readonly timeZone: TimeZoneId;
  readonly rrule: string | null;
  readonly exdates: readonly LocalDateTimeIso[];
  readonly enabled: boolean;
  readonly nextFireAt: InstantIso | null;
  readonly nextFireKey: LocalDateTimeIso | null;
  readonly status: ReminderStatus;
  /** Set at creation: the reminder rings until it is acknowledged (spec timers-ringing). */
  readonly alarm: boolean;
  readonly createdAt: InstantIso;
  readonly updatedAt: InstantIso;
}

export interface ReminderInput {
  readonly title: string;
  readonly startLocal: LocalDateTimeIso;
  readonly timeZone: TimeZoneId;
  readonly rrule: string | null;
  readonly exdates: readonly LocalDateTimeIso[];
  readonly enabled: boolean;
}

export type DeliveryOutcome = 'on_time' | 'late' | 'missed';

export interface ReminderDelivery {
  readonly reminderId: string;
  readonly title: string;
  readonly timeZone: TimeZoneId;
  readonly occurrenceKey: LocalDateTimeIso;
  readonly dueAt: InstantIso;
  readonly outcome: DeliveryOutcome;
  readonly skippedCount: number;
  readonly seenAt: InstantIso | null;
  readonly alarm: boolean;
  readonly createdAt: InstantIso;
  /** The ring was actually played for this delivery (spec reliable-reminders 3.2). */
  readonly rang: boolean;
}

export type TimeSessionKind =
  'stopwatch' | 'countdown' | 'pomodoro_work' | 'pomodoro_short_break' | 'pomodoro_long_break';

export interface TimeSession {
  readonly id: string;
  readonly kind: TimeSessionKind;
  readonly label: string;
  readonly startedAt: InstantIso;
  readonly endsAt: InstantIso | null;
  readonly endedAt: InstantIso | null;
  readonly endReason: 'completed' | 'stopped' | null;
  /** Start of the pause in progress (stopwatch and countdown only). */
  readonly pausedAt: InstantIso | null;
  /** Total of the finished pauses. */
  readonly pausedMs: number;
  /** A countdown that ended and waits to be acknowledged. */
  readonly ringing: boolean;
  readonly createdAt: InstantIso;
  readonly updatedAt: InstantIso;
}

/** What holds a line of the sound bar, as sent back to `sound_close` (spec reliable-reminders 4.4). */
export type SoundAlertKey =
  | {
      readonly kind: 'reminder';
      readonly reminderId: string;
      readonly occurrenceKey: LocalDateTimeIso;
    }
  | { readonly kind: 'session'; readonly id: string };

/** An open line of the sound bar. */
export type SoundAlert =
  | {
      readonly kind: 'reminder';
      readonly reminderId: string;
      readonly occurrenceKey: LocalDateTimeIso;
      readonly habit: boolean;
      /** Current title, possibly empty. */
      readonly name: string;
      readonly timeZone: TimeZoneId;
      readonly dueAt: InstantIso;
      readonly outcome: DeliveryOutcome;
      readonly rang: boolean;
      readonly skippedCount: number;
      /** Ring time left; null when the item is not ringing. */
      readonly leftMs: number | null;
    }
  | {
      readonly kind: 'session';
      readonly id: string;
      readonly sessionKind: TimeSessionKind;
      readonly name: string;
      readonly dueAt: InstantIso;
      readonly leftMs: number | null;
    };

/** What `sound_test` did (spec sound-volume 2.3). */
export type SoundTestOutcome = 'played' | 'ringing' | 'failed';

export interface SoundState {
  readonly muted: boolean;
  /** Ring volume: 10 to 100, by steps of 10. */
  readonly volume: number;
  /** Open lines, by `dueAt` descending, 200 at most. */
  readonly alerts: readonly SoundAlert[];
  /** Real number of open lines. */
  readonly total: number;
  readonly nextDueAt: InstantIso | null;
}

export type WeekdayCode = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';

export type HabitSchedule =
  | { readonly kind: 'days'; readonly days: readonly WeekdayCode[] }
  | { readonly kind: 'weekly'; readonly target: number };

export interface HabitReminderInput {
  /** HH:MM */
  readonly time: string;
  readonly days: readonly WeekdayCode[];
  readonly timeZone: TimeZoneId;
  readonly enabled: boolean;
}

export interface HabitReminder extends HabitReminderInput {
  readonly reminderId: string;
  readonly nextFireAt: InstantIso | null;
  readonly nextFireKey: LocalDateTimeIso | null;
  readonly status: ReminderStatus;
}

export interface HabitInput {
  readonly title: string;
  readonly schedule: HabitSchedule;
  readonly startOn: LocalDateIso;
  readonly reminder: HabitReminderInput | null;
}

export interface Habit extends Omit<HabitInput, 'reminder'> {
  readonly id: string;
  readonly archivedAt: InstantIso | null;
  readonly reminder: HabitReminder | null;
  readonly createdAt: InstantIso;
  readonly updatedAt: InstantIso;
}

export interface HabitCheck {
  readonly habitId: string;
  readonly dayOn: LocalDateIso;
}

/** Mirrors MAX_HABITS, TITLE_MAX_CHARS and HABIT_RANGE_MAX_DAYS of `schedule/mod.rs`. */
export const HABIT_LIMITS = { maxHabits: 100, titleMaxChars: 200, historyDays: 400 } as const;

/** Fields of a goal the user edits (spec goals-widget 5.1). Counts are whole numbers. */
export interface GoalInput {
  readonly title: string;
  readonly tag: string | null;
  readonly unit: string | null;
  readonly currentValue: number;
  readonly targetValue: number;
  readonly dueOn: LocalDateIso | null;
}

export interface Goal extends GoalInput {
  readonly id: string;
  /** Set by Rust if and only if `currentValue >= targetValue`. */
  readonly completedAt: InstantIso | null;
  readonly archivedAt: InstantIso | null;
  readonly createdAt: InstantIso;
  readonly updatedAt: InstantIso;
}

/** Mirrors the bounds of `data/goals.rs` and V11 (texts in code points). */
export const GOAL_LIMITS = {
  maxGoals: 200,
  titleMaxChars: 200,
  tagMaxChars: 32,
  unitMaxChars: 24,
  maxValue: 1_000_000_000_000,
} as const;

/**
 * Bounds enforced by the Rust scheduler; they MUST stay equal to the constants of
 * `apps/desktop/src-tauri/src/schedule/mod.rs` (the Rust is authoritative, the front only mirrors
 * them for fakes and form hints). Texts are counted in code points.
 */
export const SCHEDULE_LIMITS = {
  maxReminders: 1000,
  maxRunningSessions: 20,
  titleMaxChars: 200,
  labelMaxChars: 100,
  durationMinMs: 1_000,
  durationMaxMs: 86_400_000,
  /** Largest `limit` of the delivery and history reads. */
  listMaxLimit: 200,
  /** ADR-003 section 3.5.3. */
  maxExdates: 366,
} as const;
