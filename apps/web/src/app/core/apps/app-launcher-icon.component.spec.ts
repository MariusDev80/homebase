import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TINY_PNG_BASE64 } from '../testing/fake-app-launcher.repository';
import { AppLauncherIconComponent } from './app-launcher-icon.component';

@Component({
  imports: [AppLauncherIconComponent],
  template: `<app-launcher-icon [item]="item()" />`,
})
class Host {
  readonly item = signal<{ label: string; iconPng: string | null }>({
    label: 'bloc',
    iconPng: TINY_PNG_BASE64,
  });
}

async function render() {
  const fixture = TestBed.createComponent(Host);
  const el = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  await settle();
  return { fixture, el, settle };
}

describe('AppLauncherIconComponent', () => {
  it('renders the PNG in a decorative img whose rendered src is the data URL (S10)', async () => {
    const { el } = await render();
    const img = el.querySelector('img');
    expect(img?.getAttribute('src')).toBe('data:image/png;base64,' + TINY_PNG_BASE64);
    expect(img?.getAttribute('alt')).toBe('');
    expect(img?.getAttribute('aria-hidden')).toBe('true');
    expect(el.querySelector('[data-testid="app-initial"]')).toBeNull();
  });

  it('shows the initial badge when there is no icon', async () => {
    const { fixture, el, settle } = await render();
    fixture.componentInstance.item.set({ label: 'bloc', iconPng: null });
    await settle();
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('[data-testid="app-initial"]')?.textContent?.trim()).toBe('B');
  });

  it('falls back to the badge on the error event, and tries a new icon again', async () => {
    const { fixture, el, settle } = await render();
    el.querySelector('img')?.dispatchEvent(new Event('error'));
    await settle();
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('[data-testid="app-initial"]')).not.toBeNull();
    // The same source stays refused; another icon (reconfirmation) gets its own chance.
    fixture.componentInstance.item.set({ label: 'bloc', iconPng: TINY_PNG_BASE64 });
    await settle();
    expect(el.querySelector('img')).toBeNull();
    fixture.componentInstance.item.set({ label: 'bloc', iconPng: 'iVBORw0KGgoAAAAA' });
    await settle();
    expect(el.querySelector('img')).not.toBeNull();
  });

  it('uses ? for an empty label', async () => {
    const { fixture, el, settle } = await render();
    fixture.componentInstance.item.set({ label: '', iconPng: null });
    await settle();
    expect(el.querySelector('[data-testid="app-initial"]')?.textContent?.trim()).toBe('?');
  });
});
