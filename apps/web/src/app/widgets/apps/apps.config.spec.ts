import * as v from 'valibot';
import { appsConfigSchema, appsDefaults } from './apps.config';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `id-${i}`);

describe('appsConfigSchema', () => {
  it('defaults to an empty list that the schema accepts', () => {
    expect(v.parse(appsConfigSchema, appsDefaults())).toEqual({ appIds: [] });
  });

  it('de-duplicates, the first occurrence wins', () => {
    expect(v.parse(appsConfigSchema, { appIds: ['b', 'a', 'b', 'a', 'c'] }).appIds).toEqual([
      'b',
      'a',
      'c',
    ]);
  });

  it('drops unknown keys', () => {
    expect(v.parse(appsConfigSchema, { appIds: ['a'], path: 'C:\\x.exe' })).toEqual({
      appIds: ['a'],
    });
  });

  it('accepts 50 raw ids that collapse to 30 or fewer, refuses 31 distinct and 51 raw', () => {
    expect(v.safeParse(appsConfigSchema, { appIds: ids(30) }).success).toBe(true);
    expect(v.safeParse(appsConfigSchema, { appIds: ids(31) }).success).toBe(false);
    const repeated = Array.from({ length: 50 }, (_, i) => `id-${i % 30}`);
    expect(v.parse(appsConfigSchema, { appIds: repeated }).appIds).toHaveLength(30);
    expect(v.safeParse(appsConfigSchema, { appIds: [...repeated, 'x'] }).success).toBe(false);
  });

  it('refuses empty, too long and non-string ids', () => {
    expect(v.safeParse(appsConfigSchema, { appIds: [''] }).success).toBe(false);
    expect(v.safeParse(appsConfigSchema, { appIds: ['a'.repeat(65)] }).success).toBe(false);
    expect(v.safeParse(appsConfigSchema, { appIds: [1] }).success).toBe(false);
    expect(v.safeParse(appsConfigSchema, {}).success).toBe(false);
  });
});
