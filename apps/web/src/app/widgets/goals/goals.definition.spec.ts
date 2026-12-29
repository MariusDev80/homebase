import * as v from 'valibot';
import { goalsConfigSchema } from './goals.config';
import { goalsWidget } from './goals.definition';

describe('goalsWidget', () => {
  it('declares the contract of the spec (6.1)', () => {
    expect(goalsWidget.type).toBe('goals');
    expect(goalsWidget.icon).toBe('pi pi-bullseye');
    expect(goalsWidget.size).toEqual({
      min: { w: 3, h: 2 },
      default: { w: 4, h: 4 },
      max: { w: 8, h: 8 },
    });
    expect(goalsWidget.permissions).toEqual([]);
    expect(goalsWidget.config.version).toBe(1);
    expect(goalsWidget.maxInstances).toBeUndefined();
    expect(goalsWidget.removeConfirmKey).toBeUndefined();
  });

  it('has defaults that validate', () => {
    const defaults = goalsWidget.config.defaults();
    expect(defaults).toEqual({ tag: null, showCompleted: true, sort: 'due' });
    expect(v.safeParse(goalsConfigSchema, defaults).success).toBe(true);
  });

  it('loads its component lazily', async () => {
    const component = await goalsWidget.loadComponent();
    expect(component.name).toMatch(/GoalsComponent$/);
  });

  it('exposes its calendar source through a dynamic import', async () => {
    const source = await goalsWidget.loadCalendarSource?.();
    expect(source?.name).toMatch(/GoalsCalendarSource$/);
  });
});
