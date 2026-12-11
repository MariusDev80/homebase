import { fakeProbeResultPayload } from '../testing/fake-probe-api';
import { ProbeError } from './probe-error';
import { MC_COUNT_MAX, PROBE_LATENCY_MAX_MS, parseProbePayload } from './probe.schemas';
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

  describe('minecraft status', () => {
    const status = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
      motdLines: ['A Minecraft Server', 'Welcome'],
      versionName: 'Paper 1.21',
      playersOnline: 3,
      playersMax: 20,
      ...over,
    });
    const withStatus = (over?: Record<string, unknown>): Record<string, unknown> =>
      fakeProbeResultPayload('t', { httpStatus: null, minecraft: status(over) });

    it('accepts a full status and a status with only nulls', () => {
      expect(parseProbePayload(withStatus()).minecraft).toEqual(status());
      const sparse = { motdLines: [], versionName: null, playersOnline: null, playersMax: null };
      expect(parseProbePayload(withStatus(sparse)).minecraft).toEqual(sparse);
    });

    it('refuses minecraft: undefined and a non-object', () => {
      rejects(fakeProbeResultPayload('t', { minecraft: undefined }));
      rejects(fakeProbeResultPayload('t', { minecraft: 'motd' }));
      rejects(fakeProbeResultPayload('t', { minecraft: [] }));
    });

    it('refuses extra fields (icon, player names) and missing fields', () => {
      rejects(withStatus({ favicon: 'data:image/png;base64,AAAA' }));
      rejects(withStatus({ players: [{ name: 'Steve' }] }));
      const incomplete = status();
      delete incomplete['playersMax'];
      rejects(fakeProbeResultPayload('t', { minecraft: incomplete }));
    });

    it('bounds the MOTD: 4 lines of 1 to 120 code points', () => {
      expect(parseProbePayload(withStatus({ motdLines: ['a', 'b', 'c', 'd'] })).minecraft).not.toBe(
        null,
      );
      rejects(withStatus({ motdLines: ['a', 'b', 'c', 'd', 'e'] }));
      rejects(withStatus({ motdLines: [''] }));
      expect(parseProbePayload(withStatus({ motdLines: ['x'.repeat(120)] })).minecraft).not.toBe(
        null,
      );
      rejects(withStatus({ motdLines: ['x'.repeat(121)] }));
      rejects(withStatus({ motdLines: [42] }));
    });

    it('counts code points, not UTF-16 units', () => {
      expect(parseProbePayload(withStatus({ motdLines: ['😀'.repeat(120)] })).minecraft).not.toBe(
        null,
      );
      rejects(withStatus({ motdLines: ['😀'.repeat(121)] }));
    });

    it('bounds the version name (1 to 100) and allows null', () => {
      expect(parseProbePayload(withStatus({ versionName: 'v'.repeat(100) })).minecraft).not.toBe(
        null,
      );
      rejects(withStatus({ versionName: 'v'.repeat(101) }));
      rejects(withStatus({ versionName: '' }));
      rejects(withStatus({ versionName: 12 }));
    });

    it('bounds the player counts: integers from 0 to 2147483647 or null', () => {
      for (const field of ['playersOnline', 'playersMax']) {
        expect(parseProbePayload(withStatus({ [field]: 0 })).minecraft).not.toBe(null);
        expect(parseProbePayload(withStatus({ [field]: MC_COUNT_MAX })).minecraft).not.toBe(null);
        for (const bad of [-1, MC_COUNT_MAX + 1, 1.5, '3', Number.NaN]) {
          rejects(withStatus({ [field]: bad }));
        }
      }
    });

    it('refuses control, bidi and invisible characters', () => {
      for (const bad of ['a\u0000b', 'a\nb', '\u202Eevil', 'a\u200Bb', 'a\u2028b', '\u{E0041}']) {
        rejects(withStatus({ motdLines: [bad] }));
        rejects(withStatus({ versionName: bad }));
      }
    });

    it('keeps reachable === (failure === null) with a status', () => {
      rejects(fakeProbeResultPayload('t', { minecraft: status(), failure: 'timeout' }));
    });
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
