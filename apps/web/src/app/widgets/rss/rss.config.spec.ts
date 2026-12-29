import * as v from 'valibot';
import { rssConfigSchema, rssDefaults } from './rss.config';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('rssConfigSchema', () => {
  it('accepts the defaults', () => {
    expect(rssDefaults()).toEqual({ targetIds: [] });
    expect(v.safeParse(rssConfigSchema, rssDefaults()).success).toBe(true);
  });

  it('accepts 10 ids and refuses 11', () => {
    const ids = (count: number) => Array.from({ length: count }, (_, i) => id(i));
    expect(v.safeParse(rssConfigSchema, { targetIds: ids(10) }).success).toBe(true);
    expect(v.safeParse(rssConfigSchema, { targetIds: ids(11) }).success).toBe(false);
  });

  it('de-duplicates ids, the first one winning, instead of refusing the config', () => {
    const result = v.safeParse(rssConfigSchema, { targetIds: [id(1), id(2), id(1)] });
    expect(result.success).toBe(true);
    expect(result.output).toEqual({ targetIds: [id(1), id(2)] });
  });

  it('counts the limit after de-duplication', () => {
    const ids = Array.from({ length: 10 }, (_, i) => id(i));
    expect(v.safeParse(rssConfigSchema, { targetIds: [...ids, ...ids] }).success).toBe(true);
    expect(v.safeParse(rssConfigSchema, { targetIds: [...ids, id(10)] }).success).toBe(false);
  });

  it.each([
    ['35 characters', id(1).slice(1)],
    ['uppercase', id(1).replace('a', 'A').replace('4', 'A')],
    ['net-1', 'net-1'],
  ])('refuses an id of the wrong shape (%s)', (_label, bad) => {
    expect(v.safeParse(rssConfigSchema, { targetIds: [bad] }).success).toBe(false);
  });

  it('removes an unknown key', () => {
    const result = v.safeParse(rssConfigSchema, { targetIds: [id(1)], extra: 1 });
    expect(result.success).toBe(true);
    expect(result.output).toEqual({ targetIds: [id(1)] });
  });

  it('refuses a missing targetIds', () => {
    expect(v.safeParse(rssConfigSchema, {}).success).toBe(false);
  });
});
