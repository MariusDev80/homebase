import { readFileSync } from 'node:fs';

// Spec goals-widget CA-G2-6: the widget definition (initial bundle) imports goals.config.ts, so it
// may import nothing but valibot. Every `from '...'` and every `import(` must name valibot.
const SOURCE = readFileSync(new URL('../widgets/goals/goals.config.ts', import.meta.url), 'utf8');

/** Specifiers of static imports, re-exports and dynamic imports; `null` for an unreadable one. */
function specifiers(text: string): (string | null)[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const found: (string | null)[] = [];
  for (const m of code.matchAll(/\bfrom\s*(['"`])([^'"`]*)\1/g)) found.push(m[2] ?? null);
  for (const m of code.matchAll(/\bimport\s*\(\s*(?:(['"`])([^'"`]*)\1)?/g)) {
    found.push(m[2] ?? null);
  }
  for (const m of code.matchAll(/^\s*import\s*(['"`])([^'"`]*)\1/gm)) found.push(m[2] ?? null);
  return found;
}

describe('goals config import guard', () => {
  it('imports valibot and nothing else', () => {
    const list = specifiers(SOURCE);
    expect(list.length).toBeGreaterThanOrEqual(1);
    expect(list.filter((name) => name !== 'valibot')).toEqual([]);
  });

  it('the detector sees imports, re-exports and dynamic imports', () => {
    expect(specifiers("import * as v from 'valibot';")).toEqual(['valibot']);
    expect(specifiers("export { x } from './other';")).toEqual(['./other']);
    expect(specifiers("export * from '../a'")).toEqual(['../a']);
    expect(specifiers("const m = await import('x');")).toEqual(['x']);
    expect(specifiers('const m = import(name);')).toEqual([null]);
    expect(specifiers("import './side';")).toEqual(['./side']);
  });
});
