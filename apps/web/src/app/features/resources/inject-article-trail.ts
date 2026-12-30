import { Location } from '@angular/common';
import { inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationSkipped, Router } from '@angular/router';
import { filter, map } from 'rxjs';
import { trailOfState } from './article-trail';

/**
 * Trail of the current history entry. Read again after every navigation, including those the router
 * skips because the address did not change: two entries of one article can carry different trails.
 */
export function injectArticleTrail(): Signal<readonly string[]> {
  const location = inject(Location);
  const read = () => trailOfState(location.getState());
  const trail = inject(Router).events.pipe(
    filter((event) => event instanceof NavigationEnd || event instanceof NavigationSkipped),
    map(read),
  );
  return toSignal(trail, { initialValue: read() });
}
