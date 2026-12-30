import { fakeResourceId } from '../../core/testing/fake-resource.repository';
import {
  ARTICLE_TRAIL_MAX,
  popTrail,
  pushTrail,
  readTrail,
  trailOfState,
  trailState,
} from './article-trail';

const ids = (count: number) => Array.from({ length: count }, (_, i) => fakeResourceId(i + 1));

describe('article trail', () => {
  it('reads an array of article ids', () => {
    expect(readTrail(ids(3))).toEqual(ids(3));
    expect(trailOfState({ ...trailState(ids(2)), navigationId: 4 })).toEqual(ids(2));
  });

  it('reads anything else as empty', () => {
    const bad: unknown[] = [
      undefined,
      null,
      'x',
      fakeResourceId(1),
      { length: 1 },
      [1],
      [null],
      ['../settings'],
      [fakeResourceId(1), 'nope'],
      [`${fakeResourceId(1)}/edit`],
    ];
    for (const value of bad) expect(readTrail(value)).toEqual([]);
    for (const state of [undefined, null, 'x', {}, { articleTrail: 'x' }]) {
      expect(trailOfState(state)).toEqual([]);
    }
  });

  it('keeps only the most recent ids', () => {
    const many = ids(ARTICLE_TRAIL_MAX + 5);
    expect(readTrail(many)).toEqual(many.slice(5));
    const pushed = pushTrail(many.slice(0, ARTICLE_TRAIL_MAX), fakeResourceId(99));
    expect(pushed).toHaveLength(ARTICLE_TRAIL_MAX);
    expect(pushed.at(-1)).toBe(fakeResourceId(99));
  });

  it('pops the last id', () => {
    expect(popTrail(ids(2))).toEqual({ last: fakeResourceId(2), rest: ids(1) });
    expect(popTrail([])).toEqual({ last: undefined, rest: [] });
  });
});
