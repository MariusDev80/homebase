// Fails when the initial chunks (index.html scripts + modulepreload + their static imports) contain
// the command names of the lazy content repositories (todo, note, shortcut: data/content.tokens.ts), of the RSS feed API (feed_fetch) and of the app launcher (app_launcher_*) and of the goals (goal_*). Those
// repositories must only be reachable through dynamic imports (lazy widgets / calendar sources).
// It also fails when `plugin:sql` appears in ANY file of the dist: the front has no SQL plugin access.
// Resources page (data/resources.tokens): resource_*, only reachable from its lazy route.
// Usage: node scripts/check-initial-bundle.mjs [distDir]
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BuildOutputError, collectInitial } from './initial-graph.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(process.argv[2] ?? path.join(scriptDir, '..', 'dist', 'web', 'browser'));
// Command names owned by the lazy repositories (data/tauri/tauri-{todo,note,shortcut,net-access})
// and by the lazy feed API (core/feeds, used by the RSS widget only: `feed_fetch`).
const FORBIDDEN = [
  'todo_list_items',
  'note_search',
  'shortcut_reorder',
  'net_target_list',
  'feed_fetch',
  'app_launcher_launch',
  'app_launcher_list',
  'app_launcher_request',
  'app_launcher_reconfirm',
  'app_launcher_rename',
  'app_launcher_delete',
  'goal_list',
  'goal_create',
  'goal_update',
  'goal_add_progress',
  'goal_set_archived',
  'goal_delete',
  'resource_link_set',
  'resource_category_list',
  'resource_article_list',
  'resource_search_page',
  'resource_image_add',
  // MiniSearch (resources search), loaded by import() from core/search and by the Resources route.
  'MiniSearch: document does not have ID field',
  // marked and DOMPurify, only used by the lazy Resources route.
  'markedjs/marked',
  'uponSanitizeElement',
];
// Must appear in no .js file of the dist at all (no relevance guard: absence is the goal).
const FORBIDDEN_EVERYWHERE = ['plugin:sql'];

let initial;
try {
  initial = collectInitial(dist).js;
} catch (e) {
  if (!(e instanceof BuildOutputError)) throw e;
  console.error(e.message);
  process.exit(2);
}

// Relevance: each forbidden pattern must exist somewhere in the dist (lazy chunks), else the guard
// would pass vacuously after a SQL rewrite or a rename.
function listJs(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listJs(full));
    else if (entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}
const allText = listJs(dist).map((f) => readFileSync(f, 'utf8'));
const stale = FORBIDDEN.filter((needle) => !allText.some((t) => t.includes(needle)));
if (stale.length > 0) {
  console.error(
    `Obsolete pattern(s), found nowhere in the dist (update FORBIDDEN): ${stale.join(', ')}`,
  );
  process.exit(2);
}

const everywhere = FORBIDDEN_EVERYWHERE.flatMap((needle) =>
  listJs(dist).flatMap((f) =>
    readFileSync(f, 'utf8').includes(needle) ? [`${path.relative(dist, f)}: ${needle}`] : [],
  ),
);
if (everywhere.length > 0) {
  console.error('Forbidden pattern(s) found in the dist (the front has no SQL plugin access):');
  for (const line of everywhere) console.error(`  ${line}`);
  process.exit(1);
}

const found = [];
for (const name of initial) {
  const text = readFileSync(path.join(dist, name), 'utf8');
  for (const needle of FORBIDDEN) if (text.includes(needle)) found.push(`${name}: ${needle}`);
}
if (found.length > 0) {
  console.error('Content repository commands found in the initial bundle (must stay lazy):');
  for (const line of found) console.error(`  ${line}`);
  process.exit(1);
}
console.log(
  `OK: no content repository command in ${initial.size} initial chunk(s), no plugin:sql anywhere in the dist.`,
);
