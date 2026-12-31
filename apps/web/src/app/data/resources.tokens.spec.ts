import {
  ɵINJECTOR_SCOPE as INJECTOR_SCOPE,
  EnvironmentInjector,
  createEnvironmentInjector,
} from '@angular/core';
import { readFileSync } from 'node:fs';
import { RESOURCE_LINK_REPOSITORY, RESOURCE_REPOSITORY } from './resources.tokens';
import { TauriResourceLinkRepository } from './tauri/tauri-resource-link.repository';
import { TauriResourceRepository } from './tauri/tauri-resource.repository';

// No TestBed: this spec also runs in the node environment of `test:data`.
describe('resource tokens (CA-R4-4)', () => {
  it('provide the Tauri adapters without any registration', () => {
    const injector = createEnvironmentInjector(
      [{ provide: INJECTOR_SCOPE, useValue: 'root' }],
      // Root-less parent; INJECTOR_SCOPE makes it resolve `providedIn: 'root'` tokens.
      undefined as unknown as EnvironmentInjector,
    );
    expect(injector.get(RESOURCE_REPOSITORY)).toBeInstanceOf(TauriResourceRepository);
    expect(injector.get(RESOURCE_LINK_REPOSITORY)).toBeInstanceOf(TauriResourceLinkRepository);
  });

  it('are not re-exported by the data barrel, nor registered by the data providers', () => {
    for (const file of ['./index.ts', './data.providers.ts']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source, file).not.toMatch(/resource/i);
    }
  });
});
