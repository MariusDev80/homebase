import { DataError } from '../data-error';
import { parseGoal, parseGoalList } from './goal-wire';

const GOAL = {
  id: '00000000-0000-0000-0000-000000000000',
  title: 'Reach level 30',
  tag: 'SkyBlock',
  unit: 'levels',
  currentValue: 23,
  targetValue: 30,
  dueOn: '2027-01-31',
  completedAt: null,
  archivedAt: null,
  createdAt: '2026-12-29T10:00:00.000Z',
  updatedAt: '2026-12-29T10:00:00.000Z',
};

function corrupt(value: unknown): void {
  try {
    parseGoal(value);
  } catch (error) {
    expect(error).toBeInstanceOf(DataError);
    expect((error as DataError).kind).toBe('corrupt_data');
    return;
  }
  expect.unreachable('parseGoal should have thrown');
}

describe('parseGoal (CA-G2-1)', () => {
  it('accepts a valid DTO, including the all-zero id', () => {
    expect(parseGoal(GOAL)).toEqual(GOAL);
  });

  it('accepts nulls and a reached goal with its completion instant', () => {
    const done = {
      ...GOAL,
      tag: null,
      unit: null,
      dueOn: null,
      currentValue: 32,
      completedAt: '2026-12-30T10:00:00.000Z',
    };
    expect(parseGoal(done)).toEqual(done);
  });

  it('refuses the ids V11 refuses', () => {
    corrupt({ ...GOAL, id: '0'.repeat(36) });
    corrupt({ ...GOAL, id: '0000000-00000-0000-0000-000000000000' });
    corrupt({ ...GOAL, id: 'ABCDEF00-0000-0000-0000-000000000000' });
    corrupt({ ...GOAL, id: 'x' });
  });

  it('counts the title in code points', () => {
    expect(parseGoal({ ...GOAL, title: '\u{1F600}'.repeat(200) }).title).toHaveLength(400);
    corrupt({ ...GOAL, title: '\u{1F600}'.repeat(201) });
    corrupt({ ...GOAL, title: '' });
  });

  it('is wider than the SANE condition: blank text and bidi characters pass', () => {
    expect(parseGoal({ ...GOAL, title: '   ' }).title).toBe('   ');
    expect(parseGoal({ ...GOAL, title: 'a\u202Eb' }).title).toBe('a\u202Eb');
  });

  it('accepts the boundary vectors SANE lets through', () => {
    expect(parseGoal({ ...GOAL, unit: 'u'.repeat(24) }).unit).toHaveLength(24);
    expect(parseGoal({ ...GOAL, tag: '\u{1F600}'.repeat(32) }).tag).toHaveLength(64);
    expect(parseGoal({ ...GOAL, title: 'a\u0000b' }).title).toBe('a\u0000b');
    expect(parseGoal({ ...GOAL, title: '\u00A0\u00A0' }).title).toBe('\u00A0\u00A0');
  });

  it('bounds tag and unit', () => {
    expect(parseGoal({ ...GOAL, tag: 'x'.repeat(32) }).tag).toHaveLength(32);
    corrupt({ ...GOAL, tag: 'x'.repeat(33) });
    corrupt({ ...GOAL, tag: '' });
    corrupt({ ...GOAL, unit: 'x'.repeat(25) });
  });

  it('refuses unknown keys, non-integers and out-of-range values', () => {
    corrupt({ ...GOAL, extra: 1 });
    corrupt({ ...GOAL, currentValue: 1.5 });
    corrupt({ ...GOAL, currentValue: -1 });
    corrupt({ ...GOAL, targetValue: 0 });
    corrupt({ ...GOAL, targetValue: 1_000_000_000_001 });
    corrupt({ ...GOAL, currentValue: '23' });
  });

  it('refuses a completion instant that disagrees with the values', () => {
    corrupt({ ...GOAL, completedAt: '2026-12-30T10:00:00.000Z' });
    corrupt({ ...GOAL, currentValue: 30, completedAt: null });
  });

  it('refuses malformed dates and instants', () => {
    corrupt({ ...GOAL, dueOn: '2027-1-31' });
    corrupt({ ...GOAL, createdAt: 'yesterday' });
    corrupt({ ...GOAL, archivedAt: '2026-12-29' });
  });

  it('refuses non-objects and a list with one bad row', () => {
    corrupt(null);
    corrupt('goal');
    expect(parseGoalList([GOAL, GOAL])).toHaveLength(2);
    expect(() => parseGoalList([GOAL, { ...GOAL, id: 'x' }])).toThrow(DataError);
    expect(() => parseGoalList({})).toThrow(DataError);
  });
});
