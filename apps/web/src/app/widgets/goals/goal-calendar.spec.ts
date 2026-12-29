import type { Goal } from '../../data';
import { goalEvents } from './goal-calendar';

const DAYS = { firstOn: '2026-12-01', lastOn: '2026-12-31' };
const TODAY = '2026-12-10';

function goal(patch: Partial<Goal> = {}): Goal {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    title: 'Reach level 30',
    tag: null,
    unit: null,
    currentValue: 1,
    targetValue: 10,
    dueOn: '2026-12-20',
    completedAt: null,
    archivedAt: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...patch,
  };
}

describe('goalEvents (CA-G2-5)', () => {
  it('puts a due date in range on its day, tone attention', () => {
    expect(goalEvents([goal()], DAYS, TODAY)).toEqual([
      {
        id: 'goals:00000000-0000-4000-8000-000000000001:',
        sourceType: 'goals',
        sourceId: '00000000-0000-4000-8000-000000000001',
        occurrenceKey: null,
        title: 'Reach level 30',
        time: { kind: 'all-day', startOn: '2026-12-20', lastOn: '2026-12-20' },
        tone: 'attention',
      },
    ]);
  });

  it('keeps a due date today', () => {
    const [event] = goalEvents([goal({ dueOn: TODAY })], DAYS, TODAY);
    expect(event?.tone).toBe('attention');
  });

  it('omits a due date outside the range', () => {
    expect(goalEvents([goal({ dueOn: '2027-01-02' })], DAYS, TODAY)).toEqual([]);
    expect(
      goalEvents([goal({ dueOn: '2026-12-31' })], { ...DAYS, lastOn: '2026-12-30' }, TODAY),
    ).toEqual([]);
  });

  it('carries an overdue goal over to today', () => {
    const [event] = goalEvents([goal({ dueOn: '2026-12-02' })], DAYS, TODAY);
    expect(event).toMatchObject({
      id: 'goals:00000000-0000-4000-8000-000000000001:',
      time: { kind: 'all-day', startOn: TODAY, lastOn: TODAY },
      tone: 'danger',
      status: 'overdue',
      originalOn: '2026-12-02',
    });
  });

  it('omits an overdue goal when today is outside the range', () => {
    const range = { firstOn: '2026-11-01', lastOn: '2026-11-30' };
    expect(goalEvents([goal({ dueOn: '2026-11-15' })], range, TODAY)).toEqual([]);
  });

  it('omits reached, archived and undated goals', () => {
    expect(
      goalEvents(
        [goal({ currentValue: 10, completedAt: '2026-12-05T00:00:00.000Z' })],
        DAYS,
        TODAY,
      ),
    ).toEqual([]);
    expect(goalEvents([goal({ archivedAt: '2026-12-05T00:00:00.000Z' })], DAYS, TODAY)).toEqual([]);
    expect(goalEvents([goal({ dueOn: null })], DAYS, TODAY)).toEqual([]);
  });
});
