import { isolate } from './isolate';

describe('isolate', () => {
  it('wraps the text in FSI and PDI', () => {
    expect(isolate('abc')).toBe('\u2068abc\u2069');
    expect(isolate('')).toBe('\u2068\u2069');
  });
});
