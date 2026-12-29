import { DataError } from '../../data';
import type { Goal } from '../../data';
import { dueShortcut, formToInput, goalToForm, newGoalForm, problemOf } from './goal-form';
import type { GoalFormState } from './goal-form';

const GOAL: Goal = {
  id: '00000000-0000-4000-8000-000000000001',
  title: 'Level 30',
  tag: 'SkyBlock',
  unit: 'levels',
  currentValue: 23,
  targetValue: 30,
  dueOn: '2027-01-15',
  completedAt: null,
  archivedAt: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

function state(change: Partial<GoalFormState> = {}): GoalFormState {
  return { ...newGoalForm(null), title: 'Goal', target: '10', ...change };
}

function errorsOf(change: Partial<GoalFormState>, others: string[] = []) {
  const result = formToInput(state(change), others);
  if (!('errors' in result)) throw new Error('expected errors');
  return result.errors;
}

describe('goal form', () => {
  it('starts empty, with the tag of the filter', () => {
    expect(newGoalForm('SkyBlock')).toEqual({
      title: '',
      tag: 'SkyBlock',
      unit: '',
      current: '0',
      target: '',
      dueOn: '',
    });
    expect(newGoalForm(null).tag).toBe('');
  });

  it('round-trips a goal through the form', () => {
    const result = formToInput(goalToForm(GOAL), []);
    expect(result).toEqual({
      input: {
        title: 'Level 30',
        tag: 'SkyBlock',
        unit: 'levels',
        currentValue: 23,
        targetValue: 30,
        dueOn: '2027-01-15',
      },
    });
  });

  it('round-trips a goal without tag, unit and due date', () => {
    const goal = { ...GOAL, tag: null, unit: null, dueOn: null };
    const form = goalToForm(goal);
    expect(form.tag).toBe('');
    expect(formToInput(form, [])).toEqual({
      input: {
        title: 'Level 30',
        tag: null,
        unit: null,
        currentValue: 23,
        targetValue: 30,
        dueOn: null,
      },
    });
  });

  it('trims texts, reads grouped numbers', () => {
    const result = formToInput(
      state({ title: '  Coins  ', current: '1 000', target: '1\u202F000\u202F000' }),
      [],
    );
    expect(result).toEqual({
      input: {
        title: 'Coins',
        tag: null,
        unit: null,
        currentValue: 1000,
        targetValue: 1_000_000,
        dueOn: null,
      },
    });
  });

  describe('errors', () => {
    it('title: required, tooLong, invalidChar', () => {
      expect(errorsOf({ title: '   ' }).title).toBe('widgets.goals.errors.title.required');
      expect(errorsOf({ title: 'a'.repeat(201) }).title).toBe('widgets.goals.errors.title.tooLong');
      expect(errorsOf({ title: 'a\u202Eb' }).title).toBe('widgets.goals.errors.title.invalidChar');
      expect(errorsOf({ title: 'a\nb' }).title).toBe('widgets.goals.errors.title.invalidChar');
      expect(formToInput(state({ title: '\u{1F600}'.repeat(200) }), [])).toHaveProperty('input');
    });

    it.each(['\u2028', '\u2029', '\u2060', '\u061C', '\u180E'])(
      'refuses U+%s (Rust has_hidden_char) in title, tag and unit',
      (c) => {
        expect(errorsOf({ title: `a${c}b` }).title).toBe('widgets.goals.errors.title.invalidChar');
        expect(errorsOf({ tag: `a${c}b` }).tag).toBe('widgets.goals.errors.tag.invalidChar');
        expect(errorsOf({ unit: `a${c}b` }).unit).toBe('widgets.goals.errors.unit.invalidChar');
      },
    );

    it('tag and unit: tooLong, invalidChar; empty is null', () => {
      expect(errorsOf({ tag: 'a'.repeat(33) }).tag).toBe('widgets.goals.errors.tag.tooLong');
      expect(errorsOf({ tag: 'a\u200Bb' }).tag).toBe('widgets.goals.errors.tag.invalidChar');
      expect(errorsOf({ unit: 'a'.repeat(25) }).unit).toBe('widgets.goals.errors.unit.tooLong');
      expect(errorsOf({ unit: 'a\u2066b' }).unit).toBe('widgets.goals.errors.unit.invalidChar');
      const result = formToInput(state({ tag: '  ', unit: '' }), []);
      expect(result).toHaveProperty('input.tag', null);
      expect(result).toHaveProperty('input.unit', null);
    });

    it('values: notANumber, tooLarge, tooSmall', () => {
      expect(errorsOf({ current: '' }).current).toBe('widgets.goals.errors.current.notANumber');
      expect(errorsOf({ current: '1,5' }).current).toBe('widgets.goals.errors.current.notANumber');
      expect(errorsOf({ current: '1000000000001' }).current).toBe(
        'widgets.goals.errors.current.tooLarge',
      );
      expect(errorsOf({ target: 'abc' }).target).toBe('widgets.goals.errors.target.notANumber');
      expect(errorsOf({ target: '99999999999999999999' }).target).toBe(
        'widgets.goals.errors.target.tooLarge',
      );
      expect(errorsOf({ target: '0' }).target).toBe('widgets.goals.errors.target.tooSmall');
      expect(errorsOf({ target: '000' }).target).toBe('widgets.goals.errors.target.tooSmall');
      expect(formToInput(state({ target: '1000000000000' }), [])).toHaveProperty('input');
    });

    it('due date: invalid', () => {
      for (const dueOn of ['2026-02-30', 'tomorrow', '1899-12-31', '2200-01-01']) {
        expect(errorsOf({ dueOn }).dueOn).toBe('widgets.goals.errors.dueOn.invalid');
      }
      expect(formToInput(state({ dueOn: '2199-12-31' }), [])).toHaveProperty('input');
      expect(formToInput(state({ dueOn: '1900-01-01' }), [])).toHaveProperty('input');
    });

    it('reports every field at once', () => {
      const errors = errorsOf({ title: '', current: 'x', target: '0', dueOn: 'x' });
      expect(Object.keys(errors).sort()).toEqual(['current', 'dueOn', 'target', 'title']);
    });
  });

  describe('tag spelling (GL9, GL9b)', () => {
    it('takes the spelling of an equal tag of another goal', () => {
      const result = formToInput(state({ tag: 'skyblock' }), ['SkyBlock']);
      expect(result).toHaveProperty('input.tag', 'SkyBlock');
    });

    it('keeps the typed spelling when no other goal carries the tag', () => {
      // The edited goal is excluded from `others`: its own "Skyblock" can be corrected.
      const result = formToInput(state({ tag: 'SkyBlock' }), []);
      expect(result).toHaveProperty('input.tag', 'SkyBlock');
    });
  });

  describe('dueShortcut', () => {
    it('adds a week, a month, three months', () => {
      expect(dueShortcut('2026-12-29', 'week')).toBe('2027-01-05');
      expect(dueShortcut('2027-01-31', 'month')).toBe('2027-02-28');
      expect(dueShortcut('2028-01-31', 'month')).toBe('2028-02-29');
      expect(dueShortcut('2026-11-30', 'quarter')).toBe('2027-02-28');
    });
  });

  describe('problemOf', () => {
    const invalid = (field: string) =>
      new DataError('invalid_input', 'x', { cause: { kind: 'invalid_input', field } });

    it('maps the Rust field to the form field', () => {
      expect(problemOf(invalid('currentValue'))).toEqual({
        field: 'current',
        key: 'widgets.goals.errors.current.invalid',
      });
      expect(problemOf(invalid('dueOn')).field).toBe('dueOn');
      expect(problemOf(invalid('title')).field).toBe('title');
    });

    it('words unavailable by the runtime', () => {
      vi.stubGlobal('__TAURI_INTERNALS__', {});
      try {
        expect(problemOf(new DataError('unavailable', 'x')).key).toBe('common.unavailable');
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('keeps other failures on the form', () => {
      expect(problemOf(invalid('delta'))).toEqual({
        field: 'form',
        key: 'widgets.goals.errors.invalid',
      });
      expect(problemOf(new DataError('forbidden', 'x')).key).toBe('widgets.goals.limit');
      expect(problemOf(new DataError('unavailable', 'x')).key).toBe('common.desktopOnly');
      expect(problemOf(new DataError('not_found', 'x')).key).toBe('widgets.goals.errors.notFound');
      expect(problemOf(new Error('boom')).key).toBe('widgets.goals.errors.unknown');
    });
  });
});
