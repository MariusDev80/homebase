import { InjectionToken } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../../tauri-runtime';
import { ProbeError } from './probe-error';

/**
 * Raw access to the Rust command; payloads and rejections are unvalidated (see probe.schemas.ts
 * and probe-error.ts). It takes no URL, host or port: only the id of a consented target.
 */
export interface ProbeApi {
  run(targetId: string): Promise<unknown>;
}

/** The only place that invokes `probe_run`. */
export const PROBE_API = new InjectionToken<ProbeApi>('PROBE_API', {
  providedIn: 'root',
  factory: (): ProbeApi => ({
    run: (targetId) => {
      if (!isTauriRuntime()) {
        return Promise.reject(new ProbeError('unavailable'));
      }
      return invoke('probe_run', { targetId });
    },
  }),
});
