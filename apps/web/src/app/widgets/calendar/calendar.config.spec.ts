import * as v from 'valibot';
import { resolveConfig } from '../../core/widgets';
import { calendarConfigSchema, calendarDefaults } from './calendar.config';
import { calendarWidget } from './calendar.definition';

describe('calendar configuration v2 (CA-CO4-1)', () => {
  it('reads version 2 and refuses version 1', () => {
    const v1 = { view: 'month', agendaDays: 7 };
    expect(resolveConfig(calendarWidget.config, 2, { ...v1, hiddenSources: [] }).status).toBe('ok');
    expect(resolveConfig(calendarWidget.config, 1, v1)).toMatchObject({
      status: 'invalid',
      reason: 'migration-failed',
    });
  });

  it('refuses 17 entries and an invalid type id', () => {
    const base = { view: 'agenda', agendaDays: 14 };
    const types = Array.from({ length: 17 }, (_, i) => `source-${String.fromCharCode(97 + i)}`);
    expect(
      v.safeParse(calendarConfigSchema, { ...base, hiddenSources: types.slice(0, 16) }).success,
    ).toBe(true);
    expect(v.safeParse(calendarConfigSchema, { ...base, hiddenSources: types }).success).toBe(
      false,
    );
    expect(v.safeParse(calendarConfigSchema, { ...base, hiddenSources: ['Habits!'] }).success).toBe(
      false,
    );
  });

  it('has valid defaults with nothing hidden', () => {
    expect(calendarDefaults().hiddenSources).toEqual([]);
    expect(v.safeParse(calendarConfigSchema, calendarDefaults()).success).toBe(true);
  });
});
