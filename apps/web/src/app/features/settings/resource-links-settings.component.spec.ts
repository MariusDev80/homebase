import { ApplicationInitStatus } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideAppI18n } from '../../core/i18n';
import { LinkTrust } from '../../core/resources/link-trust';
import { FakeResourceLinkRepository } from '../../core/testing/fake-resource-link.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { SETTINGS_REPOSITORY } from '../../data';
import { DataError } from '../../data/data-error';
import { RESOURCE_LINK_REPOSITORY } from '../../data/resources.tokens';
import { ResourceLinksSettingsComponent } from './resource-links-settings.component';

describe('ResourceLinksSettingsComponent', () => {
  let repo: FakeResourceLinkRepository;
  let fixture: ComponentFixture<ResourceLinksSettingsComponent>;

  beforeEach(() => {
    repo = new FakeResourceLinkRepository();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      providers: [
        provideAppI18n(),
        { provide: RESOURCE_LINK_REPOSITORY, useValue: repo },
        { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
      ],
    });
  });

  async function settle(): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
  }

  async function render(): Promise<HTMLElement> {
    await TestBed.inject(ApplicationInitStatus).donePromise;
    fixture = TestBed.createComponent(ResourceLinksSettingsComponent);
    document.body.appendChild(fixture.nativeElement);
    await settle();
    return fixture.nativeElement as HTMLElement;
  }

  afterEach(() => (fixture.nativeElement as HTMLElement).remove());

  const rows = (el: HTMLElement) => el.querySelectorAll('[data-testid="resource-link-row"]');

  it('lists the choices without any clickable link', async () => {
    await repo.set('https://a.example/x', 'trusted');
    await repo.set('https://b.example:8443/', 'blocked');
    const el = await render();
    expect(rows(el)).toHaveLength(2);
    expect(rows(el)[0]!.textContent).toContain('a.example');
    expect(rows(el)[0]!.textContent).toContain('https://a.example/x');
    expect(rows(el)[0]!.textContent).toContain('De confiance');
    expect(rows(el)[1]!.textContent).toContain('b.example:8443');
    expect(rows(el)[1]!.textContent).toContain('Bloqué');
    expect(el.querySelector('a')).toBeNull();
    expect(el.textContent).toContain('que les liens des articles');
  });

  it('forgets a choice: the next lookup asks again', async () => {
    await repo.set('https://a.example/', 'trusted');
    await repo.set('https://b.example/', 'blocked');
    const el = await render();
    const trust = TestBed.inject(LinkTrust);
    await expect(trust.lookup('https://a.example/')).resolves.toBe('trusted');
    el.querySelector<HTMLButtonElement>('[data-testid="resource-link-forget"]')!.click();
    await settle();
    expect(rows(el)).toHaveLength(1);
    await expect(trust.lookup('https://a.example/')).resolves.toBe('ask');
    expect(document.activeElement).toBe(el.querySelector('[data-testid="resource-link-forget"]'));
    el.querySelector<HTMLButtonElement>('[data-testid="resource-link-forget"]')!.click();
    await settle();
    expect(el.querySelector('[data-testid="resource-links-empty"]')).not.toBeNull();
    expect(document.activeElement).toBe(el.querySelector('#resource-links-heading'));
  });

  it('keeps the row and says so when forgetting fails', async () => {
    await repo.set('https://a.example/', 'trusted');
    const el = await render();
    repo.failNext(new DataError('unavailable', 'no'));
    el.querySelector<HTMLButtonElement>('[data-testid="resource-link-forget"]')!.click();
    await settle();
    expect(rows(el)).toHaveLength(1);
    expect(el.querySelector('[data-testid="resource-links-forget-error"]')).not.toBeNull();
  });

  it('shows the empty state', async () => {
    const el = await render();
    expect(el.querySelector('[data-testid="resource-links-empty"]')).not.toBeNull();
  });

  it('shows the read error and retries', async () => {
    await repo.set('https://a.example/', 'trusted');
    repo.failNext(new DataError('storage', 'no'));
    const el = await render();
    const error = el.querySelector('[data-testid="resource-links-load-error"]')!;
    expect(error).not.toBeNull();
    expect(el.querySelector('[data-testid="resource-links-empty"]')).toBeNull();
    error.querySelector('button')!.click();
    await settle();
    expect(rows(el)).toHaveLength(1);
  });
});
