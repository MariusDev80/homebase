// Tests the pure comparison logic of the initial size guard (margin, overshoot, drop, invalid baseline).
import assert from 'node:assert/strict';
import { compareSize, parseBaseline } from './initial-size.mjs';

const BASE = 483000;
assert.equal(compareSize(BASE, BASE).status, 'ok');
assert.equal(compareSize(BASE + 2000, BASE).status, 'ok', 'upper bound is inclusive');
assert.equal(compareSize(BASE - 2000, BASE).status, 'ok', 'lower bound is inclusive');
const over = compareSize(BASE + 2001, BASE);
assert.deepEqual([over.ok, over.status], [false, 'over']);
assert.match(over.message, /485\.00 kB.*483\.00 kB/);
const under = compareSize(BASE - 2001, BASE);
assert.deepEqual([under.ok, under.status], [false, 'under']);
assert.match(under.message, /Abaisser la référence/);

assert.equal(parseBaseline('{"initialBytes": 483000, "updatedAt": "2026-12-12"}'), 483000);
for (const bad of [
  '',
  'not json',
  'null',
  '[]',
  '{}',
  '{"initialBytes": "1"}',
  '{"initialBytes": 1.5}',
  '{"initialBytes": -1}',
]) {
  assert.throws(() => parseBaseline(bad), /invalid baseline/, bad);
}
console.log('OK: initial size guard logic.');
