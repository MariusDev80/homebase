import { defineWidget } from '../../core/widgets';
import {
  GOALS_CONFIG_VERSION,
  GoalsConfig,
  goalsConfigSchema,
  goalsDefaults,
} from './goals.config';

export const goalsWidget = defineWidget<GoalsConfig>({
  type: 'goals',
  titleKey: 'widgets.goals.title',
  descriptionKey: 'widgets.goals.description',
  icon: 'pi pi-bullseye',
  loadComponent: () => import('./goals.component').then((m) => m.GoalsComponent),
  loadCalendarSource: () => import('./goals.calendar-source').then((m) => m.GoalsCalendarSource),
  size: { min: { w: 3, h: 2 }, default: { w: 4, h: 4 }, max: { w: 8, h: 8 } },
  config: {
    version: GOALS_CONFIG_VERSION,
    schema: goalsConfigSchema,
    defaults: goalsDefaults,
    migrations: {},
  },
  permissions: [],
});
