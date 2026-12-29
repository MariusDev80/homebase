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

describe('HIDDEN_CHARS parity with Rust has_hidden_char', () => {
  const refused = [
    ...[0x0000, 0x0009, 0x000a, 0x001f, 0x007f, 0x0085, 0x009f],
    ...[0x061c, 0x180e, 0x2028, 0x2029, 0xfeff],
    ...[0x200b, 0x200c, 0x200d, 0x200e, 0x200f],
    ...[0x202a, 0x202b, 0x202c, 0x202d, 0x202e],
    ...[0x2060, 0x2061, 0x2062, 0x2063, 0x2064],
    ...[0x2066, 0x2067, 0x2068, 0x2069],
  ];

  it.each(refused)('refuses U+%i', (code) => {
    expect(HIDDEN_CHARS.test(`a${String.fromCodePoint(code)}b`)).toBe(true);
  });

  it('refuses nothing else around the ranges (U+2065 is the boundary)', () => {
    for (const code of [0x2065, 0x206a, 0x200a, 0x202f, 0x00a0, 0x2010, 0x2070]) {
      expect(HIDDEN_CHARS.test(`a${String.fromCodePoint(code)}b`), `U+${code.toString(16)}`).toBe(
        false,
      );
    }
  });
});
