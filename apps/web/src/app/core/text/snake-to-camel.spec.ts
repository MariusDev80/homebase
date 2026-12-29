import { snakeToCamel } from './snake-to-camel';

describe('snakeToCamel', () => {
  it('converts every segment', () => {
    expect(snakeToCamel('upstream_status')).toBe('upstreamStatus');
    expect(snakeToCamel('a_b_c')).toBe('aBC');
    expect(snakeToCamel('busy')).toBe('busy');
  });
});
