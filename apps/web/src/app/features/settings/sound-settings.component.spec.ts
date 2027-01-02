import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SOUND_REPOSITORY } from '../../data/schedule.tokens';
import { provideAppI18n } from '../../core/i18n';
import { FakeSoundRepository } from '../../core/testing/fake-sound.repository';
import { DataError, SETTINGS_REPOSITORY } from '../../data';
import { SoundStore } from '../../core/sound/sound.store';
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
    return mount();
  }

  /** The page of the same application: the store lives on. */
  async function mount() {
    const fixture = TestBed.createComponent(SoundSettingsComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const toggle = el.querySelector('[data-testid="sound-muted"]') as HTMLInputElement;
    const settle = async (): Promise<void> => {
      // A macrotask: every pending answer of the fake goes through.
      await new Promise((resolve) => setTimeout(resolve));
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const get = <T extends HTMLElement>(id: string): T =>
      el.querySelector('[data-testid="' + id + '"]') as T;
    const slider = get<HTMLInputElement>('sound-volume');
    const button = get<HTMLButtonElement>('sound-test');
    const text = (id: string): string | null => get(id)?.textContent?.trim() ?? null;
    /** A drag: moves the thumb without releasing it. */
    const drag = async (value: number): Promise<void> => {
      slider.value = String(value);
      slider.dispatchEvent(new Event('input'));
      await settle();
    };
    const release = async (): Promise<void> => {
      slider.dispatchEvent(new Event('change'));
      await settle();
    };
    const move = async (value: number): Promise<void> => {
      await drag(value);
      await release();
    };
    const click = async (detail = 1): Promise<void> => {
      button.dispatchEvent(new MouseEvent('click', { detail, bubbles: true }));
      await settle();
    };
    /** What the user sees and hears of the volume. */
    const shown = () => [
      slider.value,
      text('sound-volume-value'),
      slider.getAttribute('aria-valuetext'),
    ];
    const letGo = async (): Promise<void> => {
      slider.dispatchEvent(new Event('lostpointercapture'));
      await settle();
    };
    const destroy = (): void => fixture.destroy();
    return {
      el,
      toggle,
      settle,
      slider,
      button,
      text,
      drag,
      release,
      letGo,
      move,
      click,
      shown,
      destroy,
    };
  }

  const at = (value: number) => [String(value), value + ' %', value + ' %'];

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

  it('shows the stored volume with its label', async () => {
    const repo = new FakeSoundRepository();
    repo.volume = 70;
    const { el, slider, button, shown } = await render(repo);
    expect(shown()).toEqual(at(70));
    expect(el.querySelector('label[for="sound-volume"]')?.textContent?.trim()).toBe(
      'Volume des sonneries',
    );
    expect([slider.min, slider.max, slider.step]).toEqual(['10', '100', '10']);
    expect(slider.disabled).toBe(false);
    expect(button.disabled).toBe(false);
  });

  it('writes nothing while dragging and once on release', async () => {
    const repo = new FakeSoundRepository();
    const { drag, release, shown } = await render(repo);
    await drag(80);
    await drag(50);
    expect(shown()).toEqual(at(50));
    expect(repo.volumesWritten).toEqual([]);
    await release();
    expect(repo.volumesWritten).toEqual([50]);
    expect(shown()).toEqual(at(50));
  });

  it('writes one value at a time, then only the latest, without disabling', async () => {
    const repo = new FakeSoundRepository();
    const { slider, move, settle, shown } = await render(repo);
    const done = repo.hold('setVolume');
    await move(90);
    await move(60);
    await move(30);
    expect(repo.volumesWritten).toEqual([90]);
    expect(slider.disabled).toBe(false);
    expect(shown()).toEqual(at(30));
    done();
    await settle();
    expect(repo.volumesWritten).toEqual([90, 30]);
    expect(repo.volume).toBe(30);
    expect(shown()).toEqual(at(30));
    // The queue is free again.
    await move(40);
    expect(repo.volumesWritten).toEqual([90, 30, 40]);
  });

  it('does not move under the hand when a write ends or the state is read again', async () => {
    const repo = new FakeSoundRepository();
    const { move, drag, release, settle, shown } = await render(repo);
    const done = repo.hold('setVolume');
    await move(90);
    await drag(20);
    done();
    await settle();
    expect(shown()).toEqual(at(20));
    repo.volume = 70;
    await TestBed.inject(SoundStore).refresh();
    await settle();
    expect(shown()).toEqual(at(20));
    await release();
    expect(repo.volume).toBe(20);
  });

  it('follows a later read once the write is over', async () => {
    const repo = new FakeSoundRepository();
    const { move, settle, shown } = await render(repo);
    await move(40);
    repo.volume = 70;
    await TestBed.inject(SoundStore).refresh();
    await settle();
    expect(shown()).toEqual(at(70));
  });

  it('goes back to the stored volume and says so when the write fails', async () => {
    const repo = new FakeSoundRepository();
    repo.volume = 80;
    const { move, drag, text, shown } = await render(repo);
    repo.failNext('setVolume');
    await move(20);
    expect(shown()).toEqual(at(80));
    expect(text('sound-volume-error')).toBe('Impossible de changer le volume.');
    await drag(50);
    expect(text('sound-volume-error')).toBeNull();
  });

  it('puts the slider back when the failure comes before any rendering', async () => {
    const repo = new FakeSoundRepository();
    const { slider, settle, shown } = await render(repo);
    repo.failNext('setVolume');
    slider.value = '20';
    slider.dispatchEvent(new Event('change'));
    await settle();
    expect(shown()).toEqual(at(100));
  });

  it('reports nothing about a failed value that a newer one replaced', async () => {
    const repo = new FakeSoundRepository();
    const { move, settle, text, shown } = await render(repo);
    repo.failNext('setVolume');
    const done = repo.hold('setVolume');
    await move(20);
    await move(60);
    done();
    await settle();
    expect(text('sound-volume-error')).toBeNull();
    expect(shown()).toEqual(at(60));
    expect(repo.volume).toBe(60);
  });

  it('tests the shown volume, once for a double click, again later', async () => {
    const repo = new FakeSoundRepository();
    const { drag, click, text, el } = await render(repo);
    await drag(30);
    await click(1);
    await click(2);
    expect(repo.volumesTested).toEqual([30]);
    await click(1);
    // Keyboard activation.
    await click(0);
    expect(repo.volumesTested).toEqual([30, 30, 30]);
    expect(text('sound-test-message')).toBe('');
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(repo.volumesWritten).toEqual([]);
  });

  it.each([
    ['played', true, 'La sourdine reste active : les rappels ne sonneront pas.'],
    ['ringing', false, 'Une sonnerie est déjà en cours, à ce volume.'],
    ['ringing', true, 'Une sonnerie est déjà en cours, à ce volume.'],
  ] as const)('says what a test did (%s, muted %s)', async (outcome, muted, message) => {
    const repo = new FakeSoundRepository();
    repo.testOutcome = outcome;
    repo.muted = muted;
    const { click, text, el } = await render(repo);
    await click();
    expect(repo.volumesTested).toEqual([100]);
    expect(text('sound-test-message')).toBe(message);
    expect(el.querySelector('[data-testid="sound-test-message"]')?.getAttribute('role')).toBe(
      'status',
    );
  });

  it.each(['refused', 'failed'] as const)(
    'says that the sound cannot be played (%s)',
    async (how) => {
      const repo = new FakeSoundRepository();
      if (how === 'refused') repo.failNext('test');
      else repo.testOutcome = 'failed';
      const { click, text } = await render(repo);
      await click();
      expect(text('sound-test-error')).toBe('Impossible de jouer le son.');
    },
  );

  it.each(['test', 'slider', 'mute'] as const)(
    'erases the messages at the next gesture (%s)',
    async (gesture) => {
      const repo = new FakeSoundRepository();
      repo.testOutcome = 'failed';
      const { click, drag, toggle, settle, text } = await render(repo);
      await click();
      repo.testOutcome = 'played';
      if (gesture === 'test') await click();
      else if (gesture === 'slider') await drag(50);
      else toggle.click();
      await settle();
      expect(text('sound-test-error')).toBeNull();

      repo.testOutcome = 'ringing';
      await click();
      repo.testOutcome = 'played';
      repo.muted = false;
      if (gesture === 'test') await click();
      else if (gesture === 'slider') await drag(40);
      else toggle.click();
      await settle();
      expect(text('sound-test-message')).not.toContain('sonnerie est déjà');
    },
  );

  it('erases the mute and volume errors when testing', async () => {
    const repo = new FakeSoundRepository();
    const { click, move, toggle, settle, text } = await render(repo);
    repo.failNext('setMuted');
    toggle.click();
    await settle();
    await click();
    expect(text('sound-muted-error')).toBeNull();
    repo.failNext('setVolume');
    await move(50);
    await click();
    expect(text('sound-volume-error')).toBeNull();
  });

  it('drops the answer of a test followed by another gesture', async () => {
    const repo = new FakeSoundRepository();
    repo.testOutcome = 'ringing';
    const { click, drag, settle, text } = await render(repo);
    const done = repo.hold('test');
    await click();
    await drag(50);
    done();
    await settle();
    expect(text('sound-test-message')).toBe('');
  });

  it('disables the volume and shows no percentage without a state', async () => {
    const repo = new FakeSoundRepository();
    repo.failNext('state', new DataError('unavailable', 'no Tauri'));
    const { slider, button, text } = await render(repo);
    expect(slider.disabled).toBe(true);
    expect(button.disabled).toBe(true);
    expect(text('sound-volume-value')).toBe('');
    expect(slider.hasAttribute('aria-valuetext')).toBe(false);
  });

  it.each([
    ['change', 'lostpointercapture'],
    ['lostpointercapture', 'change'],
  ])('writes a drag once (%s then %s)', async (first, second) => {
    const repo = new FakeSoundRepository();
    const { slider, drag, settle, shown } = await render(repo);
    await drag(50);
    slider.dispatchEvent(new Event(first));
    slider.dispatchEvent(new Event(second));
    await settle();
    expect(repo.volumesWritten).toEqual([50]);
    expect(shown()).toEqual(at(50));
  });

  it('follows later reads after a drag back to the start without change', async () => {
    const repo = new FakeSoundRepository();
    repo.volume = 30;
    const { drag, letGo, settle, shown } = await render(repo);
    await drag(60);
    await drag(30);
    await letGo();
    expect(repo.volumesWritten).toEqual([]);
    repo.volume = 90;
    await TestBed.inject(SoundStore).refresh();
    await settle();
    expect(shown()).toEqual(at(90));
  });

  it('writes the refused value again when the hand comes back to it', async () => {
    const repo = new FakeSoundRepository();
    repo.volume = 80;
    const { move, drag, letGo, settle, text, shown } = await render(repo);
    repo.failNext('setVolume');
    const done = repo.hold('setVolume');
    await move(90);
    await drag(40);
    done();
    await settle();
    expect(shown()).toEqual(at(40));
    await drag(90);
    // Chrome emits no `change` here: 90 is the value of the previous one.
    await letGo();
    expect(repo.volumesWritten).toEqual([90, 90]);
    expect(repo.volume).toBe(90);
    expect(shown()).toEqual(at(90));
    expect(text('sound-volume-error')).toBeNull();
  });

  it('writes what is shown when the pointer is cancelled', async () => {
    const repo = new FakeSoundRepository();
    const { slider, drag, letGo, shown } = await render(repo);
    await drag(40);
    slider.dispatchEvent(new Event('pointercancel'));
    await letGo();
    expect(repo.volumesWritten).toEqual([40]);
    expect(repo.volume).toBe(40);
    expect(shown()).toEqual(at(40));
  });

  it('keeps the order and the latest value when the page is left and comes back', async () => {
    const repo = new FakeSoundRepository();
    const first = await render(repo);
    const done = repo.hold('setVolume');
    await first.move(60);
    await first.move(50);
    first.destroy();

    const back = await mount();
    expect(back.shown()).toEqual(at(50));
    await back.move(20);
    expect(repo.volumesWritten).toEqual([60]);
    done();
    await back.settle();
    expect(repo.volumesWritten).toEqual([60, 20]);
    expect(repo.volume).toBe(20);
    expect(back.shown()).toEqual(at(20));
  });

  it('tells the page that came back that the write failed', async () => {
    const repo = new FakeSoundRepository();
    const first = await render(repo);
    repo.failNext('setVolume');
    const done = repo.hold('setVolume');
    await first.move(60);
    first.destroy();
    const back = await mount();
    done();
    await back.settle();
    expect(back.text('sound-volume-error')).toBe('Impossible de changer le volume.');
    expect(back.shown()).toEqual(at(100));
  });

  it('drops the repetitions of a held Enter on "Tester"', async () => {
    const repo = new FakeSoundRepository();
    const { button } = await render(repo);
    const press = (repeat: boolean): boolean => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', repeat, cancelable: true });
      button.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(press(false)).toBe(false);
    expect(press(true)).toBe(true);
  });
});
