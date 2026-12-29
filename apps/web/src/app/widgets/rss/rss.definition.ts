import { defineWidget } from '../../core/widgets';
import { RSS_CONFIG_VERSION, rssConfigSchema, rssDefaults } from './rss.config';
import type { RssConfig } from './rss.config';

export const rssWidget = defineWidget<RssConfig>({
  type: 'rss',
  titleKey: 'widgets.rss.title',
  descriptionKey: 'widgets.rss.description',
  icon: 'pi pi-megaphone',
  loadComponent: () => import('./rss.component').then((m) => m.RssComponent),
  size: { min: { w: 2, h: 2 }, default: { w: 4, h: 4 }, max: { w: 8, h: 8 } },
  config: {
    version: RSS_CONFIG_VERSION,
    schema: rssConfigSchema,
    defaults: rssDefaults,
    migrations: {},
  },
  permissions: ['network', 'open-url'],
});
