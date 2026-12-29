import * as v from 'valibot';

export const STATUS_MAX_TARGETS = 20;
/** Bounds the work before de-duplication. */
const STATUS_MAX_RAW_TARGETS = 50;
/** Same bound as `ProbeResult.targetId`. */
const targetId = v.pipe(v.string(), v.minLength(1), v.maxLength(64));

/**
 * Opaque identifiers only: no address, no label, no secret. `v.object` drops unknown keys
 * (ADR-001 section 3.4), so an imported config with an extra key stays readable.
 */
export const serviceStatusConfigSchema = v.object({
  targetIds: v.pipe(
    v.array(targetId),
    v.maxLength(STATUS_MAX_RAW_TARGETS),
    // Duplicates: the first one wins.
    v.transform((ids) => ids.filter((id, i) => ids.indexOf(id) === i)),
    v.maxLength(STATUS_MAX_TARGETS),
  ),
});

export type ServiceStatusConfig = v.InferOutput<typeof serviceStatusConfigSchema>;
export const SERVICE_STATUS_CONFIG_VERSION = 1;
export const serviceStatusDefaults = (): ServiceStatusConfig => ({ targetIds: [] });
