import type { Routes } from '@angular/router';
import { appUnlockedGuard } from '../../core/lock';
import { ResourcesPage } from './resources.page';

export const RESOURCE_ROUTES: Routes = [
  {
    path: '',
    title: 'pages.resources.title',
    component: ResourcesPage,
    // The filters live in the query string: by default Angular would change them without running
    // the guard, hence without honouring the application lock.
    runGuardsAndResolvers: 'paramsOrQueryParamsChange',
    canDeactivate: [appUnlockedGuard],
  },
];
