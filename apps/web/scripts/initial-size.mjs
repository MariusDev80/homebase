// Pure logic of check-initial-size.mjs (kept apart so tests can import it without running the check).
export const TOLERANCE_BYTES = 2000;

/** Parses the baseline file content; throws on anything but a non-negative integer `initialBytes`. */
export function parseBaseline(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('invalid baseline: not valid JSON');
  }
  if (
    data === null ||
    typeof data !== 'object' ||
    !Number.isSafeInteger(data.initialBytes) ||
    data.initialBytes < 0
  ) {
    throw new Error('invalid baseline: "initialBytes" must be a non-negative integer');
  }
  return data.initialBytes;
}

export const kB = (bytes) => `${(bytes / 1000).toFixed(2)} kB`;

/** Compares the current size to the baseline. Returns { ok, status: 'ok'|'over'|'under', message }. */
export function compareSize(current, baseline, tolerance = TOLERANCE_BYTES) {
  const values = `actuel ${kB(current)}, référence ${kB(baseline)}, tolérance ±${kB(tolerance)}`;
  if (current > baseline + tolerance) {
    return {
      ok: false,
      status: 'over',
      message: `Dépassement : ${values}. Réduire le bundle initial, ou relever la référence délibérément (npm run web:bundle-baseline).`,
    };
  }
  if (current < baseline - tolerance) {
    return {
      ok: false,
      status: 'under',
      message: `Baisse : ${values}. Abaisser la référence pour garder la garde serrée (npm run web:bundle-baseline).`,
    };
  }
  return { ok: true, status: 'ok', message: `OK: ${values}.` };
}
