import { probeFailureKey } from '../../core/probes/probe-error';
import type { ProbeFailure, ProbeResult } from '../../core/probes/probe.types';

export type StatusLevel = 'online' | 'degraded' | 'offline' | 'unknown';

export interface StatusText {
  readonly key: string;
  readonly params?: Readonly<Record<string, string | number>>;
}

export interface StatusView {
  readonly level: StatusLevel;
  readonly detail: StatusText | null;
}

const PREFIX = 'widgets.serviceStatus.detail.';

const OFFLINE_FAILURES: readonly ProbeFailure[] = [
  'refused',
  'timeout',
  'unreachable',
  'dns',
  'network',
];

function http(status: number, key: string): StatusText {
  return { key: `${PREFIX}${key}`, params: { status } };
}

/**
 * Level of a probe result (spec service-status section 4, decision S3). It relies on the shape of
 * the result, not on the kind of the target. Every 4xx proves that the server answers: online,
 * with the code shown. Only 1xx and 5xx are degraded.
 */
export function classifyResult(result: ProbeResult): StatusView {
  if (result.reachable) {
    if (result.minecraft !== null) return { level: 'online', detail: null };
    const status = result.httpStatus;
    if (status === null) return { level: 'online', detail: { key: `${PREFIX}reachable` } };
    if (status === 401 || status === 403) {
      return { level: 'online', detail: http(status, 'httpProtected') };
    }
    if (status === 429) return { level: 'online', detail: http(status, 'httpLimited') };
    if (status >= 200 && status <= 499) return { level: 'online', detail: http(status, 'http') };
    return { level: 'degraded', detail: http(status, 'http') };
  }
  const failure = result.failure;
  if (failure === null) return { level: 'unknown', detail: null };
  if (OFFLINE_FAILURES.includes(failure)) {
    return { level: 'offline', detail: { key: probeFailureKey(failure) } };
  }
  if (failure === 'invalid_response') {
    return { level: 'degraded', detail: { key: probeFailureKey(failure) } };
  }
  // tls, blocked, forbidden_address: the real state is unknown.
  return { level: 'unknown', detail: { key: probeFailureKey(failure) } };
}
