import { TestBed } from '@angular/core/testing';
import { CLOCK, DataError, SETTINGS_REPOSITORY } from '../../data';
import { GOAL_REPOSITORY } from '../../data/goals.tokens';
import type { CalendarRange } from '../../core/calendar/calendar-source';
import { FakeGoalRepository } from '../../core/testing/fake-goal.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { SYSTEM_TIME_ZONE_READER } from '../../core/time';
import { ManualClock } from '../../core/time/testing/manual-clock';
import { GoalsCalendarSource } from './goals.calendar-source';

const RANGE: CalendarRange = {
  from: '2026-11-30T23:00:00.000Z',
  to: '2026-12-31T23:00:00.000Z',
  timeZone: 'Europe/Paris',
};

describe('GoalsCalendarSource', () => {
  let repo: FakeGoalRepository;

  function source(): GoalsCalendarSource {
    const clock = new ManualClock('2026-12-10T11:00:00.000Z');
    repo = new FakeGoalRepository(clock);
    TestBed.configureTestingModule({
      providers: [
        { provide: CLOCK, useValue: clock },
        { provide: GOAL_REPOSITORY, useValue: repo },
        { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
        { provide: SYSTEM_TIME_ZONE_READER, useValue: () => 'Europe/Paris' },
      ],
    });
    return TestBed.inject(GoalsCalendarSource);
  }

  const input = {
    title: 'Level 30',
    tag: null,
    unit: null,
    currentValue: 1,
    targetValue: 10,
    dueOn: '2026-12-20',
  };

  it('lists the due dates of open goals over the local days of the range', async () => {
    const s = source();
    await repo.create(input);
    await repo.create({ ...input, title: 'Late', dueOn: '2026-12-02' });
    await repo.create({ ...input, title: 'Next year', dueOn: '2027-02-01' });
    const events = await s.listEvents(RANGE);
    expect(events.map((e) => [e.title, e.tone])).toEqual([
      ['Level 30', 'attention'],
      ['Late', 'danger'],
    ]);
    expect(events[1]).toMatchObject({
      time: { kind: 'all-day', startOn: '2026-12-10', lastOn: '2026-12-10' },
      originalOn: '2026-12-02',
    });
  });

  it('rolls an overdue goal over to the local day, not the UTC one', async () => {
    const s = source();
    (TestBed.inject(CLOCK) as ManualClock).set('2026-12-10T23:30:00.000Z');
    window.dispatchEvent(new Event('focus'));
    await repo.create({ ...input, title: 'Due the 10th', dueOn: '2026-12-10' });
    const [event] = await s.listEvents(RANGE);
    expect(event).toMatchObject({
      status: 'overdue',
      originalOn: '2026-12-10',
      time: { kind: 'all-day', startOn: '2026-12-11', lastOn: '2026-12-11' },
    });
  });

  it('rejects when the read rejects', async () => {
    const s = source();
    repo.failNext(new DataError('unavailable', 'no'));
    await expect(s.listEvents(RANGE)).rejects.toMatchObject({ kind: 'unavailable' });
  });
});
