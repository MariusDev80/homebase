import * as v from 'valibot';
import { DataError } from '../data-error';
import { hasInstantShape } from '../time-formats';
import type { TrashGroup, TrashRestoreResult } from '../trash';
import { toDashboard, toWidgetInstance } from './wire';

// Validation of the Rust trash responses (src/data/trash.rs): an unknown key or a wrong type is
// `corrupt_data`. Stored values are not re-bounded here, Rust does it.

const integer = v.pipe(v.number(), v.integer());
const count = v.pipe(v.number(), v.integer(), v.minValue(0));
const instant = v.pipe(v.string(), v.check(hasInstantShape));
const grid = v.strictObject({ x: integer, y: integer, w: integer, h: integer });

const groupSchema = v.strictObject({
  id: v.string(),
  origin: v.picklist(['widget', 'dashboard', 'import']),
  deletedAt: instant,
  purgeAfter: instant,
  dashboards: v.array(
    v.strictObject({ id: v.string(), name: v.string(), icon: v.string(), widgetCount: count }),
  ),
  widgets: v.array(
    v.strictObject({
      id: v.string(),
      widgetType: v.string(),
      grid,
      home: v.nullable(
        v.strictObject({ dashboardId: v.string(), name: v.string(), visible: v.boolean() }),
      ),
      label: v.nullable(v.string()),
      todoCount: v.nullable(count),
    }),
  ),
});

const dashboardSchema = v.strictObject({
  id: v.string(),
  name: v.string(),
  sortOrder: integer,
  icon: v.string(),
  themeJson: v.string(),
  themeVersion: integer,
  createdAt: instant,
  updatedAt: instant,
});

const widgetSchema = v.strictObject({
  id: v.string(),
  dashboardId: v.string(),
  widgetType: v.string(),
  grid,
  configJson: v.string(),
  configVersion: integer,
  createdAt: instant,
  updatedAt: instant,
});

const restoreSchema = v.strictObject({
  dashboards: v.array(dashboardSchema),
  widgets: v.array(widgetSchema),
  newDashboard: v.nullable(dashboardSchema),
});

function parse<TSchema extends v.GenericSchema>(
  schema: TSchema,
  value: unknown,
): v.InferOutput<TSchema> {
  const result = v.safeParse(schema, value);
  if (!result.success) {
    throw new DataError('corrupt_data', 'Unexpected trash shape from Rust');
  }
  return result.output;
}

export function parseTrashList(value: unknown): TrashGroup[] {
  return parse(v.array(groupSchema), value);
}

export function parseTrashRestore(value: unknown): TrashRestoreResult {
  const result = parse(restoreSchema, value);
  return {
    dashboards: result.dashboards.map(toDashboard),
    widgets: result.widgets.map(toWidgetInstance),
    newDashboard: result.newDashboard === null ? null : toDashboard(result.newDashboard),
  };
}
