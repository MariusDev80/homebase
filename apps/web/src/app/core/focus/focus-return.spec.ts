import { EnvironmentInjector, Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { focusByKey } from './focus-return';

describe('focusByKey', () => {
  function setup(): { host: HTMLElement; injector: Injector } {
    const host = document.createElement('div');
    host.tabIndex = -1;
    host.innerHTML =
      '<button data-focus-key="a">a</button><button data-focus-key="settings">s</button>';
    document.body.appendChild(host);
    return { host, injector: TestBed.inject(EnvironmentInjector) };
  }
  afterEach(() => document.body.replaceChildren());

  it('focuses the first key found, else the host', () => {
    const { host, injector } = setup();
    focusByKey(host, injector, 'missing', 'a', 'settings');
    TestBed.tick();
    expect(document.activeElement).toBe(host.querySelector('[data-focus-key="a"]'));
    focusByKey(host, injector, 'missing', null);
    TestBed.tick();
    expect(document.activeElement).toBe(host);
  });
});
