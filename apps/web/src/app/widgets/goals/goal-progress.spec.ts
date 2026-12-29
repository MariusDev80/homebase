import type { Goal } from '../../data';
import {
  canonicalTag,
  distinctTags,
  goalState,
  isolate,
  parseCount,
  progressPercent,
  sameTag,
  sortGoals,
  visibleGoals,
} from './goal-progress';
import { goalsDefaults, type GoalsConfig } from './goals.config';

let counter = 0;
function goal(patch: Partial<Goal> = {}): Goal {
  const n = ++counter;
  const currentValue = patch.currentValue ?? 1;
  const targetValue = patch.targetValue ?? 10;
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    title: `Goal ${n}`,
    tag: null,
    unit: null,
    currentValue,
    targetValue,
    dueOn: null,
    completedAt: currentValue >= targetValue ? '2026-12-01T00:00:00.000Z' : null,
    archivedAt: null,
    createdAt: `2026-11-10T${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}:00.000Z`,
    updatedAt: '2026-11-10T00:00:00.000Z',
    ...patch,
  };
}

const ids = (goals: readonly Goal[]) => goals.map((g) => g.title);
const config = (patch: Partial<GoalsConfig> = {}): GoalsConfig => ({
  ...goalsDefaults(),
  ...patch,
});

describe('progressPercent', () => {
  it('floors and caps', () => {
    expect(progressPercent({ currentValue: 23, targetValue: 30 })).toBe(76);
    expect(progressPercent({ currentValue: 299, targetValue: 300 })).toBe(99);
    expect(progressPercent({ currentValue: 32, targetValue: 30 })).toBe(100);
    expect(progressPercent({ currentValue: 0, targetValue: 30 })).toBe(0);
  });
});

describe('goalState', () => {
  const today = '2026-12-10';
  const at = (dueOn: string | null, patch: Partial<Goal> = {}) =>
    goalState(goal({ dueOn, ...patch }), today);

  it('follows the due date', () => {
    expect(at('2026-12-09')).toBe('overdue');
    expect(at('2026-12-10')).toBe('today');
    expect(at('2026-12-11')).toBe('soon');
    expect(at('2026-12-17')).toBe('soon');
    expect(at('2026-12-18')).toBe('later');
    expect(at(null)).toBe('open');
  });

  it('is done as soon as the target is reached, even late', () => {
    expect(at('2026-12-01', { currentValue: 10, targetValue: 10 })).toBe('done');
  });
});

describe('sortGoals', () => {
  it('due: dated first, then undated by creation, reached last', () => {
    const a = goal({ title: 'a', dueOn: '2026-12-20' });
    const b = goal({ title: 'b', dueOn: '2026-12-15' });
    const c = goal({ title: 'c' });
    const d = goal({ title: 'd' });
    const done = goal({ title: 'done', currentValue: 10, dueOn: '2026-12-01' });
    expect(ids(sortGoals([done, d, c, a, b], 'due'))).toEqual(['b', 'a', 'c', 'd', 'done']);
  });

  it('progress: ratio descending, then due date, then creation', () => {
    const low = goal({ title: 'low', currentValue: 1, targetValue: 10 });
    const high = goal({ title: 'high', currentValue: 9, targetValue: 10 });
    const tieLate = goal({
      title: 'tieLate',
      currentValue: 5,
      targetValue: 10,
      dueOn: '2026-12-30',
    });
    const tieSoon = goal({
      title: 'tieSoon',
      currentValue: 50,
      targetValue: 100,
      dueOn: '2026-12-20',
    });
    const tieNone = goal({ title: 'tieNone', currentValue: 5, targetValue: 10 });
    expect(ids(sortGoals([low, tieNone, tieLate, high, tieSoon], 'progress'))).toEqual([
      'high',
      'tieSoon',
      'tieLate',
      'tieNone',
      'low',
    ]);
  });

  it('created: newest first; reached goals by latest completion; ties by id', () => {
    const a = goal({ title: 'a' });
    const b = goal({ title: 'b' });
    const early = goal({
      title: 'early',
      currentValue: 10,
      completedAt: '2026-12-01T00:00:00.000Z',
    });
    const late = goal({ title: 'late', currentValue: 10, completedAt: '2026-12-05T00:00:00.000Z' });
    expect(ids(sortGoals([early, a, late, b], 'created'))).toEqual(['b', 'a', 'late', 'early']);
    const x = goal({ title: 'x', createdAt: '2026-11-01T00:00:00.000Z' });
    const y = goal({ title: 'y', createdAt: '2026-11-01T00:00:00.000Z' });
    expect(ids(sortGoals([y, x], 'created'))).toEqual(['x', 'y']);
  });

  it('does not mutate its input', () => {
    const list = [goal({ dueOn: '2026-12-20' }), goal({ dueOn: '2026-12-15' })];
    const copy = [...list];
    sortGoals(list, 'due');
    expect(list).toEqual(copy);
  });
});

