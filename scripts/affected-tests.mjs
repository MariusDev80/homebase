// Finds the tests affected by the changed files, and runs them with --run.
//
//   node scripts/affected-tests.mjs                 uncommitted changes, prints the plan only
//   node scripts/affected-tests.mjs --run           same, then runs the targeted tests
//   node scripts/affected-tests.mjs --since <ref>   adds the commits made since <ref>
//   node scripts/affected-tests.mjs <file>...       these files only
//
// When in doubt it selects more tests, never fewer: an unknown file, a configuration file, a
// dependency or a migration asks for the full suite. A change in core/ or data/ follows the
// imports like any other. The full suite belongs to the main session
// (CLAUDE.md, "Tests"), so --run then stops with exit code 2 unless --full is given.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = 'apps/web/';
const SRC = 'apps/web/src/';
const DATA = 'apps/web/src/app/data/';
const TAURI = 'apps/desktop/src-tauri/';
const RUST = 'apps/desktop/src-tauri/src/';

/** Read by no test: documentation, agent instructions, GitHub workflows. */
const NO_TEST = /^(docs\/|\.claude\/|\.github\/|[^/]+\.md$)/;

const isSpec = (file) => file.endsWith('.spec.ts');
const dirOf = (file) => file.slice(0, file.lastIndexOf('/') + 1);

/** Every file reachable from `start` through the map `next` (start included). */
function closure(start, next) {
  const seen = new Set(start);
  const queue = [...start];
  while (queue.length > 0) {
    for (const file of next.get(queue.pop()) ?? []) {
      if (!seen.has(file)) {
        seen.add(file);
        queue.push(file);
      }
    }
  }
  return seen;
}

/**
 * Reverse dependencies of the front files. Any quoted relative path counts (import, import(),
 * templateUrl, vi.mock, new URL, @import), even in a comment: a false link only adds tests.
 * `known` holds the deleted files too, so that what still points to them is found.
 */
