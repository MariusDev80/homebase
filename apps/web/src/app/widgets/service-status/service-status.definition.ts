import { defineWidget } from '../../core/widgets';
import {
  SERVICE_STATUS_CONFIG_VERSION,
  ServiceStatusConfig,
  serviceStatusConfigSchema,
  serviceStatusDefaults,
} from './service-status.config';

export const serviceStatusWidget = defineWidget<ServiceStatusConfig>({
  type: 'service-status',
  titleKey: 'widgets.serviceStatus.title',
  descriptionKey: 'widgets.serviceStatus.description',
  icon: 'pi pi-server',
  loadComponent: () => import('./service-status.component').then((m) => m.ServiceStatusComponent),
  size: { min: { w: 2, h: 2 }, default: { w: 3, h: 3 }, max: { w: 6, h: 8 } },
  config: {
    version: SERVICE_STATUS_CONFIG_VERSION,
    schema: serviceStatusConfigSchema,
    defaults: serviceStatusDefaults,
    migrations: {},
  },
  // No 'open-url': the link to Settings is an internal route.
  permissions: ['network'],
});
