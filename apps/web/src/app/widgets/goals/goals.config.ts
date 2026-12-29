import * as v from 'valibot';

// Imports valibot only: the widget definition (initial bundle, lot G3) will import this file.

export const GOALS_CONFIG_VERSION = 1;

const tag = v.pipe(
  v.string(),
  v.check((text) => {
    const length = [...text].length;
    return length >= 1 && length <= 32;
  }),
);

export const goalsConfigSchema = v.object({
  /** Only the goals with this tag (compared without case); null = every tag. */
  tag: v.nullable(tag),
  showCompleted: v.boolean(),
  sort: v.picklist(['due', 'progress', 'created']),
});

export type GoalsConfig = v.InferOutput<typeof goalsConfigSchema>;

export const goalsDefaults = (): GoalsConfig => ({ tag: null, showCompleted: true, sort: 'due' });
