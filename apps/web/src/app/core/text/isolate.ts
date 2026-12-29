/**
 * Wraps user text in a first-strong isolate ... pop directional isolate (FSI ... PDI): a bidi
 * override inside the text cannot reorder what surrounds it.
 */
export function isolate(value: string): string {
  return '\u2068' + value + '\u2069';
}
