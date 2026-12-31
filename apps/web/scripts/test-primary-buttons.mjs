// Green buttons of the cards (spec tint-contrast 6): btn-primary only validates an open form (one per
// form), or acknowledges a ringing timer. Counts it in the templates and sources of the widgets and
// of core, except the shell; only the class is seen, any other green button is left to the review.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');
/** Not cards: the shell with its dialogs, and the style sheets. */
const IGNORED = /^core\/(layout|theme)\//;
/** Files allowed to hold exactly one btn-primary, on the button with this data-testid. Update this
    list when one of them goes away. */
const ALLOWED = new Map([
  ['widgets/reminders/reminder-detail.component.html', 'reminder-save'],
  ['widgets/habits/habit-detail.component.html', 'habit-save'],
  ['widgets/goals/goal-detail.component.html', 'goal-save'],
  ['widgets/rss/rss-panel.component.html', 'rss-filter-save'],
  ['widgets/shortcuts/shortcuts.component.html', 'shortcuts-save'],
  ['widgets/timers/timers.component.html', 'timers-ring-done'], // "Terminé" of a ringing timer
]);

const files = ['widgets', 'core']
  .flatMap((root) =>
    readdirSync(path.join(app, root), { recursive: true }).map(
      (name) => `${root}/${name.replaceAll('\\', '/')}`,
    ),
  )
  .filter((name) => /\.(html|ts)$/.test(name) && !name.endsWith('.spec.ts') && !IGNORED.test(name));

const errors = [];
for (const name of ALLOWED.keys()) {
  if (!files.includes(name)) errors.push(`${name}: file not found, update the list of this script`);
}
for (const name of files) {
  const source = readFileSync(path.join(app, name), 'utf8');
  const count = source.split('btn-primary').length - 1;
  const expected = ALLOWED.has(name) ? 1 : 0;
  if (count !== expected) errors.push(`${name}: ${count} btn-primary, expected ${expected}`);
  else if (expected === 1) {
    // From the opening tag of the button to the next tag.
    const at = source.indexOf('btn-primary');
    const end = source.indexOf('<', at);
    const tag = source.slice(source.lastIndexOf('<', at), end === -1 ? undefined : end);
    if (!tag.includes(`data-testid="${ALLOWED.get(name)}"`)) {
      errors.push(`${name}: btn-primary must be on ${ALLOWED.get(name)}`);
    }
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  console.error(
    'Rule: btn-primary is kept for "Enregistrer" of an open form (one per form) and for "Terminé" ' +
      'of a ringing timer; adding, creating or starting is an ordinary button.',
  );
  process.exit(1);
}
console.log('primary buttons: all checks passed');
