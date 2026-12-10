import fr from '../i18n/fr.json';
import { ProbeError, probeErrorKey, probeFailureKey, toProbeError } from './probe-error';
import type { ProbeErrorKind } from './probe-error';
import { PROBE_FAILURES } from './probe.types';

const ALL_KINDS: readonly ProbeErrorKind[] = [
  'invalid_input',
  'not_found',
  'wrong_kind',
  'client_unavailable',
  'throttled',
  'busy',
  'unavailable',
  'storage',
  'invalid_response',
  'unknown',
];

function lookup(key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], fr);
}

describe('toProbeError', () => {
  it('keeps a ProbeError as is', () => {
    const error = new ProbeError('busy');
    expect(toProbeError(error)).toBe(error);
  });

  it('translates the Rust kinds of the table, with their fields', () => {
    expect(toProbeError({ kind: 'invalid_input', field: 'targetId' })).toMatchObject({
      kind: 'invalid_input',
      field: 'targetId',
    });
    expect(toProbeError({ kind: 'throttled', retryAfterMs: 1000 })).toMatchObject({
      kind: 'throttled',
      retryAfterMs: 1000,
    });
    for (const kind of [
      'not_found',
      'wrong_kind',
      'client_unavailable',
      'busy',
      'unavailable',
      'storage',
    ]) {
      expect(toProbeError({ kind }).kind).toBe(kind);
    }
  });

  it('maps a deserialisation rejection to invalid_input', () => {
    expect(toProbeError('invalid args `targetId` for command `probe_run`: x').kind).toBe(
      'invalid_input',
    );
  });

  it('maps anything else to unknown', () => {
    for (const raw of [
      { kind: 'dns' },
      { kind: 'throttled' },
      { kind: 'throttled', retryAfterMs: -1 },
      { kind: 42 },
      'boom',
      null,
      undefined,
      new Error('x'),
    ]) {
      expect(toProbeError(raw).kind).toBe('unknown');
    }
  });
});

describe('i18n keys', () => {
  it('has a French message for every error kind', () => {
    for (const kind of ALL_KINDS) {
      expect(typeof lookup(probeErrorKey(new ProbeError(kind)))).toBe('string');
    }
    expect(probeErrorKey(new ProbeError('client_unavailable'))).toBe(
      'probes.errors.clientUnavailable',
    );
    expect(probeErrorKey('boom')).toBe('probes.errors.unknown');
  });

  it('has a French message for every failure value', () => {
    for (const failure of PROBE_FAILURES) {
      expect(typeof lookup(probeFailureKey(failure))).toBe('string');
    }
    expect(probeFailureKey('forbidden_address')).toBe('probes.failure.forbiddenAddress');
  });

  it('advises the HTTP or TCP probe on a TLS failure', () => {
    expect(String(lookup('probes.failure.tls'))).toMatch(/HTTP/);
  });
});
