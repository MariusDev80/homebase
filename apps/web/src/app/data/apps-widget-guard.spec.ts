import { readFileSync, readdirSync } from 'node:fs';

// Spec app-launchers CA-AL-13: the widget reaches Rust only through core/apps (list and launch).
// It must never touch the repository, the add / confirm / rename / remove commands, or any command
// name. Plain substrings on purpose: dynamic import() and double quotes are caught too.
const FORBIDDEN = [
  'app-launchers.tokens',
  'APP_LAUNCHER_REPOSITORY',
  'AppLauncherRepository',
  'data/tauri',
  '@tauri-apps/',
  'reconfirm',
  '.request(',
  '.rename(',
  '.remove(',
  '.delete(',
  'app_launcher_',
];

function sources(dir = new URL('../widgets/apps/', import.meta.url)): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return sources(new URL(`${entry.name}/`, dir));
    return /\.(ts|html)$/.test(entry.name) && !entry.name.endsWith('.spec.ts')
      ? [readFileSync(new URL(entry.name, dir), 'utf8')]
      : [];
  });
}

describe('apps widget guard', () => {
  it('reads the production sources of the widget', () => {
    expect(sources().length).toBeGreaterThanOrEqual(6);
  });

  it('contains none of the forbidden substrings', () => {
    const texts = sources();
    for (const token of FORBIDDEN) {
      expect(
        texts.filter((text) => text.includes(token)),
        token,
      ).toEqual([]);
    }
  });
});
