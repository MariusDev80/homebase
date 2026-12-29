import { HIDDEN_CHARS, REMOVED_TEXT_CHARS } from './hidden-chars';

describe('hidden character sets', () => {
  it.each([
    '\u0000',
    '\u007F',
    '\u0085',
    '\u061C',
    '\u180E',
    '\u200B',
    '\u200F',
    '\u2028',
    '\u2029',
    '\u202A',
    '\u202E',
    '\u2060',
    '\u2064',
    '\u2066',
    '\u2069',
    '\uFEFF',
  ])('HIDDEN_CHARS refuses U+%s', (c) => {
    expect(HIDDEN_CHARS.test(`a${c}b`)).toBe(true);
  });

  it.each(['\u00AD', '\u2065', '\u2070', '\u{E0041}'])('HIDDEN_CHARS accepts U+%s', (c) => {
    expect(HIDDEN_CHARS.test(`a${c}b`)).toBe(false);
  });

  it('REMOVED_TEXT_CHARS keeps its wider read-side set', () => {
    for (const c of ['\u2028', '\u061C', '\u00AD', '\u2060', '\u{E0041}', '\u200B'])
      expect(REMOVED_TEXT_CHARS.test(`a${c}b`)).toBe(true);
  });

  it('accepts plain text', () => {
    expect(HIDDEN_CHARS.test('Hello é 世界')).toBe(false);
    expect(REMOVED_TEXT_CHARS.test('Hello é 世界')).toBe(false);
  });
});
