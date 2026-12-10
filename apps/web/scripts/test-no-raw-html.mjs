// Runs the raw HTML guard on its fixtures: "ok" must pass, "ko" must fail with exactly the expected lines
// (one entry per way round the guard: casing, comments, strings, other sinks, .mjs files).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const checker = path.join(dir, 'check-no-raw-html.mjs');
const run = (name) =>
  spawnSync(process.execPath, [checker, path.join(dir, 'fixtures', 'raw-html', name)], {
    encoding: 'utf8',
  });

const EXPECTED = [
  'widgets/attr-comment.component.html:2',
  'widgets/casing.component.html:1',
  'widgets/html-comment.component.html:3',
  'widgets/inline.component.ts:2',
  'widgets/legacy.mjs:1',
  'widgets/others.ts:1',
  'widgets/others.ts:2',
  'widgets/others.ts:3',
  'widgets/others.ts:4',
  'widgets/others.ts:5',
  'widgets/others.ts:6',
  'widgets/others.ts:7',
  'widgets/others.ts:9',
  'widgets/others.ts:11',
  'widgets/others.ts:12',
  'widgets/srcdoc.component.html:1',
  'widgets/string-comment.ts:3',
  'widgets/string-comment.ts:6',
];

const failures = [];
const ok = run('ok');
if (ok.status !== 0) failures.push(`ok fixture: expected exit 0, got ${ok.status}\n${ok.stderr}`);

const ko = run('ko');
if (ko.status !== 1) failures.push(`ko fixture: expected exit 1, got ${ko.status}`);
const found = ko.stderr
  .split('\n')
  .map((line) => /^(.+:\d+): forbidden /.exec(line)?.[1])
  .filter((where) => where !== undefined);
if (JSON.stringify(found) !== JSON.stringify(EXPECTED)) {
  failures.push(`ko fixture: expected\n${EXPECTED.join('\n')}\ngot\n${found.join('\n')}`);
}

if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('Raw HTML guard fixtures OK.');
