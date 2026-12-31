import { escapeMarkdownText } from './escape-markdown';

describe('escapeMarkdownText (CA-R4-2)', () => {
  it.each(['\\', '`', '*', '_', '[', ']', '<', '>', '~', '&', '!'])('escapes %s', (char) => {
    expect(escapeMarkdownText(`a${char}b${char}`)).toBe(`a\\${char}b\\${char}`);
  });

  it('replaces every kind of line break by one space', () => {
    expect(escapeMarkdownText('a\nb\r\nc\rd')).toBe('a b c d');
  });

  it('leaves the other characters alone', () => {
    const text = 'Été (1) - 50 % #tag "x" . + = | { }';
    expect(escapeMarkdownText(text)).toBe(text);
  });
});