describe('visibleGoals', () => {
  const sky = goal({ title: 'sky', tag: 'SkyBlock' });
  const other = goal({ title: 'other', tag: 'Home' });
  const none = goal({ title: 'none' });
  const archived = goal({
    title: 'archived',
    tag: 'SkyBlock',
    archivedAt: '2026-12-02T00:00:00.000Z',
  });
  const done = goal({ title: 'done', tag: 'SkyBlock', currentValue: 10 });
  const all = [sky, other, none, archived, done];

  it('hides archived goals, keeps everything else without a tag filter', () => {
    expect(ids(visibleGoals(all, config()))).toEqual(['sky', 'other', 'none', 'done']);
  });

  it('filters by tag without case', () => {
    expect(ids(visibleGoals(all, config({ tag: 'skyblock' })))).toEqual(['sky', 'done']);
  });

  it('hides reached goals unless shown', () => {
    expect(ids(visibleGoals(all, config({ showCompleted: false })))).toEqual([
      'sky',
      'other',
      'none',
    ]);
  });
});

describe('tags', () => {
  it('sameTag ignores case only', () => {
    expect(sameTag('SkyBlock', 'skyblock')).toBe(true);
    expect(sameTag('Ecole', 'École')).toBe(false);
  });

  it('distinctTags keeps the oldest spelling and sorts in French', () => {
    const goals = [
      goal({ tag: 'zèbre', createdAt: '2026-01-01T00:00:00.000Z' }),
      goal({ tag: 'SKYBLOCK', createdAt: '2026-02-01T00:00:00.000Z' }),
      goal({ tag: 'SkyBlock', createdAt: '2026-01-15T00:00:00.000Z' }),
      goal({ tag: null }),
      goal({ tag: 'Alpha', createdAt: '2026-03-01T00:00:00.000Z' }),
    ];
    expect(distinctTags(goals)).toEqual(['Alpha', 'SkyBlock', 'zèbre']);
  });

  it('canonicalTag takes the spelling of the other goals (GL9, GL9b)', () => {
    expect(canonicalTag(' skyblock ', ['SkyBlock'])).toBe('SkyBlock');
    // The edited goal is the only carrier: its tag is not in `others`, the new casing stands.
    expect(canonicalTag('SkyBlock', [])).toBe('SkyBlock');
    expect(canonicalTag('SkyBlock', ['Home'])).toBe('SkyBlock');
    expect(canonicalTag('   ', ['SkyBlock'])).toBeNull();
    expect(canonicalTag('', [])).toBeNull();
  });
});

describe('parseCount', () => {
  it('accepts digits with thin and no-break spaces', () => {
    expect(parseCount('1 000 000')).toEqual({ kind: 'ok', value: 1_000_000 });
    expect(parseCount('1\u202F000')).toEqual({ kind: 'ok', value: 1000 });
    expect(parseCount('1\u00A0000')).toEqual({ kind: 'ok', value: 1000 });
    expect(parseCount('0')).toEqual({ kind: 'ok', value: 0 });
    expect(parseCount('000000000000000000042')).toEqual({ kind: 'ok', value: 42 });
    expect(parseCount('1000000000000')).toEqual({ kind: 'ok', value: 1_000_000_000_000 });
  });

  it('strips leading zeros before counting digits (pinned)', () => {
    expect(parseCount('000000000000001')).toEqual({ kind: 'ok', value: 1 });
    expect(parseCount('0000000000000')).toEqual({ kind: 'ok', value: 0 });
  });

  it('refuses anything else', () => {
    for (const text of ['', '  ', '-1', '1e3', '1,5', '1.5', 'abc', '\u0661\u0662']) {
      expect(parseCount(text), text).toEqual({ kind: 'notANumber' });
    }
  });

  it('flags values above 10^12', () => {
    expect(parseCount('1000000000001')).toEqual({ kind: 'tooLarge' });
    expect(parseCount('99999999999999999999')).toEqual({ kind: 'tooLarge' });
  });
});

describe('exact comparison', () => {
  it('ranks ratios that doubles cannot tell apart', () => {
    const t = 1_000_000_000_000;
    const higher = goal({ title: 'higher', currentValue: t - 1, targetValue: t });
    const lower = goal({ title: 'lower', currentValue: t - 2, targetValue: t - 1 });
    expect((t - 1) / t).toBe((t - 2) / (t - 1));
    expect(ids(sortGoals([lower, higher], 'progress'))).toEqual(['higher', 'lower']);
    expect(ids(sortGoals([higher, lower], 'progress'))).toEqual(['higher', 'lower']);
  });
});

describe('isolate', () => {
  it('wraps in first-strong isolate marks', () => {
    expect(isolate('a')).toBe('\u2068a\u2069');
  });
});
