import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../../tauri-runtime';
import type { IdGenerator } from '../clock';
import {
  FEED_INTERVAL_MINUTES,
  FORBIDDEN_URL_REASONS,
  NET_ACCESS_ERROR_KINDS,
  NET_TARGET_KINDS,
  NetAccessError,
  type ForbiddenUrlReason,
  type NetAccessErrorKind,
  type NetSettings,
  type NetTarget,
  type NetTargetInput,
} from '../net-access';
import type { NetAccessRepository } from '../repositories';

// Tauri rejects with a plain string when an argument cannot be deserialized (wrong type,
// non-integer number, unknown field): "invalid args `input` for command `...`: ...".
const INVALID_ARGS_MARKER = 'invalid args `';

const KNOWN_KINDS: ReadonlySet<string> = new Set(
  NET_ACCESS_ERROR_KINDS.filter((kind) => kind !== 'corrupt_data' && kind !== 'unknown'),
);
const KNOWN_REASONS: ReadonlySet<string> = new Set(FORBIDDEN_URL_REASONS);
const KNOWN_TARGET_KINDS: ReadonlySet<string> = new Set(NET_TARGET_KINDS);

function field(error: object, key: string): unknown {
  return (error as Record<string, unknown>)[key];
}

function text(error: unknown): string | undefined {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return undefined;
}

/**
 * Closed translation of a rejection of a `net_target_*` command (spec §11.4). These errors do not go
 * through invokeCommand, which would flatten them into `unknown`.
 */
export function translateNetError(error: unknown): NetAccessError {
  if (error instanceof NetAccessError) return error;
  if (text(error)?.includes(INVALID_ARGS_MARKER) === true) {
    return new NetAccessError('invalid_input', 'Command arguments were rejected', { cause: error });
  }
  if (typeof error === 'object' && error !== null) {
    const kind = field(error, 'kind');
    if (typeof kind === 'string' && KNOWN_KINDS.has(kind)) {
      const reason = field(error, 'reason');
      const id = field(error, 'id');
      const fieldName = field(error, 'field');
      const retryAfterMs = field(error, 'retryAfterMs');
      const status = field(error, 'status');
      return new NetAccessError(kind as NetAccessErrorKind, `Command failed (${kind})`, {
        cause: error,
        reason:
          kind === 'forbidden_url'
            ? typeof reason === 'string' && KNOWN_REASONS.has(reason)
              ? (reason as ForbiddenUrlReason)
              : 'invalid'
            : undefined,
        field: typeof fieldName === 'string' ? fieldName : undefined,
        existingId: typeof id === 'string' ? id : undefined,
        retryAfterMs: typeof retryAfterMs === 'number' ? retryAfterMs : undefined,
        status: typeof status === 'number' ? status : undefined,
      });
    }
  }
  return new NetAccessError('unknown', 'Command failed (unexpected error)', { cause: error });
}

function corrupt(): NetAccessError {
  return new NetAccessError('corrupt_data', 'Unexpected NetTarget shape from Rust');
}

function str(value: unknown): string {
  if (typeof value !== 'string') throw corrupt();
  return value;
}

function strOrNull(value: unknown): string | null {
  if (value === null) return null;
  return str(value);
}

function portOrNull(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value)) throw corrupt();
  return value;
}

/** Checks a Rust NetTarget (camelCase) and rebuilds it field by field. */
export function toNetTarget(value: unknown): NetTarget {
  if (typeof value !== 'object' || value === null) throw corrupt();
  const kind = str(field(value, 'kind'));
  const scope = str(field(value, 'scope'));
  if (!KNOWN_TARGET_KINDS.has(kind) || (scope !== 'public' && scope !== 'lan')) throw corrupt();
  return {
    id: str(field(value, 'id')),
    kind: kind as NetTarget['kind'],
    scope,
    label: str(field(value, 'label')),
    url: strOrNull(field(value, 'url')),
    host: str(field(value, 'host')),
    port: portOrNull(field(value, 'port')),
    consentedAt: str(field(value, 'consentedAt')),
    createdAt: str(field(value, 'createdAt')),
    updatedAt: str(field(value, 'updatedAt')),
  };
}

/** Checks a Rust NetSettings: exactly one key, a value of the closed list. */
export function toNetSettings(value: unknown): NetSettings {
  if (typeof value !== 'object' || value === null) throw corrupt();
  const keys = Object.keys(value);
  const minutes = field(value, 'feedIntervalMinutes');
  if (
    keys.length !== 1 ||
    typeof minutes !== 'number' ||
    !(FEED_INTERVAL_MINUTES as readonly number[]).includes(minutes)
  ) {
    throw corrupt();
  }
  return { feedIntervalMinutes: minutes as NetSettings['feedIntervalMinutes'] };
}

/** Exact wire shape of NetTargetInput: never a `scope`, no `label` key when absent. */
function wireInput(input: NetTargetInput): Record<string, unknown> {
  const label = input.label === undefined ? {} : { label: input.label };
  if (input.kind === 'feed' || input.kind === 'http_probe') {
    return { kind: input.kind, url: input.url, ...label };
  }
  return { kind: input.kind, host: input.host, port: input.port, ...label };
}

async function call(name: string, args?: Record<string, unknown>): Promise<unknown> {
  if (!isTauriRuntime()) {
    throw new NetAccessError('unavailable', 'Homebase doit être lancé via Tauri');
  }
  try {
    return await invoke<unknown>(name, args);
  } catch (error) {
    throw translateNetError(error);
  }
}

/** NetAccessRepository over the `net_target_*` and `net_settings_*` Rust commands: the only file that invokes them. */
export class TauriNetAccessRepository implements NetAccessRepository {
  constructor(private readonly newId: IdGenerator) {}

  async list(): Promise<NetTarget[]> {
    const result = await call('net_target_list');
    if (!Array.isArray(result)) throw corrupt();
    return result.map(toNetTarget);
  }

  async request(input: NetTargetInput): Promise<NetTarget> {
    return toNetTarget(
      await call('net_target_request', { id: this.newId(), input: wireInput(input) }),
    );
  }

  async update(id: string, input: NetTargetInput): Promise<NetTarget> {
    return toNetTarget(await call('net_target_update', { id, input: wireInput(input) }));
  }

  async rename(id: string, label: string): Promise<NetTarget> {
    return toNetTarget(await call('net_target_rename', { id, label }));
  }

  async remove(id: string): Promise<void> {
    await call('net_target_delete', { id });
  }

  async getSettings(): Promise<NetSettings> {
    return toNetSettings(await call('net_settings_get'));
  }

  async setSettings(settings: NetSettings): Promise<NetSettings> {
    return toNetSettings(
      await call('net_settings_set', {
        settings: { feedIntervalMinutes: settings.feedIntervalMinutes },
      }),
    );
  }
}
