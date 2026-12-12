// Keeps the initial bundle size within +/- 2 kB of a recorded baseline (apps/web/bundle-baseline.json).
//
// Size rule (matches the "Initial total" raw size printed by `ng build`, kB = 1000 bytes):
//   sum of the file sizes on disk of
//   - the initial JS: <script type="module"> and <link rel="modulepreload"> of index.html, plus their
//     transitive static imports (dynamic imports excluded);
//   - the initial CSS: <link rel="stylesheet"> of index.html.
//   Classic scripts copied from public assets (theme-init.js) are NOT counted: Angular only totals its own outputs.
//
// Usage: node scripts/check-initial-size.mjs [--update] [distDir]
//   --update  rewrites the baseline with the current size (run after a build, when the change is deliberate).
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BuildOutputError, collectInitial } from './initial-graph.mjs';
import { compareSize, kB, parseBaseline } from './initial-size.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const update = args.includes('--update');
const dist = path.resolve(
  args.find((a) => !a.startsWith('--')) ?? path.join(scriptDir, '..', 'dist', 'web', 'browser'),
);
const baselinePath = path.join(scriptDir, '..', 'bundle-baseline.json');

let current;
try {
  const { js, css, assets } = collectInitial(dist);
  const files = [...[...js].filter((f) => !assets.has(f)), ...css];
  current = files.reduce((sum, f) => sum + statSync(path.join(dist, f)).size, 0);
} catch (e) {
  if (!(e instanceof BuildOutputError)) throw e;
  console.error(e.message);
  process.exit(2);
}

if (update) {
  const data = {
    initialBytes: current,
    updatedAt: new Date().toISOString().slice(0, 10),
    note: 'Raw initial total (JS + CSS) as printed by ng build; enforced within +/- 2 kB by scripts/check-initial-size.mjs. Update with: npm run web:bundle-baseline',
  };
  writeFileSync(baselinePath, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`Baseline updated: ${kB(current)} (${current} bytes).`);
  process.exit(0);
}

let baseline;
try {
  baseline = parseBaseline(readFileSync(baselinePath, 'utf8'));
} catch (e) {
  console.error(`${baselinePath}: ${e.message}`);
  process.exit(2);
}
const result = compareSize(current, baseline);
(result.ok ? console.log : console.error)(result.message);
process.exit(result.ok ? 0 : 1);
