import * as v from 'valibot';
import {
  STATUS_MAX_TARGETS,
  serviceStatusConfigSchema,
  serviceStatusDefaults,
} from './service-status.config';

const parse = (input: unknown) => v.safeParse(serviceStatusConfigSchema, input);
const ids = (n: number) => Array.from({ length: n }, (_, i) => `target-${i}`);

describe('serviceStatusConfigSchema', () => {
  it('defaults to no target', () => {
    expect(serviceStatusDefaults()).toEqual({ targetIds: [] });
    expect(parse(serviceStatusDefaults()).success).toBe(true);
  });

  it('removes duplicates, the first one wins', () => {
    const parsed = parse({ targetIds: ['a', 'b', 'a'] });
    expect(parsed.success && parsed.output.targetIds).toEqual(['a', 'b']);
  });

  it('accepts 20 distinct ids and refuses 21', () => {
    expect(parse({ targetIds: ids(STATUS_MAX_TARGETS) }).success).toBe(true);
    expect(parse({ targetIds: ids(STATUS_MAX_TARGETS + 1) }).success).toBe(false);
  });

  it('refuses 51 raw ids even when they collapse to a few', () => {
    expect(parse({ targetIds: Array.from({ length: 51 }, () => 'a') }).success).toBe(false);
    expect(parse({ targetIds: Array.from({ length: 50 }, () => 'a') }).success).toBe(true);
  });

  it('refuses an empty id and an id of 65 characters', () => {
    expect(parse({ targetIds: [''] }).success).toBe(false);
    expect(parse({ targetIds: ['x'.repeat(65)] }).success).toBe(false);
    expect(parse({ targetIds: ['x'.repeat(64)] }).success).toBe(true);
  });

  it('drops an unknown key', () => {
    const parsed = parse({ targetIds: ['a'], extra: 1 });
    expect(parsed.success && parsed.output).toEqual({ targetIds: ['a'] });
  });

  it('has no key that looks like a secret (ADR-001 section 3.4)', () => {
    const secret = /(secret|token|passw(or)?d|api[-_.]?key|credential)/i;
    expect(Object.keys(serviceStatusConfigSchema.entries).some((k) => secret.test(k))).toBe(false);
  });
});
