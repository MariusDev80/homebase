import * as v from 'valibot';

/** Same limit as Rust (30 programs); not imported: the definition stays in the initial bundle. */
export const APPS_MAX_IDS = 30;
/** Bounds the work before de-duplication. */
const APPS_MAX_RAW_IDS = 50;
/** Opaque identifier of a program; Rust owns the exact shape. */
const appId = v.pipe(v.string(), v.minLength(1), v.maxLength(64));

/**
 * Opaque identifiers only: no label, no path, no icon. `v.object` drops unknown keys (ADR-001
 * section 3.4), so an imported config with an extra key stays readable.
 */
export const appsConfigSchema = v.object({
  appIds: v.pipe(
    v.array(appId),
    v.maxLength(APPS_MAX_RAW_IDS),
    // Duplicates: the first one wins.
    v.transform((ids) => ids.filter((id, i) => ids.indexOf(id) === i)),
    v.maxLength(APPS_MAX_IDS),
  ),
});

export type AppsConfig = v.InferOutput<typeof appsConfigSchema>;
export const APPS_CONFIG_VERSION = 1;
export const appsDefaults = (): AppsConfig => ({ appIds: [] });
