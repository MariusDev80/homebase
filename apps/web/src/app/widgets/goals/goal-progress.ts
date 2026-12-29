import type { Goal, LocalDateIso } from '../../data';
import { hbTrim } from '../../core/backup/hb-trim';
import { compareLocalDates, daysBetween } from '../../core/time';
import type { GoalsConfig } from './goals.config';

// Pure logic of the goals widget (spec goals-widget 5.2). Dates only go through core/time;
// instants are compared as strings (fixed format, ADR-003 3.1.1).

export type GoalState = 'done' | 'overdue' | 'today' | 'soon' | 'later' | 'open';

/** Largest count accepted by Rust and by the form. */
const MAX_COUNT = 1_000_000_000_000;

function reached(goal: Pick<Goal, 'currentValue' | 'targetValue'>): boolean {
  return goal.currentValue >= goal.targetValue;
}

/**
 * done: reached; else by `dueOn`: before today overdue, today, 1 to 7 days soon, later beyond,
 * no due date open.
 */
export function goalState(goal: Goal, today: LocalDateIso): GoalState {
  if (reached(goal)) return 'done';
  if (goal.dueOn === null) return 'open';
  if (compareLocalDates(goal.dueOn, today) < 0) return 'overdue';
  const days = daysBetween(today, goal.dueOn);
  if (days === 0) return 'today';
  return days <= 7 ? 'soon' : 'later';
}

/** floor(100 x current / target), at most 100; 100 only when reached. */
export function progressPercent(goal: Pick<Goal, 'currentValue' | 'targetValue'>): number {
  if (reached(goal)) return 100;
  return Math.min(99, Math.floor((100 * goal.currentValue) / goal.targetValue));
}

export type GoalSort = GoalsConfig['sort'];

function text(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Goals with a due date first (earliest first); `null` after. */
function byDue(a: Goal, b: Goal): number {
  if (a.dueOn === null || b.dueOn === null) {
    return a.dueOn === b.dueOn ? 0 : a.dueOn === null ? 1 : -1;
  }
  return compareLocalDates(a.dueOn, b.dueOn);
}

/** Descending ratio current / target, compared by cross product (exact, hence BigInt). */
function byRatioDesc(a: Goal, b: Goal): number {
  const left = BigInt(a.currentValue) * BigInt(b.targetValue);
  const right = BigInt(b.currentValue) * BigInt(a.targetValue);
  return left === right ? 0 : left > right ? -1 : 1;
}

/**
 * Open goals first, then reached ones (latest `completedAt` first). Open goals: `due` = with a due
 * date (ascending) then without (oldest first); `progress` = ratio descending, then due date, then
 * creation; `created` = newest first. Ties by id.
 */
export function sortGoals(goals: readonly Goal[], sort: GoalSort): Goal[] {
  const open = (a: Goal, b: Goal): number => {
    switch (sort) {
      case 'due':
        return byDue(a, b) || text(a.createdAt, b.createdAt);
      case 'progress':
        return byRatioDesc(a, b) || byDue(a, b) || text(a.createdAt, b.createdAt);
      case 'created':
        return text(b.createdAt, a.createdAt);
    }
  };
  return [...goals].sort((a, b) => {
    const doneA = reached(a);
    const doneB = reached(b);
    if (doneA !== doneB) return doneA ? 1 : -1;
    const order = doneA ? text(b.completedAt ?? '', a.completedAt ?? '') : open(a, b);
    return order || text(a.id, b.id);
  });
}

export function sameTag(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Not archived; same tag (without case) when the config has one; reached ones only if shown. */
export function visibleGoals(goals: readonly Goal[], config: GoalsConfig): Goal[] {
  const wanted = config.tag;
  return goals.filter(
    (goal) =>
      goal.archivedAt === null &&
      (wanted === null || (goal.tag !== null && sameTag(goal.tag, wanted))) &&
      (config.showCompleted || !reached(goal)),
  );
}

/** Distinct tags without case, spelled like the oldest goal that carries them, sorted in French. */
export function distinctTags(goals: readonly Goal[]): string[] {
  const oldestFirst = [...goals].sort((a, b) => text(a.createdAt, b.createdAt) || text(a.id, b.id));
  const seen = new Map<string, string>();
  for (const goal of oldestFirst) {
    if (goal.tag === null) continue;
    const key = goal.tag.toLowerCase();
    if (!seen.has(key)) seen.set(key, goal.tag);
  }
  const collator = new Intl.Collator('fr', { sensitivity: 'base' });
  return [...seen.values()].sort((a, b) => collator.compare(a, b));
}

/**
 * Trims the input; empty gives null. If one of `others` (tags of the OTHER goals) is equal without
 * case, its spelling wins.
 */
export function canonicalTag(raw: string, others: readonly string[]): string | null {
  const trimmed = hbTrim(raw);
  if (trimmed === '') return null;
  return others.find((other) => sameTag(other, trimmed)) ?? trimmed;
}

export type CountParse =
  | { readonly kind: 'ok'; readonly value: number }
  | { readonly kind: 'notANumber' }
  | { readonly kind: 'tooLarge' };

/** Removes U+0020, U+00A0 and U+202F; only ASCII digits remain valid, up to 10^12. */
export function parseCount(input: string): CountParse {
  const digits = input.replace(/[\u0020\u00a0\u202f]/gu, '');
  if (!/^[0-9]+$/.test(digits)) return { kind: 'notANumber' };
  const significant = digits.replace(/^0+(?=[0-9])/, '');
  if (significant.length > 13) return { kind: 'tooLarge' };
  const value = Number(significant);
  return value > MAX_COUNT ? { kind: 'tooLarge' } : { kind: 'ok', value };
}

/** Wraps user text so that bidi characters cannot reorder what surrounds it. */
export function isolate(value: string): string {
  return '\u2068' + value + '\u2069';
}
