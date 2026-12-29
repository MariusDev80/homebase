import fr from '../i18n/fr.json';
import { FeedError, feedErrorKey, feedErrorParams, toFeedError } from './feed-error';
import type { FeedErrorKind } from './feed-error';

const ALL_KINDS: readonly FeedErrorKind[] = [
  'invalid_input',
  'forbidden_address',
  'dns',
  'not_found',
  'wrong_kind',
  'client_unavailable',
  'network',
  'timeout',
  'upstream_status',
  'blocked',
  'too_many_redirects',
  'insecure_redirect',
  'too_large',
  'not_a_feed',
  'invalid_response',
  'throttled',
  'busy',
  'unavailable',
  'storage',
  'unknown',
];

function lookup(key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], fr);
}

describe('toFeedError', () => {
  it('keeps a FeedError as is', () => {
    const error = new FeedError('timeout');
    expect(toFeedError(error)).toBe(error);
  });

  it('translates the Rust kinds of the table, with their fields', () => {
    expect(toFeedError({ kind: 'invalid_input', field: 'targetId' })).toMatchObject({
      kind: 'invalid_input',
      field: 'targetId',
    });
    expect(
      toFeedError({ kind: 'upstream_status', status: 429, retryAfterMs: 120000 }),
    ).toMatchObject({ kind: 'upstream_status', status: 429, retryAfterMs: 120000 });
    expect(toFeedError({ kind: 'upstream_status', status: 500 })).toMatchObject({
      status: 500,
      retryAfterMs: null,
    });
    expect(toFeedError({ kind: 'blocked', retryAfterMs: 3600000 })).toMatchObject({
      kind: 'blocked',
      retryAfterMs: 3600000,
    });
    expect(toFeedError({ kind: 'throttled', retryAfterMs: 5000 }).kind).toBe('throttled');
    for (const kind of ['dns', 'network', 'not_a_feed', 'wrong_kind', 'unavailable', 'storage']) {
      expect(toFeedError({ kind }).kind).toBe(kind);
    }
  });

  it('maps a deserialisation rejection to invalid_input', () => {
    expect(toFeedError('invalid args `targetId` for command `feed_fetch`: x').kind).toBe(
      'invalid_input',
    );
  });

  it('maps anything else to unknown, including kinds of other commands', () => {
    for (const raw of [
      { kind: 'declined' },
      { kind: 'forbidden_url', reason: 'scheme' },
      { kind: 'blocked' },
      { kind: 'upstream_status', status: 'x' },
      { kind: 42 },
      'boom',
      null,
      undefined,
      new Error('x'),
    ]) {
      expect(toFeedError(raw).kind).toBe('unknown');
    }
  });

  it('has a French message for every kind, and unknown for anything else', () => {
    for (const kind of ALL_KINDS) {
      const text = lookup(feedErrorKey(new FeedError(kind)));
      expect(typeof text, kind).toBe('string');
    }
    expect(feedErrorKey(new FeedError('too_many_redirects'))).toBe('feeds.errors.tooManyRedirects');
    expect(feedErrorKey(new Error('x'))).toBe('feeds.errors.unknown');
  });

  it('gives the status of an upstream error to its message, and nothing else', () => {
    expect(feedErrorParams(new FeedError('upstream_status', { status: 503 }))).toEqual({
      status: 503,
    });
    expect(feedErrorParams(new FeedError('throttled', { retryAfterMs: 5000 }))).toEqual({});
    expect(feedErrorParams('x')).toEqual({});
    expect(lookup('feeds.errors.upstreamStatus')).toContain('{{ status }}');
    expect(lookup('feeds.errors.throttled')).toBe(
      "Le site demande d'attendre : nouvelle tentative plus tard.",
    );
  });
});
