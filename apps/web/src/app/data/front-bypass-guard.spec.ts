import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Spec app-launchers CA-AL-14: an icon built from Rust bytes is bound to an <img src> and never
// trusted by bypassing Angular's sanitizer. No bypassSecurityTrust* call anywhere in the sources.
const BYPASS = /bypassSecurityTrust/;

function sourceFiles(dir: URL): URL[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const child = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir);
    if (entry.isDirectory()) return sourceFiles(child);
    return entry.name.endsWith('.ts') || entry.name.endsWith('.html') ? [child] : [];
  });
}

describe('front bypassSecurityTrust guard', () => {
  it('finds no bypassSecurityTrust under apps/web/src (specs excepted)', () => {
    const files = sourceFiles(new URL('../../', import.meta.url));
    expect(files.length).toBeGreaterThan(50);
    const offenders = files.flatMap((file) => {
      const path = fileURLToPath(file).split('\\').join('/');
      if (path.endsWith('.spec.ts')) return [];
      return BYPASS.test(readFileSync(file, 'utf8')) ? [path] : [];
    });
    expect(offenders).toEqual([]);
  });

  it('the pattern catches the sanitizer bypasses', () => {
    for (const sample of [
      'sanitizer.bypassSecurityTrustUrl(x)',
      'this.s.bypassSecurityTrustResourceUrl(y)',
      'bypassSecurityTrustHtml',
    ]) {
      expect(BYPASS.test(sample), sample).toBe(true);
    }
    expect(BYPASS.test('const trusted = true')).toBe(false);
  });
});
