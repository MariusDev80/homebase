// Shared by check-initial-bundle.mjs and check-initial-size.mjs: walks the initial graph of a build.
// Initial JS = <script src> and <link rel="modulepreload"> of index.html + their transitive static
// imports (`from"./x.js"`, `import"./x.js"`; dynamic `import("./x.js")` is skipped).
// Initial CSS = <link rel="stylesheet"> of index.html.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const STATIC_IMPORT = /(?:\bfrom|\bimport)\s*["'](\.\/[^"']+\.js)["']/g;

export class BuildOutputError extends Error {}

/**
 * Returns { js: Set<string>, css: string[], assets: Set<string> } (file names relative to `dist`).
 * `assets` = classic (non type=module) scripts, i.e. copied public assets such as theme-init.js: they
 * are part of `js` (scanned by the content checks) but are not build outputs for Angular's totals.
 */
export function collectInitial(dist) {
  const indexPath = path.join(dist, 'index.html');
  if (!existsSync(indexPath)) {
    throw new BuildOutputError(`Build output not found: ${indexPath} (run the web build first)`);
  }
  const html = readFileSync(indexPath, 'utf8');
  const roots = [
    ...html.matchAll(/<script[^>]*\ssrc="([^"]+\.js)"/g),
    ...html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+\.js)"/g),
  ].map((m) => m[1]);
  if (roots.length === 0)
    throw new BuildOutputError('No script / modulepreload found in index.html');
  const assets = new Set(
    [...html.matchAll(/<script\b[^>]*>/g)]
      .filter((m) => !/\btype="module"/.test(m[0]))
      .flatMap((m) => /\ssrc="([^"]+\.js)"/.exec(m[0])?.slice(1) ?? [])
      .map((n) => n.replace(/^\.\//, '')),
  );
  const css = [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+\.css)"/g)].map((m) =>
    m[1].replace(/^\.\//, ''),
  );
  const js = new Set();
  const queue = [...roots];
  while (queue.length > 0) {
    const name = queue.pop().replace(/^\.\//, '');
    if (js.has(name)) continue;
    if (!existsSync(path.join(dist, name))) {
      throw new BuildOutputError(`Initial chunk missing on disk: ${name}`);
    }
    js.add(name);
    for (const m of readFileSync(path.join(dist, name), 'utf8').matchAll(STATIC_IMPORT)) {
      queue.push(m[1]);
    }
  }
  return { js, css, assets };
}
