import fr from '../../core/i18n/fr.json';
import type { InstantIso } from '../../data';
import { FeedError } from '../../core/feeds';
import type { FeedErrorKind } from '../../core/feeds';
import { sourceIssue } from './rss-messages';

const NOW = '2026-12-11T12:00:00.000Z' as InstantIso;

const camel = (kind: string) => kind.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const errorKey = (kind: FeedErrorKind) => `feeds.errors.${camel(kind)}`;

function lookup(key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        typeof node === 'object' && node !== null
          ? (node as Record<string, unknown>)[part]
          : undefined,
      fr,
    );
}

function issue(kind: FeedErrorKind, hasItems: boolean, details = {}) {
  const result = sourceIssue(new FeedError(kind, details), hasItems, NOW);
  if (result.kind !== 'error') {
    throw new Error('expected an error issue');
  }
  return result;
}

describe('sourceIssue', () => {
  it.each<FeedErrorKind>(['network', 'dns', 'timeout'])('%s: offline with items', (kind) => {
    expect(issue(kind, true)).toEqual({
      kind: 'error',
      key: 'widgets.rss.offline',
      params: {},
      retryAt: null,
      checkSource: false,
      stopRetrying: false,
    });
  });

  it.each<FeedErrorKind>(['network', 'dns', 'timeout'])('%s: own message without item', (kind) => {
    expect(issue(kind, false).key).toBe(errorKey(kind));
  });

  it.each<FeedErrorKind>(['throttled', 'blocked'])('%s: retryAt = now + retryAfterMs', (kind) => {
    for (const hasItems of [true, false]) {
      const result = issue(kind, hasItems, { retryAfterMs: 120_000 });
      expect(result.key).toBe(errorKey(kind));
      expect(result.retryAt).toBe('2026-12-11T12:02:00.000Z');
      expect(result.checkSource).toBe(false);
      expect(result.stopRetrying).toBe(false);
    }
  });

  it('upstream_status: status param, retryAt only when retryAfterMs is present', () => {
    const withRetry = issue('upstream_status', true, { status: 503, retryAfterMs: 30_000 });
    expect(withRetry.key).toBe('feeds.errors.upstreamStatus');
    expect(withRetry.params).toEqual({ status: 503 });
    expect(withRetry.retryAt).toBe('2026-12-11T12:00:30.000Z');
    expect(issue('upstream_status', false, { status: 500 }).retryAt).toBeNull();
  });

  it.each<FeedErrorKind>([
    'too_large',
    'not_a_feed',
    'invalid_response',
    'too_many_redirects',
    'insecure_redirect',
    'forbidden_address',
  ])('%s: ask to check the source', (kind) => {
    for (const hasItems of [true, false]) {
      expect(issue(kind, hasItems)).toEqual({
        kind: 'error',
        key: errorKey(kind),
        params: {},
        retryAt: null,
        checkSource: true,
        stopRetrying: false,
      });
    }
  });

  it('unavailable: stop retrying', () => {
    expect(issue('unavailable', false)).toMatchObject({
      key: 'feeds.errors.unavailable',
      checkSource: false,
      stopRetrying: true,
    });
    expect(issue('unavailable', true).stopRetrying).toBe(true);
  });

  it.each<FeedErrorKind>(['busy', 'storage', 'client_unavailable', 'invalid_input', 'unknown'])(
    '%s: plain message, keeps retrying',
    (kind) => {
      for (const hasItems of [true, false]) {
        expect(issue(kind, hasItems)).toEqual({
          kind: 'error',
          key: errorKey(kind),
          params: {},
          retryAt: null,
          checkSource: false,
          stopRetrying: false,
        });
      }
    },
  );

  it.each<FeedErrorKind>(['not_found', 'wrong_kind'])('%s: missing', (kind) => {
    expect(sourceIssue(new FeedError(kind), true, NOW)).toEqual({ kind: 'missing' });
    expect(sourceIssue(new FeedError(kind), false, NOW)).toEqual({ kind: 'missing' });
  });

  it('only produces keys that exist in fr.json', () => {
    const kinds: FeedErrorKind[] = [
      'invalid_input',
      'forbidden_address',
      'dns',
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
    for (const kind of kinds) {
      for (const hasItems of [true, false]) {
        const result = issue(kind, hasItems, { retryAfterMs: 1000, status: 500 });
        expect(typeof lookup(result.key), result.key).toBe('string');
      }
    }
    expect(typeof lookup('widgets.rss.blockedHint')).toBe('string');
  });
});
