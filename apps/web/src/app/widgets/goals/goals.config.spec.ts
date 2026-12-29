import * as v from 'valibot';
import { goalsConfigSchema, goalsDefaults } from './goals.config';

describe('goalsConfigSchema (CA-G2-6)', () => {
  it('accepts the defaults', () => {
    expect(v.safeParse(goalsConfigSchema, goalsDefaults()).success).toBe(true);
    expect(goalsDefaults()).toEqual({ tag: null, showCompleted: true, sort: 'due' });
  });

  it('bounds the tag to 1 to 32 code points', () => {
    const parse = (tag: string) => v.safeParse(goalsConfigSchema, { ...goalsDefaults(), tag });
    expect(parse('x'.repeat(32)).success).toBe(true);
    expect(parse('\u{1F600}'.repeat(32)).success).toBe(true);
    expect(parse('x'.repeat(33)).success).toBe(false);
    expect(parse('').success).toBe(false);
  });

  it('refuses an unknown sort and strips unknown keys', () => {
    expect(v.safeParse(goalsConfigSchema, { ...goalsDefaults(), sort: 'name' }).success).toBe(
      false,
    );
    const result = v.safeParse(goalsConfigSchema, { ...goalsDefaults(), extra: 1 });
    expect(result.success).toBe(true);
    expect(result.output).toEqual(goalsDefaults());
  });
});
