import { TestBed } from '@angular/core/testing';
import { FakeProbeApi, fakeProbeResultPayload } from '../testing/fake-probe-api';
import { WidgetPermissionError } from '../widgets';
import type { WidgetContext } from '../widgets';
import { PROBE_API } from './probe-api';
import { ProbeError } from './probe-error';
import { PROBE_CACHE_MAX_ENTRIES, ProbeService } from './probe.service';

const allowed: Pick<WidgetContext, 'type' | 'permissions'> = {
  type: 'service-status',
  permissions: new Set(['network']),
};
const denied: Pick<WidgetContext, 'type' | 'permissions'> = {
  type: 'service-status',
  permissions: new Set(),
};

function setup() {
  const api = new FakeProbeApi();
  TestBed.configureTestingModule({ providers: [{ provide: PROBE_API, useValue: api }] });
  return { api, service: TestBed.inject(ProbeService) };
}

async function kindOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error instanceof ProbeError ? error.kind : `other:${String(error)}`;
  }
}

describe('ProbeService', () => {
  it('requires the network permission on every method, before any call', async () => {
    const { api, service } = setup();
    expect(() => service.cached(denied, 't')).toThrow(WidgetPermissionError);
    await expect(service.run(denied, 't')).rejects.toBeInstanceOf(WidgetPermissionError);
    expect(api.callCount).toBe(0);
  });

  it('runs the probe with the target id and remembers the result', async () => {
    const { api, service } = setup();
    expect(service.cached(allowed, 'target-1')).toBeNull();
    api.respond(fakeProbeResultPayload('target-1'));
    const result = await service.run(allowed, 'target-1');
    expect(result.reachable).toBe(true);
    expect(api.runCalls).toEqual([{ targetId: 'target-1' }]);
    expect(service.cached(allowed, 'target-1')).toEqual(result);
  });

  it('resolves an unreachable target as a result, not an error', async () => {
    const { api, service } = setup();
    api.respond(
      fakeProbeResultPayload('t', {
        reachable: false,
        latencyMs: null,
        httpStatus: null,
        failure: 'refused',
      }),
    );
    expect(await service.run(allowed, 't')).toMatchObject({ reachable: false, failure: 'refused' });
  });

  it('throws invalid_response on an unexpected shape or another target id, and keeps the memory', async () => {
    const { api, service } = setup();
    api.respond(fakeProbeResultPayload('t'));
    await service.run(allowed, 't');
    api.respond({ nonsense: true });
    expect(await kindOf(service.run(allowed, 't'))).toBe('invalid_response');
    api.respond(fakeProbeResultPayload('other'));
    expect(await kindOf(service.run(allowed, 't'))).toBe('invalid_response');
    expect(service.cached(allowed, 't')).not.toBeNull();
    expect(service.cached(allowed, 'other')).toBeNull();
  });

  it('translates rejections and keeps the last result on a transient one', async () => {
    const { api, service } = setup();
    api.respond(fakeProbeResultPayload('t'));
    await service.run(allowed, 't');
    api.fail({ kind: 'throttled', retryAfterMs: 1000 });
    const error = await service.run(allowed, 't').catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'throttled', retryAfterMs: 1000 });
    api.fail('boom');
    expect(await kindOf(service.run(allowed, 't'))).toBe('unknown');
    expect(service.cached(allowed, 't')).not.toBeNull();
  });

  it('forgets a target reported as not_found or wrong_kind', async () => {
    const { api, service } = setup();
    for (const kind of ['not_found', 'wrong_kind']) {
      api.respond(fakeProbeResultPayload('t'));
      await service.run(allowed, 't');
      api.fail({ kind });
      expect(await kindOf(service.run(allowed, 't'))).toBe(kind);
      expect(service.cached(allowed, 't')).toBeNull();
    }
  });

  it('keeps at most PROBE_CACHE_MAX_ENTRIES results, evicting the least recent', async () => {
    const { api, service } = setup();
    for (let i = 0; i <= PROBE_CACHE_MAX_ENTRIES; i++) {
      api.respond(fakeProbeResultPayload(`t${i}`));
      await service.run(allowed, `t${i}`);
    }
    expect(service.cached(allowed, 't0')).toBeNull();
    expect(service.cached(allowed, `t${PROBE_CACHE_MAX_ENTRIES}`)).not.toBeNull();
  });
});
