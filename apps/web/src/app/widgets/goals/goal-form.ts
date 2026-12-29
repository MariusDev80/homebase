import { codePointLength, hbTrim } from '../../core/backup/hb-trim';
import { commandErrorDetails } from '../../core/schedule';
import { addDays, addMonths, isValidLocalDate } from '../../core/time';
import { DataError, GOAL_LIMITS } from '../../data';
import type { Goal, GoalInput, LocalDateIso } from '../../data';
import { canonicalTag, parseCount } from './goal-progress';

// Pure logic of the goal form (spec goals-widget 6.4): form values <-> GoalInput. Dates only go
// through `core/time`.

export type GoalField = 'title' | 'tag' | 'unit' | 'current' | 'target' | 'dueOn';

export interface GoalFormState {
  readonly title: string;
  readonly tag: string;
  readonly unit: string;
  /** Typed text, read by `parseCount` on save. */
  readonly current: string;
  readonly target: string;
  /** `YYYY-MM-DD`, or empty for no due date. */
  readonly dueOn: string;
}

/** i18n key per field. */
export type GoalFormErrors = Partial<Record<GoalField, string>>;
export type GoalFormResult = { readonly input: GoalInput } | { readonly errors: GoalFormErrors };

const ERR = 'widgets.goals.errors.';
const FIRST_DAY = '1900-01-01';
const LAST_DAY = '2199-12-31';
// Same set as `has_hidden_char` (Rust): control characters, zero-width and bidi formatting.
const HIDDEN = /[\p{Cc}\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/u;

/** Bounds of the due date input (`<input type="date">`). */
export const DUE_MIN: LocalDateIso = FIRST_DAY;
export const DUE_MAX: LocalDateIso = LAST_DAY;

export function newGoalForm(tag: string | null): GoalFormState {
  return { title: '', tag: tag ?? '', unit: '', current: '0', target: '', dueOn: '' };
}

export function goalToForm(goal: Goal): GoalFormState {
  return {
    title: goal.title,
    tag: goal.tag ?? '',
    unit: goal.unit ?? '',
    current: String(goal.currentValue),
    target: String(goal.targetValue),
    dueOn: goal.dueOn ?? '',
  };
}

type TextCode = 'required' | 'tooLong' | 'invalidChar';

/** The trimmed text, or the code of its refusal. Empty is `required`. */
function plain(raw: string, max: number): { text: string } | { code: TextCode } {
  const text = hbTrim(raw);
  if (text === '') return { code: 'required' };
  if (codePointLength(text) > max) return { code: 'tooLong' };
  if (HIDDEN.test(text)) return { code: 'invalidChar' };
  return { text };
}

/**
 * Form values to a command input; refusals are keyed by field. `otherTags` = distinct tags of the
 * goals EXCEPT the one being edited (spec 5.2): an equal tag takes its spelling.
 */
export function formToInput(state: GoalFormState, otherTags: readonly string[]): GoalFormResult {
  const errors: GoalFormErrors = {};

  let title = '';
  const checkedTitle = plain(state.title, GOAL_LIMITS.titleMaxChars);
  if ('code' in checkedTitle) errors.title = `${ERR}title.${checkedTitle.code}`;
  else title = checkedTitle.text;

  let tag: string | null = null;
  if (hbTrim(state.tag) !== '') {
    const checked = plain(state.tag, GOAL_LIMITS.tagMaxChars);
    if ('code' in checked) errors.tag = `${ERR}tag.${checked.code}`;
    else tag = canonicalTag(checked.text, otherTags);
  }

  let unit: string | null = null;
  if (hbTrim(state.unit) !== '') {
    const checked = plain(state.unit, GOAL_LIMITS.unitMaxChars);
    if ('code' in checked) errors.unit = `${ERR}unit.${checked.code}`;
    else unit = checked.text;
  }

  let currentValue = 0;
  const current = parseCount(state.current);
  if (current.kind === 'ok') currentValue = current.value;
  else errors.current = `${ERR}current.${current.kind}`;

  let targetValue = 1;
  const target = parseCount(state.target);
  if (target.kind !== 'ok') errors.target = `${ERR}target.${target.kind}`;
  else if (target.value < 1) errors.target = `${ERR}target.tooSmall`;
  else targetValue = target.value;

  let dueOn: LocalDateIso | null = null;
  if (state.dueOn !== '') {
    const valid =
      isValidLocalDate(state.dueOn) && state.dueOn >= FIRST_DAY && state.dueOn <= LAST_DAY;
    if (valid) dueOn = state.dueOn;
    else errors.dueOn = `${ERR}dueOn.invalid`;
  }

  if (Object.keys(errors).length > 0) return { errors };
  return { input: { title, tag, unit, currentValue, targetValue, dueOn } };
}

/** Due date shortcuts, computed from today (month ends are clamped by `addMonths`). */
export function dueShortcut(today: LocalDateIso, span: 'week' | 'month' | 'quarter'): LocalDateIso {
  switch (span) {
    case 'week':
      return addDays(today, 7);
    case 'month':
      return addMonths(today, 1);
    case 'quarter':
      return addMonths(today, 3);
  }
}

export interface GoalProblem {
  /** `form` = no particular field. */
  readonly field: GoalField | 'form';
  readonly key: string;
}

const RUST_FIELDS: Readonly<Record<string, GoalField>> = {
  title: 'title',
  tag: 'tag',
  unit: 'unit',
  currentValue: 'current',
  targetValue: 'target',
  dueOn: 'dueOn',
};

/** Where a failed command must be shown (the Rust `field` is read by `commandErrorDetails`). */
export function problemOf(error: unknown): GoalProblem {
  if (!(error instanceof DataError)) return { field: 'form', key: `${ERR}unknown` };
  switch (error.kind) {
    case 'unavailable':
      return { field: 'form', key: 'common.desktopOnly' };
    case 'forbidden':
      return { field: 'form', key: 'widgets.goals.limit' };
    case 'busy':
      return { field: 'form', key: `${ERR}busy` };
    case 'not_found':
      return { field: 'form', key: `${ERR}notFound` };
    case 'invalid_input': {
      const field = RUST_FIELDS[commandErrorDetails(error).field ?? ''];
      return field === undefined
        ? { field: 'form', key: `${ERR}invalid` }
        : { field, key: `${ERR}${field}.invalid` };
    }
    default:
      return { field: 'form', key: `${ERR}unknown` };
  }
}
