import * as v from 'valibot';

export const RSS_MAX_SOURCES = 10;

/** Same shape as the CHECK of `net_targets.id` (migration V9). */
const TARGET_ID = /^[0-9a-f-]{36}$/;

export const rssConfigSchema = v.object({
  targetIds: v.pipe(
    v.array(v.pipe(v.string(), v.regex(TARGET_ID))),
    v.maxLength(RSS_MAX_SOURCES),
    v.check((ids) => new Set(ids).size === ids.length, 'duplicate target id'),
  ),
});

export type RssConfig = v.InferOutput<typeof rssConfigSchema>;

export const RSS_CONFIG_VERSION = 1;

export const rssDefaults = (): RssConfig => ({ targetIds: [] });
