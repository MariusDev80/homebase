import {
  DataError,
  GOAL_LIMITS,
  type Clock,
  type Goal,
  type GoalInput,
  type GoalRepository,
} from '../../data';
import { hbTrim } from '../backup/hb-trim';
import { isValidLocalDate } from '../time/time-format';
import { ManualClock } from '../time/testing/manual-clock';

// Same set as `has_hidden_char` (Rust): control characters, then the bidi and format characters.
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FIRST_DAY = '1900-01-01';
const LAST_DAY = '2199-12-31';

/** Same error as the Rust `invalid_input`, so that `commandErrorDetails` reads its field. */
function invalid(field: string): DataError {
  return new DataError('invalid_input', 'Invalid input', {
    cause: { kind: 'invalid_input', field },
  });
}

/** A DataError shaped like the one `invokeCommand` builds: the Rust error is the cause. */
function rustError(dataKind: 'forbidden' | 'not_found' | 'conflict', kind: string): DataError {
  return new DataError(dataKind, 'Command failed', { cause: { kind } });
}

/** Deterministic lowercase UUID for the n-th fake goal. */
export function fakeGoalId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function plain(raw: string, max: number, field: string): string {
  const text = hbTrim(raw);
  const length = [...text].length;
  if (length < 1 || length > max || HIDDEN.test(text)) throw invalid(field);
  return text;
}

function integer(value: number, min: number, field: string): void {
  if (!Number.isInteger(value) || value < min || value > GOAL_LIMITS.maxValue) throw invalid(field);
}

/** In-memory GoalRepository following the semantics of the Rust commands (spec goals-widget 4.2). */
export class FakeGoalRepository implements GoalRepository {
  items: Goal[] = [];
  /** Number of calls per method, for "re-read" assertions. */
  readonly calls = {
    list: 0,
    create: 0,
    update: 0,
    addProgress: 0,
    setArchived: 0,
    remove: 0,
  };
  private counter = 0;
  private nextFailure: unknown;

  constructor(private readonly clock: Clock = new ManualClock()) {}

  /** The next call rejects with `error`. */
  failNext(error: unknown): void {
    this.nextFailure = error;
  }

  async list(): Promise<Goal[]> {
    this.calls.list++;
    this.check();
    return [...this.items].sort(
      (a, b) =>
        (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) || cmp(a.id, b.id),
    );
  }

  async create(input: GoalInput & { readonly id?: string }): Promise<Goal> {
    this.calls.create++;
    this.check();
    const id = input.id ?? fakeGoalId(++this.counter);
    if (!UUID.test(id)) throw invalid('id');
    const clean = this.validate(input);
    if (this.items.some((g) => g.id === id)) throw rustError('conflict', 'conflict');
    if (this.items.length >= GOAL_LIMITS.maxGoals) throw rustError('forbidden', 'limit_reached');
    const now = this.clock.nowIso();
    const goal: Goal = {
      id,
      ...clean,
      completedAt: clean.currentValue >= clean.targetValue ? now : null,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.items.push(goal);
    return goal;
  }

  async update(id: string, input: GoalInput): Promise<Goal> {
    this.calls.update++;
    this.check();
    const clean = this.validate(input);
    const existing = this.find(id);
    const now = this.clock.nowIso();
    const next: Goal = {
      ...existing,
      ...clean,
      completedAt: clean.currentValue >= clean.targetValue ? (existing.completedAt ?? now) : null,
      updatedAt: now,
    };
    return this.replace(next);
  }

  async addProgress(id: string, delta: number): Promise<Goal> {
    this.calls.addProgress++;
    this.check();
    const max = GOAL_LIMITS.maxValue;
    if (!Number.isInteger(delta) || delta === 0 || delta < -max || delta > max) {
      throw invalid('delta');
    }
    const existing = this.find(id);
    const value = Math.min(Math.max(existing.currentValue + delta, 0), max);
    if (value === existing.currentValue) return existing;
    const now = this.clock.nowIso();
    return this.replace({
      ...existing,
      currentValue: value,
      completedAt: value >= existing.targetValue ? (existing.completedAt ?? now) : null,
      updatedAt: now,
    });
  }

  async setArchived(id: string, archived: boolean): Promise<Goal> {
    this.calls.setArchived++;
    this.check();
    const existing = this.find(id);
    const now = this.clock.nowIso();
    return this.replace({
      ...existing,
      archivedAt: archived ? (existing.archivedAt ?? now) : null,
      updatedAt: now,
    });
  }

  async remove(id: string): Promise<boolean> {
    this.calls.remove++;
    this.check();
    const before = this.items.length;
    this.items = this.items.filter((g) => g.id !== id);
    return this.items.length < before;
  }

  private replace(next: Goal): Goal {
    this.items = this.items.map((g) => (g.id === next.id ? next : g));
    return next;
  }

  private find(id: string): Goal {
    const goal = this.items.find((g) => g.id === id);
    if (!goal) throw rustError('not_found', 'not_found');
    return goal;
  }

  /** Same order and field names as the Rust checks; texts are stored trimmed. */
  private validate(input: GoalInput): GoalInput {
    const title = plain(input.title, GOAL_LIMITS.titleMaxChars, 'title');
    const tag = input.tag === null ? null : plain(input.tag, GOAL_LIMITS.tagMaxChars, 'tag');
    const unit = input.unit === null ? null : plain(input.unit, GOAL_LIMITS.unitMaxChars, 'unit');
    integer(input.currentValue, 0, 'currentValue');
    integer(input.targetValue, 1, 'targetValue');
    if (input.dueOn !== null) {
      const ok =
        input.dueOn >= FIRST_DAY && input.dueOn <= LAST_DAY && isValidLocalDate(input.dueOn);
      if (!ok) throw invalid('dueOn');
    }
    return {
      title,
      tag,
      unit,
      currentValue: input.currentValue,
      targetValue: input.targetValue,
      dueOn: input.dueOn,
    };
  }

  private check(): void {
    if (this.nextFailure !== undefined) {
      const error = this.nextFailure;
      this.nextFailure = undefined;
      throw error;
    }
  }
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
