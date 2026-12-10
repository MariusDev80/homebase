import { fakeProbeResultPayload } from '../testing/fake-probe-api';
import { ProbeError } from './probe-error';
import { PROBE_LATENCY_MAX_MS, parseProbePayload } from './probe.schemas';
import { PROBE_FAILURES } from './probe.types';

function rejects(payload: unknown): void {
  expect(() => parseProbePayload(payload)).toThrow(ProbeError);
  try {
    parseProbePayload(payload);
  } catch (error) {
    expect((error as ProbeError).kind).toBe('invalid_response');
  }
}

describe('parseProbePayload', () => {
  it('accepts a reachable HTTP result and a TCP result', () => {
    expect(parseProbePayload(fakeProbeResultPayload())).toMatchObject({
      reachable: true,
      httpStatus: 200,
      minecraft: null,
    });
    expect(
      parseProbePayload(fakeProbeResultPayload('t', { httpStatus: null, latencyMs: 0 })),
    ).toMatchObject({ latencyMs: 0, httpStatus: null });
  });

  it('accepts an unreachable result for every failure value', () => {
    for (const failure of PROBE_FAILURES) {
      const result = parseProbePayload(
        fakeProbeResultPayload('t', {
          reachable: false,
          latencyMs: null,
          httpStatus: null,
          failure,
        }),
      );
      expect(result.failure).toBe(failure);
    }
  });

  it('refuses an unknown failure', () => {
    rejects(fakeProbeResultPayload('t', { reachable: false, failure: 'exploded' }));
  });

  it('requires failure to be null exactly when reachable', () => {
    rejects(fakeProbeResultPayload('t', { reachable: true, failure: 'timeout' }));
    rejects(fakeProbeResultPayload('t', { reachable: false, failure: null }));
  });

  it('bounds httpStatus (100 to 599) and latencyMs (integer, 0 to the maximum)', () => {
    for (const httpStatus of [99, 600, 200.5, '200']) {
      rejects(fakeProbeResultPayload('t', { httpStatus }));
    }
    expect(parseProbePayload(fakeProbeResultPayload('t', { httpStatus: 100 })).httpStatus).toBe(
      100,
    );
    expect(parseProbePayload(fakeProbeResultPayload('t', { httpStatus: 599 })).httpStatus).toBe(
      599,
    );
    for (const latencyMs of [-1, 1.5, PROBE_LATENCY_MAX_MS + 1, 'x']) {
      rejects(fakeProbeResultPayload('t', { latencyMs }));
    }
  });

  it('checks checkedAt as an instant', () => {
    for (const checkedAt of ['yesterday', '2026-12-10', null, 42]) {
      rejects(fakeProbeResultPayload('t', { checkedAt }));
    }
  });

  it('accepts only minecraft: null for now', () => {
    rejects(fakeProbeResultPayload('t', { minecraft: {} }));
    rejects(fakeProbeResultPayload('t', { minecraft: undefined }));
  });

  it('refuses extra fields, a bad target id and non-objects', () => {
    rejects(fakeProbeResultPayload('t', { extra: 1 }));
    rejects(fakeProbeResultPayload(''));
    rejects(fakeProbeResultPayload('x'.repeat(65)));
    rejects(fakeProbeResultPayload('t', { fromCache: 'no' }));
    for (const raw of [null, undefined, 'x', 3, []]) {
      rejects(raw);
    }
  });
});
