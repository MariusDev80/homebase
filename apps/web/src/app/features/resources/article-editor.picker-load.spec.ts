import { ApplicationInitStatus, ɵDEFER_BLOCK_DEPENDENCY_INTERCEPTOR } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { SETTINGS_REPOSITORY } from '../../data';
import { RESOURCE_REPOSITORY } from '../../data/resources.tokens';
import { provideAppI18n } from '../../core/i18n';
import {
  FakeResourceRepository,
  fakeResourceId,
} from '../../core/testing/fake-resource.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { SYSTEM_TIME_ZONE_READER } from '../../core/time';
import { RESOURCE_ROUTES } from './resources.routes';

const A = fakeResourceId(101);

// Its own file: Angular remembers a failed @defer block for the rest of the run.
describe('article editor: picker that fails to load', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('says so, and tries again', async () => {
    const repository = new FakeResourceRepository();
    await repository.createArticle({ id: A, title: 'Alpha', categoryId: null });
    await repository.createArticle({ id: fakeResourceId(102), title: 'B', categoryId: null });
    let loads = 0;
    TestBed.configureTestingModule({
      providers: [
        provideAppI18n(),
        provideRouter([{ path: 'resources', children: RESOURCE_ROUTES }]),
        { provide: RESOURCE_REPOSITORY, useValue: repository },
        { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
        { provide: SYSTEM_TIME_ZONE_READER, useValue: () => 'Europe/Paris' },
        {
          provide: ɵDEFER_BLOCK_DEPENDENCY_INTERCEPTOR,
          useValue: {
            intercept: (load: (() => Promise<unknown>[]) | null) => () =>
              ++loads === 1 ? [Promise.reject(new Error('chunk'))] : load!(),
          },
        },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const harness = await RouterTestingHarness.create(`/resources/${A}/edit`);
    document.body.appendChild(harness.fixture.nativeElement as HTMLElement);
    const flush = async () => {
      for (let i = 0; i < 6; i++) {
        harness.detectChanges();
        await new Promise((resolve) => setTimeout(resolve));
        await harness.fixture.whenStable();
      }
    };
    const find = (testId: string) =>
      document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    await flush();

    find('insert-article-link')!.click();
    await flush();
    expect(find('picker-load-error')?.textContent).toContain("n'a pas pu s'ouvrir");

    find('picker-load-retry')!.click();
    await flush();
    expect(find('picker-load-error')).toBeNull();
    expect(find('article-picker-search')).not.toBeNull();
  });
});
