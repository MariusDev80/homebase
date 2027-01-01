import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SOUND_REPOSITORY } from '../../data/schedule.tokens';
import { provideAppI18n } from '../../core/i18n';
import { FakeSoundRepository } from '../../core/testing/fake-sound.repository';
import { SETTINGS_REPOSITORY } from '../../data';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { SoundSettingsComponent } from './sound-settings.component';

describe('SoundSettingsComponent', () => {
  async function render(repo: FakeSoundRepository) {
    TestBed.configureTestingModule({
      providers: [
        provideAppI18n(),
        { provide: SOUND_REPOSITORY, useValue: repo },
        { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const fixture = TestBed.createComponent(SoundSettingsComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const toggle = el.querySelector('[data-testid="sound-muted"]') as HTMLInputElement;
    const settle = async (): Promise<void> => {
      await new Promise((resolve) => queueMicrotask(() => resolve(undefined)));
      await fixture.whenStable();
      fixture.detectChanges();
    };
    return { el, toggle, settle };
  }

  it('shows and changes the mute', async () => {
    const repo = new FakeSoundRepository();
    repo.muted = true;
    const { el, toggle, settle } = await render(repo);
    expect(toggle.disabled).toBe(false);
    expect(toggle.checked).toBe(true);
    toggle.click();
    await settle();
    expect(repo.muted).toBe(false);
    expect(toggle.checked).toBe(false);
    expect(el.querySelector('[data-testid="sound-muted-error"]')).toBeNull();
  });

  it('puts the switch back and says so on failure', async () => {
    const repo = new FakeSoundRepository();
    const { el, toggle, settle } = await render(repo);
    repo.failNext('setMuted');
    toggle.click();
    await settle();
    expect(toggle.checked).toBe(false);
    expect(el.querySelector('[data-testid="sound-muted-error"]')?.textContent?.trim()).toBe(
      'Impossible de changer la sourdine.',
    );
  });

  it('stays disabled when the state cannot be read', async () => {
    const repo = new FakeSoundRepository();
    repo.failNext('state');
    const { toggle } = await render(repo);
    expect(toggle.disabled).toBe(true);
  });
});
