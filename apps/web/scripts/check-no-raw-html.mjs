// Forbids raw HTML injection in the front (spec http-client section 9.4, CA-OH3-8): `innerHTML` (any
// casing: Angular maps `[innerHtml]` to it), `outerHTML`, `insertAdjacentHTML`, `bypassSecurityTrust*`,
// `srcdoc`, `document.write`, `DOMParser`, `createContextualFragment`, `setHTMLUnsafe`,
// `parseHTMLUnsafe` and a quoted `'html'` (computed property names). Feed, Markdown and web text is only
// ever rendered by interpolation.
// Closed by default: comments are scanned too (reword a comment rather than whitelist it), so no
// comment or string trick can hide code. Only `*.spec.ts` files are skipped (never shipped: specs reset
// the test DOM with `document.body.innerHTML = ''`). Pure Node, no dependency.
// Usage: node scripts/check-no-raw-html.mjs [rootDir]   (default: src, to cover index.html and main.ts)
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(process.argv[2] ?? path.join(scriptDir, '..', 'src'));

if (!existsSync(root)) {
  console.error(`Root directory not found: ${root}`);
  process.exit(2);
}

const FORBIDDEN =
  /inner_?html|outer_?html|insertadjacenthtml|bypasssecuritytrust|srcdoc|document\s*\.\s*write|\.write(?:ln)?\s*\(\s*[^\s)]|domparser|createcontextualfragment|sethtmlunsafe|parsehtmlunsafe|['"`]html['"`]/i;
const EXTENSIONS = ['.ts', '.html', '.js', '.mjs', '.cjs'];

function listFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') files.push(...listFiles(full));
    } else if (
      EXTENSIONS.some((extension) => entry.name.endsWith(extension)) &&
      !entry.name.endsWith('.spec.ts')
    ) {
      files.push(full);
    }
  }
  return files;
}

const violations = [];
for (const file of listFiles(root)) {
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      const match = FORBIDDEN.exec(line);
      if (match) {
        const where = path.relative(root, file).split(path.sep).join('/');
        violations.push(`${where}:${index + 1}: forbidden ${JSON.stringify(match[0])}`);
      }
    });
}

if (violations.length > 0) {
  console.error(violations.join('\n'));
  console.error(
    `${violations.length} raw HTML violation(s): render text by interpolation only (spec http-client 9.4).`,
  );
  process.exit(1);
}
console.log('OK: no raw HTML injection.');
