import * as v from 'valibot';
import { DataError } from '../data-error';
import type { Goal } from '../models';
import { hasInstantShape, hasLocalDateShape } from '../time-formats';

// Validation of the Rust goal responses (spec goals-widget 5.1). Rule: the front accepts everything
// the SANE condition of `data/goals.rs` lets through (it may accept more, never less), so a refusal
// here can only come from a defect of the Rust side. Bidi characters and spaces are accepted:
// they are isolated at display time.

const MAX_VALUE = 1_000_000_000_000;
/** Exactly the shape of V11 (8-4-4-4-12, lowercase hexadecimal). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 1 to `max` code points. */
const codePoints = (max: number) =>
  v.pipe(
    v.string(),
    v.check((value) => {
      const length = [...value].length;
      return length >= 1 && length <= max;
    }),
  );

const count = (min: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(MAX_VALUE));

const instant = () => v.pipe(v.string(), v.check(hasInstantShape));

const goalSchema = v.pipe(
  v.strictObject({
    id: v.pipe(v.string(), v.regex(UUID)),
    title: codePoints(200),
    tag: v.nullable(codePoints(32)),
    unit: v.nullable(codePoints(24)),
    currentValue: count(0),
    targetValue: count(1),
    dueOn: v.nullable(v.pipe(v.string(), v.check(hasLocalDateShape))),
    completedAt: v.nullable(instant()),
    archivedAt: v.nullable(instant()),
    createdAt: instant(),
    updatedAt: instant(),
  }),
  v.check((goal) => (goal.completedAt !== null) === goal.currentValue >= goal.targetValue),
);

function corrupt(): DataError {
  return new DataError('corrupt_data', 'Unexpected Goal shape from Rust');
}

/** Checks one Rust GoalDto; an unknown key or any invalid value is `corrupt_data`. */
export function parseGoal(value: unknown): Goal {
  const result = v.safeParse(goalSchema, value);
  if (!result.success) throw corrupt();
  return result.output;
}

export function parseGoalList(value: unknown): Goal[] {
  if (!Array.isArray(value)) throw corrupt();
  return value.map(parseGoal);
}
