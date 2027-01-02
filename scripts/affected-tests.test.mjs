// Tests of the selection made by affected-tests.mjs, on a small made-up source tree.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planCommands, planTests } from './affected-tests.mjs';

const APP = 'apps/web/src/app/';
const RUST = 'apps/desktop/src-tauri/src/';
const files = new Map([
  ['apps/web/src/styles.css', `@import './app/core/theme/tokens.css';`],
  [`${APP}app.spec.ts`, `import { a } from './core/a';`],
  [`${APP}core/a.ts`, `export * from './b';`],
  [`${APP}core/b.ts`, ''],
  [`${APP}core/fr.json`, '{}'],
  [`${APP}core/index.ts`, `export * from './b';`],
  [`${APP}core/theme/tokens.css`, ''],
  [`${APP}core/theme/theme.spec.ts`, ''],
  [`${APP}widgets/one/one.ts`, `const c = { templateUrl: './one.html' };`],
  [`${APP}widgets/one/one.html`, ''],
  [`${APP}widgets/one/one.spec.ts`, `import { One } from './one';`],
  [`${APP}widgets/one/lazy.spec.ts`, `const m = await import('../../core');`],
  [`${APP}widgets/two/two.spec.ts`, ''],
  [`${APP}widgets/two/deep/alone.ts`, ''],
  [`${APP}data/guard.spec.ts`, `readdirSync(new URL('../', import.meta.url));`],
  [`${APP}data/x.ts`, ''],
  [`${RUST}lib.rs`, `pub(crate) fn show() {}\nmod tests {\n    #[test]\n    fn starts() {}\n}`],
  [`${RUST}db.rs`, ''],
  [`${RUST}net/mod.rs`, ''],
  [`${RUST}feed/mod.rs`, 'use crate::{\n    net::fetch,\n};'],
  [`${RUST}tray.rs`, 'use crate::feed;\nfn open() { crate::show(); }'],
  [`${RUST}weather.rs`, ''],
  [`${RUST}backup/test_support.rs`, 'use crate::db;'],
  [`${RUST}backup/consent_tests.rs`, '"../../web/src/app/core/fr.json"'],
  [`${RUST}schedule/tests/tick_tests.rs`, 'use crate::backup::test_support;'],
]);
const plan = (...changed) => planTests(changed, files);
const specs = (...changed) => plan(...changed).web.specs.map((file) => file.slice(APP.length));

test('a widget file selects its own specs, not those of another widget', () => {
  assert.deepEqual(specs(`${APP}widgets/one/one.ts`), [
    'widgets/one/lazy.spec.ts',
    'widgets/one/one.spec.ts',
  ]);
});

test('imports are followed through barrels, dynamic imports and templates', () => {
  const found = specs(`${APP}core/b.ts`);
  assert.ok(found.includes('app.spec.ts'));
  assert.ok(found.includes('widgets/one/lazy.spec.ts'));
  assert.ok(specs(`${APP}widgets/one/one.html`).includes('widgets/one/one.spec.ts'));
});

test('a deleted file still selects what points to it', () => {
  const without = new Map(files);
  without.delete(`${APP}core/b.ts`);
  const { web } = planTests([`${APP}core/b.ts`], without);
  assert.ok(web.specs.includes(`${APP}app.spec.ts`));
});

test('a file that nothing imports selects the specs of the nearest folder', () => {
  assert.deepEqual(specs(`${APP}widgets/two/deep/alone.ts`), ['widgets/two/two.spec.ts']);
  assert.equal(specs('apps/web/src/styles.css').length, 5);
});

test('a spec that lists a folder is selected by any file inside it', () => {
  assert.deepEqual(plan(`${APP}widgets/one/one.ts`).web.dataSpecs, [`${APP}data/guard.spec.ts`]);
});

test('Rust: dependent modules and source guards are selected, the others are not', () => {
  const { filters, full } = plan(`${RUST}net/mod.rs`).rust;
  assert.deepEqual(full, []);
  assert.deepEqual(filters, ['capability_tests::', 'feed::', 'net::', 'tray::', 'tests::starts']);
});

test('Rust: dependencies are followed through shared test helpers', () => {
  const { filters } = plan(`${RUST}db.rs`).rust;
  assert.ok(filters.includes('backup::'));
  assert.ok(filters.includes('schedule::'));
});

test('Rust: lib.rs selects the modules that use its items', () => {
  const { filters, full } = plan(`${RUST}lib.rs`).rust;
  assert.deepEqual(full, []);
  assert.deepEqual(filters, ['capability_tests::', 'lib::', 'tray::', 'tests::starts']);
});

test('a front file read by a Rust test selects that Rust module', () => {
  assert.ok(plan(`${APP}core/fr.json`).rust.filters.includes('backup::'));
  assert.deepEqual(plan(`${APP}core/b.ts`).rust.filters, []);
});

test('migrations, dependencies, root configuration and unknown files ask for everything', () => {
  for (const file of [
    'apps/desktop/src-tauri/migrations/V99__x.sql',
    'package.json',
    'package-lock.json',
    'apps/web/package.json',
    '.prettierrc',
    'somewhere/new.txt',
  ]) {
    const { web, rust } = plan(file);
    assert.deepEqual([web.full, rust.full], [[file], [file]], file);
  }
});

test('the configuration of one side asks for the full suite of that side', () => {
  assert.equal(plan('apps/web/angular.json').web.full.length, 1);
  assert.equal(plan('apps/desktop/src-tauri/Cargo.toml').rust.full.length, 1);
});

test('documentation alone runs nothing', () => {
  const docs = plan('CLAUDE.md', 'docs/PLAN.md', '.claude/agents/reviewer.md');
  assert.deepEqual(planCommands(docs), []);
});

test('documentation never hides a code change', () => {
  assert.ok(planCommands(plan('docs/PLAN.md', `${RUST}weather.rs`)).length > 0);
});

test('core and data follow the selection, without asking for the full suite', () => {
  const { web, rust } = plan(`${APP}core/b.ts`, `${APP}data/x.ts`, `${RUST}db.rs`);
  assert.deepEqual([web.full, rust.full], [[], []]);
});

test('commands carry the selected specs and modules', () => {
  const commands = planCommands(plan(`${APP}widgets/one/one.ts`, `${RUST}weather.rs`));
  const angular = commands.find(({ label }) => label.startsWith('Angular'));
  assert.ok(angular.args.includes('--include=src/app/widgets/one/one.spec.ts'));
  const cargo = commands.find(({ program }) => program === 'cargo');
  assert.ok(cargo.args.includes('weather::'));
});
