/**
 * Articles left by following internal links, oldest first. Carried by the router navigation state
 * (`history.state`): browser history and a reload restore it. It is read as untrusted input.
 */
export const ARTICLE_TRAIL_MAX = 20;

const ARTICLE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Anything but an array of article ids is an empty trail. */
export function readTrail(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  const items: unknown[] = value;
  const isId = (item: unknown): item is string => typeof item === 'string' && ARTICLE_ID.test(item);
  return items.every(isId) ? items.slice(-ARTICLE_TRAIL_MAX) : [];
}

export function pushTrail(trail: readonly string[], id: string): readonly string[] {
  return [...trail, id].slice(-ARTICLE_TRAIL_MAX);
}

export function popTrail(trail: readonly string[]): {
  readonly last: string | undefined;
  readonly rest: readonly string[];
} {
  return { last: trail.at(-1), rest: trail.slice(0, -1) };
}

/** The navigation state that carries a trail. */
export function trailState(trail: readonly string[]): { articleTrail: readonly string[] } {
  return { articleTrail: trail };
}

export function trailOfState(state: unknown): readonly string[] {
  if (typeof state !== 'object' || state === null || !('articleTrail' in state)) return [];
  return readTrail(state.articleTrail);
}
