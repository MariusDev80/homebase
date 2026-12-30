import type { Routes } from '@angular/router';
import { appUnlockedGuard } from '../../core/lock';
import { ArticleEditorPage } from './article-editor.page';
import { ArticleNewPage } from './article-new.page';
import { articleSavedGuard } from './article-saved.guard';
import { ArticlePage } from './article.page';
import { ResourcesPage } from './resources.page';

export const RESOURCE_ROUTES: Routes = [
  {
    path: '',
    title: 'pages.resources.title',
    component: ResourcesPage,
    // The filters live in the query string: by default Angular would change them without running
    // the guard, hence without honouring the application lock. Same for the other routes.
    runGuardsAndResolvers: 'paramsOrQueryParamsChange',
    canDeactivate: [appUnlockedGuard],
  },
  {
    path: 'new',
    title: 'pages.resources.new',
    component: ArticleNewPage,
    runGuardsAndResolvers: 'paramsOrQueryParamsChange',
    canDeactivate: [appUnlockedGuard],
  },
  {
    path: ':id',
    title: 'pages.resources.title',
    component: ArticlePage,
    runGuardsAndResolvers: 'paramsOrQueryParamsChange',
    canDeactivate: [appUnlockedGuard],
  },
  {
    path: ':id/edit',
    title: 'pages.resources.edit',
    component: ArticleEditorPage,
    runGuardsAndResolvers: 'paramsOrQueryParamsChange',
    canDeactivate: [appUnlockedGuard, articleSavedGuard],
  },
];
