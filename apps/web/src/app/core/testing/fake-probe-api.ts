import type { ProbeApi } from '../probes/probe-api';

type Outcome = { readonly value: unknown } | { readonly error: unknown };

interface Deferred {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
}

/** A valid `ProbeResult` payload (spec http-client §11.3): a reachable HTTP target by default. */
export function fakeProbeResultPayload(
  targetId = 'target-1',
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    targetId,
    checkedAt: '2026-12-10T10:00:00.000Z',
    fromCache: false,
    reachable: true,
    latencyMs: 12,
    httpStatus: 200,
    failure: null,
    minecraft: null,
    ...overrides,
  };
}

/**
 * Programmable ProbeApi. A call takes the next queued outcome; when none is queued it stays pending
 * until `resolveNext` / `rejectNext` settles the oldest pending call.
 */
export class FakeProbeApi implements ProbeApi {
  readonly runCalls: { targetId: string }[] = [];

  private readonly outcomes: Outcome[] = [];
  private readonly pending: Deferred[] = [];

  get callCount(): number {
    return this.runCalls.length;
  }

  respond(value: unknown): void {
    this.outcomes.push({ value });
  }

  fail(error: unknown): void {
    this.outcomes.push({ error });
  }

  resolveNext(value: unknown): void {
    this.pending.shift()?.resolve(value);
  }

  rejectNext(error: unknown): void {
    this.pending.shift()?.reject(error);
  }

  run(targetId: string): Promise<unknown> {
    this.runCalls.push({ targetId });
    const outcome = this.outcomes.shift();
    if (outcome) {
      return 'error' in outcome ? Promise.reject(outcome.error) : Promise.resolve(outcome.value);
    }
    return new Promise((resolve, reject) => this.pending.push({ resolve, reject }));
  }
}
