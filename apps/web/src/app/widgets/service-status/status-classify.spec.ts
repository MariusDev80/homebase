import fr from '../../core/i18n/fr.json';
import { PROBE_FAILURES } from '../../core/probes/probe.types';
import type { McStatus, ProbeFailure, ProbeResult } from '../../core/probes/probe.types';
import { classifyResult } from './status-classify';

const MC: McStatus = {
  motdLines: ['Hello'],
  versionName: '1.21',
  playersOnline: 3,
  playersMax: 20,
};

function result(overrides: Partial<ProbeResult>): ProbeResult {
  return {
    targetId: 't',
    checkedAt: '2026-01-01T00:00:00.000Z',
    fromCache: false,
    reachable: true,
    latencyMs: 10,
    httpStatus: null,
    failure: null,
    minecraft: null,
    ...overrides,
  };
}

function lookup(key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node !== null && typeof node === 'object'
          ? (node as Record<string, unknown>)[part]
          : undefined,
      fr,
    );
}

describe('classifyResult', () => {
  it.each([
    [200, 'online', 'http'],
    [302, 'online', 'http'],
    [399, 'online', 'http'],
    [400, 'online', 'http'],
    [401, 'online', 'httpProtected'],
    [403, 'online', 'httpProtected'],
    [404, 'online', 'http'],
    [429, 'online', 'httpLimited'],
    [499, 'online', 'http'],
    [500, 'degraded', 'http'],
    [503, 'degraded', 'http'],
    [101, 'degraded', 'http'],
  ] as const)('HTTP %i is %s with detail %s', (httpStatus, level, detail) => {
    expect(classifyResult(result({ httpStatus }))).toEqual({
      level,
      detail: { key: `widgets.serviceStatus.detail.${detail}`, params: { status: httpStatus } },
    });
  });

  it('classifies a reachable TCP port as online', () => {
    expect(classifyResult(result({}))).toEqual({
      level: 'online',
      detail: { key: 'widgets.serviceStatus.detail.reachable' },
    });
  });

  it('classifies a reachable Minecraft server as online without detail', () => {
    expect(classifyResult(result({ minecraft: MC }))).toEqual({ level: 'online', detail: null });
  });

  const EXPECTED: Record<ProbeFailure, string> = {
    refused: 'offline',
    timeout: 'offline',
    unreachable: 'offline',
    dns: 'offline',
    network: 'offline',
    invalid_response: 'degraded',
    tls: 'unknown',
    blocked: 'unknown',
    forbidden_address: 'unknown',
  };

  it.each(PROBE_FAILURES)('classifies the failure %s', (failure) => {
    const view = classifyResult(
      result({ reachable: false, latencyMs: null, failure, httpStatus: null }),
    );
    expect(view.level).toBe(EXPECTED[failure]);
    expect(view.detail?.key).toMatch(/^probes\.failure\./);
  });

  it('is unknown for an unreachable result without failure', () => {
    expect(classifyResult(result({ reachable: false, failure: null }))).toEqual({
      level: 'unknown',
      detail: null,
    });
  });

  it('produces only keys that exist in fr.json', () => {
    const keys = new Set<string>();
    for (const httpStatus of [null, 101, 200, 302, 400, 401, 403, 404, 429, 500, 503]) {
      const key = classifyResult(result({ httpStatus })).detail?.key;
      if (key) keys.add(key);
    }
    for (const failure of PROBE_FAILURES) {
      const key = classifyResult(result({ reachable: false, failure })).detail?.key;
      if (key) keys.add(key);
    }
    expect(keys.size).toBeGreaterThan(8);
    for (const key of keys) expect(typeof lookup(key), key).toBe('string');
  });
});
