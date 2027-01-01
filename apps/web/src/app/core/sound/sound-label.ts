import type { InstantIso, LocalDateIso, SoundAlert, TimeSessionKind, TimeZoneId } from '../../data';
import { zoneCity } from '../time/zone-city';

// Pure texts of the sound bar and of its list (spec reliable-reminders 5.1). Translation and date
// formatting come from the caller: this file computes no date by hand.

export interface SoundFormat {
  t(key: string, params?: Record<string, unknown>): string;
  /** `HH:MM` of an instant in the user zone. */
  time(instant: InstantIso): string;
  /** Local date of an instant in the user zone. */
  day(instant: InstantIso): LocalDateIso;
  date(date: LocalDateIso, style: 'weekday-day-month' | 'day-month'): string;
  readonly today: LocalDateIso;
  readonly userZone: TimeZoneId;
}

/** A text split around the name, so that the name alone can be truncated and isolated. */
export interface SoundLabel {
  readonly prefix: string;
  readonly name: string | null;
  readonly suffix: string;
}

type ReminderAlert = Extract<SoundAlert, { kind: 'reminder' }>;

/** Private-use character standing for the name while the text is translated. */
const SLOT = '\uE000';
const P = 'sound.';

const PHASES: Readonly<Partial<Record<TimeSessionKind, string>>> = {
  pomodoro_work: 'work',
  pomodoro_short_break: 'shortBreak',
  pomodoro_long_break: 'longBreak',
};

/** Counted in the summary: a reminder that fell while nobody was there. */
export function isMissed(alert: SoundAlert): boolean {
  return alert.kind === 'reminder' && !alert.habit && alert.outcome !== 'on_time';
}

export function labelText(label: SoundLabel): string {
  return `${label.prefix}${label.name ?? ''}${label.suffix}`;
}

/** Complete sentence: a single line and the announcements. */
export function fullLabel(alert: SoundAlert, f: SoundFormat): SoundLabel {
  const label = (key: string, params: Record<string, unknown>): SoundLabel =>
    build(f, `full.${key}`, alert.name, params);
  let result: SoundLabel;
  if (alert.kind === 'session') {
    const when = whenText(alert, f, 'when');
    const phase = PHASES[alert.sessionKind];
    result =
      phase === undefined
        ? label('timer', { when })
        : label('pomodoro', { when, phase: f.t(`${P}phaseDone.${phase}`) });
  } else if (alert.habit) {
    const sounded = alert.rang || alert.leftMs !== null;
    result = label(sounded ? 'habitRang' : 'habitSilent', {
      when: whenText(alert, f, 'habitWhen') + zoneSuffix(alert, f),
    });
  } else {
    const when = whenText(alert, f, 'when') + zoneSuffix(alert, f);
    const key = isMissed(alert)
      ? 'missed'
      : alert.rang || alert.leftMs !== null
        ? 'rang'
        : 'silent';
    result = label(key, { when });
  }
  return capitalized(result);
}

/** Short form, used when several lines share the row. */
export function shortLabel(alert: SoundAlert, f: SoundFormat): SoundLabel {
  const date = f.day(alert.dueAt);
  const time = f.time(alert.dueAt);
  const at = date === f.today ? time : `${f.date(date, 'day-month')} ${time}`;
  return compact(alert, f, 'short', { at });
}

/** An item named after "Sonne : ". */
export function ringingLabel(alert: SoundAlert, f: SoundFormat): SoundLabel {
  return compact(alert, f, 'item', {});
}

function compact(
  alert: SoundAlert,
  f: SoundFormat,
  form: 'short' | 'item',
  params: Record<string, unknown>,
): SoundLabel {
  const key = `${form}.`;
  if (alert.kind === 'reminder') {
    return build(f, key + (alert.habit ? 'habit' : 'reminder'), alert.name, params);
  }
  const phase = PHASES[alert.sessionKind];
  if (phase === undefined) return build(f, `${key}timer`, alert.name, params);
  const phaseKey = form === 'item' ? 'phaseDone' : 'phase';
  return build(f, key + (alert.name === '' ? 'pomodoro' : 'pomodoroNamed'), alert.name, {
    ...params,
    phase: f.t(`${P}${phaseKey}.${phase}`),
  });
}

function build(
  f: SoundFormat,
  key: string,
  name: string,
  params: Record<string, unknown>,
): SoundLabel {
  // An untitled reminder is "rappel"; any other unnamed item drops the quotes.
  const isReminder = /(\.reminder|\.rang|\.silent|\.missed)$/.test(key);
  let subject = '';
  if (name !== '') subject = f.t(`${P}named`, { name: SLOT });
  else if (isReminder) subject = f.t(`${P}reminder`);
  const text = f
    .t(P + key, { ...params, name: subject })
    .replace(/ {2,}/g, ' ')
    .trim();
  const slot = text.indexOf(SLOT);
  if (slot < 0) return { prefix: text, name: null, suffix: '' };
  return { prefix: text.slice(0, slot), name, suffix: text.slice(slot + 1) };
}

function capitalized(label: SoundLabel): SoundLabel {
  return { ...label, prefix: label.prefix.charAt(0).toUpperCase() + label.prefix.slice(1) };
}

/** "à 10:00" today, otherwise "le jeu. 31 déc. à 10:00". */
function whenText(alert: SoundAlert, f: SoundFormat, root: 'when' | 'habitWhen'): string {
  const date = f.day(alert.dueAt);
  const time = f.time(alert.dueAt);
  return date === f.today
    ? f.t(`${P}${root}.time`, { time })
    : f.t(`${P}${root}.day`, { date: f.date(date, 'weekday-day-month'), time });
}

/** " (09:00 Paris)": the nominal time of a reminder whose zone differs from the user's. */
function zoneSuffix(alert: ReminderAlert, f: SoundFormat): string {
  if (alert.timeZone === f.userZone) return '';
  return ` (${alert.occurrenceKey.slice(11, 16)} ${zoneCity(alert.timeZone)})`;
}
