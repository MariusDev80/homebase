import { defineWidget } from '../../core/widgets';
import { APPS_CONFIG_VERSION, AppsConfig, appsConfigSchema, appsDefaults } from './apps.config';

export const appsWidget = defineWidget<AppsConfig>({
  type: 'apps',
  titleKey: 'widgets.apps.title',
  descriptionKey: 'widgets.apps.description',
  icon: 'pi pi-th-large',
  loadComponent: () => import('./apps.component').then((m) => m.AppsComponent),
  size: { min: { w: 2, h: 2 }, default: { w: 3, h: 3 }, max: { w: 6, h: 8 } },
  config: {
    version: APPS_CONFIG_VERSION,
    schema: appsConfigSchema,
    defaults: appsDefaults,
    migrations: {},
  },
  permissions: ['launch-apps'],
});
