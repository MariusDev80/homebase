import { readdirSync, readFileSync } from 'node:fs';

// Spec app-launchers CA-AL-13: the widget reaches Rust only through core/apps (list and launch).
// It must never touch the repository, the add / confirm commands, or any command name.
const FORBIDDEN = [
  'app-launchers.tokens',
  'APP_LAUNCHER_REPOSITORY',
  'reconfirm',
  '.request(',
  'app_launcher_',
];

function sources(): string[] {
  const dir = new URL('../widgets/apps/', import.meta.url);
  return readdirSync(dir)
    .filter((name) => /\.(ts|html)$/.test(name) && !name.endsWith('.spec.ts'))
    .map((name) => readFileSync(new URL(name, dir), 'utf8'));
}

describe('apps widget guard', () => {
  it('reads the production sources of the widget', () => {
    expect(sources().length).toBeGreaterThanOrEqual(6);
  });

  it('contains none of the forbidden tokens', () => {
    const texts = sources();
    for (const token of FORBIDDEN) {
      expect(
        texts.filter((text) => text.includes(token)),
        token,
      ).toEqual([]);
    }
  });

  it('imports the launcher only through core/apps', () => {
    const imports = sources().join('\n');
    expect(imports).not.toMatch(/from '[^']*\/data\/tauri\//);
    expect(imports).not.toMatch(/@tauri-apps\//);
  });
});