function frontDependents(files, known) {
  const dependents = new Map();
  const add = (target, file) => {
    if (!dependents.has(target)) dependents.set(target, new Set());
    dependents.get(target).add(file);
  };
  for (const [file, text] of files) {
    if (!file.startsWith(SRC)) continue;
    const readsFiles = /\breaddirSync\b/.test(text);
    for (const [, specifier] of text.matchAll(/['"`](\.{1,2}(?:\/[^'"`\s]*)?)['"`]/g)) {
      const target = path.posix.join(dirOf(file), specifier);
      const base = target.replace(/\/$/, '');
      for (const candidate of [base, `${base}.ts`, `${base}/index.ts`]) {
        if (known.has(candidate)) add(candidate, file);
      }
      // A spec that lists a folder depends on everything inside it.
      if (readsFiles) {
        for (const other of known) if (other.startsWith(`${base}/`)) add(other, file);
      }
    }
  }
  return dependents;
}

const rustModule = (file) => file.slice(RUST.length).split('/')[0].replace(/\.rs$/, '');

/** Top-level Rust modules whose tests depend on the changed ones. */
function affectedRustModules(changed, files) {
  const sources = [...files].filter(([file]) => file.startsWith(RUST) && file.endsWith('.rs'));
  const modules = new Set([...sources.map(([file]) => file), ...changed].map(rustModule));
  // lib.rs has no module name: its users call its items directly (crate::show_main_window).
  const root = files.get(`${RUST}lib.rs`) ?? '';
  const items = [...root.matchAll(/^pub\S* (?:fn|const|static|struct|enum|type) (\w+)/gm)];
  const names = (module) =>
    module === 'lib' ? ['lib', ...items.map(([, name]) => name)].join('|') : module;
  const production = new Map();
  const testOnly = new Map();
  for (const [file, text] of sources) {
    const from = rustModule(file);
    // A test file is used by other test files only (backup::test_support), not by production code.
    const edges = /(^|[/_])tests?([/_.]|$)/.test(file.slice(RUST.length)) ? testOnly : production;
    for (const to of modules) {
      if (to === from) continue;
      if (!new RegExp(`\\b(?:crate|super)::(?:\\{[^;]*?)?\\b(?:${names(to)})\\b`).test(text))
        continue;
      if (!edges.has(to)) edges.set(to, new Set());
      edges.get(to).add(from);
    }
  }
  return closure([...closure(changed.map(rustModule), production)], testOnly);
}

/**
 * Pure part, tested by affected-tests.test.mjs.
 * @param changed repository paths with forward slashes, deleted files included
 * @param files Map of path to text: the sources of apps/web/src and src-tauri/src
 */
export function planTests(changed, files) {
  const plan = {
    web: { full: [], specs: [], dataSpecs: [], dataTypes: false, checks: false },
    rust: { full: [], filters: [] },
    scripts: false,
  };
  const front = [];
  const rust = [];

  for (const file of changed) {
    if (NO_TEST.test(file)) continue;
    if (file.startsWith('scripts/')) {
      plan.scripts = true;
    } else if (file.startsWith(`${TAURI}migrations/`)) {
      plan.web.full.push(file);
      plan.rust.full.push(file);
    } else if (file.startsWith(RUST)) {
      rust.push(file);
    } else if (file.startsWith(TAURI)) {
      plan.rust.full.push(file);
    } else if (file.startsWith(SRC)) {
      if (file === `${SRC}test-setup.ts`) plan.web.full.push(file);
      else front.push(file);
    } else if (file.startsWith(`${WEB}scripts/`)) {
      plan.web.checks = true;
    } else if (file.startsWith(WEB) && file !== `${WEB}package.json`) {
      plan.web.full.push(file);
    } else {
      // Root configuration, dependencies, or a place this script does not know.
      plan.web.full.push(file);
      plan.rust.full.push(file);
    }
  }

  if (front.length > 0) {
    plan.web.checks = true;
    const known = new Set([...files.keys(), ...front].filter((file) => file.startsWith(SRC)));
    const specs = [...files.keys()].filter((file) => file.startsWith(SRC) && isSpec(file));
    const dependents = frontDependents(files, known);
    const selected = new Set();
    for (const file of front) {
      for (const reached of closure([file], dependents)) {
        if (isSpec(reached) && files.has(reached)) selected.add(reached);
      }
      // The specs of the same folder too: covers what no import shows. Without any, every spec
      // below the nearest folder that holds some.
      let dir = dirOf(file);
      let neighbours = specs.filter((spec) => dirOf(spec) === dir);
      while (neighbours.length === 0 && dir.startsWith(SRC)) {
        neighbours = specs.filter((spec) => spec.startsWith(dir));
        dir = dirOf(dir.slice(0, -1));
      }
      for (const spec of neighbours) selected.add(spec);
    }
    const sorted = [...selected].sort();
    plan.web.specs = sorted.filter((file) => !file.startsWith(DATA));
    plan.web.dataSpecs = sorted.filter((file) => file.startsWith(DATA));
    plan.web.dataTypes = front.some((file) => file.startsWith(DATA));

    // Rust tests read a few front files (fr.json, time vectors).
    for (const file of front) {
      const reference = file.slice('apps/'.length);
      for (const [source, text] of files) {
        if (source.startsWith(RUST) && text.includes(reference)) rust.push(source);
      }
    }
  }

  if (rust.length > 0) {
    // These two scan the whole Rust source tree, so any change can break them.
    const rootTests = [...(files.get(`${RUST}lib.rs`) ?? '').matchAll(/#\[test\]\s+fn (\w+)/g)];
    plan.rust.filters = [
      ...new Set([...affectedRustModules(rust, files), 'capability_tests']),
    ].sort();
    plan.rust.filters = plan.rust.filters.map((module) => `${module}::`);
    plan.rust.filters.push(...rootTests.map(([, name]) => `tests::${name}`));
  }
  return plan;
}

/** The commands of a plan: label, working directory, program, arguments. */
export function planCommands(plan, totalSpecs = Infinity) {
  const commands = [];
  const node = (cwd, label, ...args) => commands.push({ cwd, label, program: 'node', args });
  const npm = (label, ...args) => commands.push({ cwd: '.', label, program: 'npm', args });
  const { web, rust } = plan;
  if (plan.scripts) node('.', 'repository scripts', '--test', 'scripts/affected-tests.test.mjs');
  if (web.full.length > 0) {
    npm('front, full suite', 'run', 'test');
  } else {
    if (web.specs.length > 0) {
      const all = web.specs.length >= totalSpecs;
      const include = all ? [] : web.specs.map((spec) => `--include=${spec.slice(WEB.length)}`);
      const ng = '../../node_modules/@angular/cli/bin/ng.js';
      node(
        'apps/web',
        `Angular, ${web.specs.length} file(s)`,
        ng,
        'test',
        '--no-watch',
        ...include,
      );
    }
    if (web.dataTypes) {
      const tsc = '../../node_modules/typescript/bin/tsc';
      node('apps/web', 'data layer types', tsc, '-p', 'tsconfig.data-test.json', '--noEmit');
    }
    if (web.dataSpecs.length > 0) {
      const specs = web.dataSpecs.map((spec) => spec.slice(WEB.length));
      const vitest = '../../node_modules/vitest/vitest.mjs';
      const config = ['run', '--config', 'vitest.data.config.ts'];
      node('apps/web', `data layer, ${specs.length} file(s)`, vitest, ...config, ...specs);
    }
    if (web.checks) {
      npm('boundary checks', 'run', 'test:boundaries', '--workspace=web');
      npm('design checks', 'run', 'test:design', '--workspace=web');
    }
  }
  const cargo = ['test', '--manifest-path', `${TAURI}Cargo.toml`];
  if (rust.full.length > 0) {
    commands.push({ cwd: '.', label: 'Rust, full suite', program: 'cargo', args: cargo });
  } else if (rust.filters.length > 0) {
    const args = [...cargo, '--', ...rust.filters];
    commands.push({ cwd: '.', label: 'Rust, by module', program: 'cargo', args });
  }
  return commands;
}

function readSources(root) {
  const files = new Map();
  for (const dir of [SRC, RUST]) {
    const entries = readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const full = path.join(entry.parentPath, entry.name);
      const text = /\.(ts|css|html|json|rs)$/.test(entry.name) ? readFileSync(full, 'utf8') : '';
      files.set(path.relative(root, full).split(path.sep).join('/'), text);
    }
  }
  return files;
}

function changedFiles(root, since) {
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
  const base = since ? git('merge-base', '--end-of-options', since, 'HEAD').trim() : 'HEAD';
  // --no-renames: a moved file counts as one deletion and one addition.
  const tracked = git('diff', '--name-only', '--no-renames', '-z', base);
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z');
  return [...new Set(`${tracked}${untracked}`.split('\0').filter(Boolean))].sort();
}

function parseArguments(args) {
  const options = { run: false, full: false, since: undefined, paths: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--run') options.run = true;
    else if (args[i] === '--full') options.full = true;
    else if (args[i] === '--since' && args[i + 1]) options.since = args[++i];
    else if (args[i].startsWith('-')) throw new Error(`Unknown or incomplete option: ${args[i]}`);
    else options.paths.push(args[i]);
  }
  if (options.since && options.paths.length > 0) throw new Error('Use --since or files, not both.');
  return options;
}

function runCommand(root, { cwd, program, args }) {
  // npm is a .cmd file on Windows and needs a shell; its arguments are constants of this script.
  const shell = program === 'npm' && process.platform === 'win32';
  const options = { cwd: path.join(root, cwd), stdio: 'inherit' };
  const result = shell
    ? spawnSync([program, ...args].join(' '), { ...options, shell: true })
    : spawnSync(program === 'node' ? process.execPath : program, args, options);
  if (result.error) console.error(result.error.message);
  return result.status === 0;
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  // Vitest does not find its runner from a lowercase drive letter.
  const root = path
    .resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
    .replace(/^[a-z]:/, (drive) => drive.toUpperCase());
  const changed =
    options.paths.length > 0
      ? options.paths.map((file) => {
          const relative = path.relative(root.toLowerCase(), path.resolve(file).toLowerCase());
          if (relative.startsWith('..') || path.isAbsolute(relative)) {
            throw new Error(`Outside the repository: ${file}`);
          }
          return path
            .resolve(file)
            .slice(root.length + 1)
            .split(path.sep)
            .join('/');
        })
      : changedFiles(root, options.since);
  if (changed.length === 0) {
    throw new Error('No changed file. For commits already made, use --since <ref>.');
  }

  const files = readSources(root);
  const total = [...files.keys()].filter((f) => isSpec(f) && !f.startsWith(DATA)).length;
  const plan = planTests(changed, files);
  const commands = planCommands(plan, total);
  const full = [...new Set([...plan.web.full, ...plan.rust.full])];

  console.log(`${changed.length} changed file(s)`);
  if (commands.length === 0) console.log('No test needed (documentation only): check the format.');
  for (const { cwd, label, program, args } of commands) {
    const line = [program, ...args].join(' ');
    console.log(
      `\n[${label}] in ${cwd}\n  ${line.length > 600 ? `${line.slice(0, 600)}...` : line}`,
    );
  }
  if (plan.web.specs.length > 0 && plan.web.full.length === 0) {
    console.log(`\nAngular: ${plan.web.specs.length} of ${total} spec files.`);
  }
  if (full.length > 0) {
    console.log(`\nFull suite required by:\n  ${full.join('\n  ')}`);
  }
  if (!options.run) return 0;
  if (full.length > 0 && !options.full) {
    console.error('\nNothing was run: the full suite belongs to the main session (--run --full).');
    return 2;
  }

  const failed = commands.filter((command) => {
    console.log(`\n=== ${command.label}`);
    return !runCommand(root, command);
  });
  if (failed.length > 0) {
    console.error(`\nFailed: ${failed.map(({ label }) => label).join('; ')}`);
    return 1;
  }
  return 0;
}

const entry = process.argv[1];
if (
  entry &&
  existsSync(entry) &&
  realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
