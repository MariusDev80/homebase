import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  ActivatedRoute,
  NavigationEnd,
  NavigationSkipped,
  Router,
  RouterLink,
} from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { filter } from 'rxjs';
import { BackupSettingsComponent } from './backup-settings.component';
import { ConfigTransferSettingsComponent } from './config-transfer-settings.component';
import { AppLauncherSettingsComponent } from './app-launcher-settings.component';
import { NetAccessSettingsComponent } from './net-access-settings.component';
import { ResourceLinksSettingsComponent } from './resource-links-settings.component';
import { TrashSettingsComponent } from './trash-settings.component';
import { SoundSettingsComponent } from './sound-settings.component';
import { SETTINGS_SECTIONS, resolveSettingsTarget } from './settings-sections';
import type { SettingsSectionId, SettingsTarget } from './settings-sections';
import { BackupStatusStore } from '../../core/backup';
import { AppLock } from '../../core/lock';
import { SPIKE_TOOLS_ENABLED, SystemService } from '../../core/system';
import { THEME_MODES, ThemeService } from '../../core/theme';
import { UserTimeZone } from '../../core/time';

const TEST_NOTIFICATION_DELAY_SECS = 10;

@Component({
  selector: 'app-settings-page',
  imports: [
    TranslocoPipe,
    RouterLink,
    BackupSettingsComponent,
    ConfigTransferSettingsComponent,
    TrashSettingsComponent,
    SoundSettingsComponent,
    NetAccessSettingsComponent,
    AppLauncherSettingsComponent,
    ResourceLinksSettingsComponent,
  ],
  templateUrl: './settings.page.html',
  styleUrl: './settings.page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SettingsPage implements OnInit {
  protected readonly theme = inject(ThemeService);
  private readonly system = inject(SystemService);
  protected readonly timeZone = inject(UserTimeZone);
  protected readonly modes = THEME_MODES;
  protected readonly timeZoneError = signal(false);
  protected readonly zones = computed(() => this.timeZone.availableTimeZones());
  protected readonly sourceKey = computed(() => {
    const source = this.timeZone.source();
    if (source === 'setting') return 'settings.timeZone.sourceSetting';
    return source === 'system'
      ? 'settings.timeZone.sourceSystem'
      : 'settings.timeZone.sourceFallback';
  });
  protected readonly spikeTools = inject(SPIKE_TOOLS_ENABLED);

  protected readonly available = this.system.isAvailable();
  protected readonly autostart = signal(false);
  protected readonly autostartBusy = signal(false);
  protected readonly error = signal(false);

  protected readonly sections = SETTINGS_SECTIONS;
  protected readonly section = signal<SettingsSectionId>('appearance');
  /** Section to announce to screen readers; null until the first change. */
  protected readonly announced = signal<SettingsSectionId | null>(null);

  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly backups = inject(BackupStatusStore);
  private readonly appLock = inject(AppLock);
  private readonly trash = viewChild(TrashSettingsComponent);
  /** Last read of the backups list: its arrival can push the blocks below it. */
  private backupsRead: Promise<void> = Promise.resolve();
  private backupsPending = false;
  private arrivals = 0;

  constructor() {
    // Same promise as the backups card: no read is added.
    this.trackBackupsRead(this.backups.load());
    // Done here rather than with the router's scrolling option.
    this.arrive(true);
    const opening = this.router.getCurrentNavigation()?.id;
    this.router.events
      .pipe(
        // NavigationSkipped: a second click on the link of the current address.
        filter((event) => event instanceof NavigationEnd || event instanceof NavigationSkipped),
        filter((event) => event.id !== opening),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.arrive(false));
  }

  protected selectSection(event: Event): void {
    const fragment = (event.target as HTMLSelectElement).value;
    // Arrow keys change the value at each press: they must not fill the history.
    void this.router.navigate([], { relativeTo: this.route, fragment, replaceUrl: true });
  }

  /** Shows the section of the current fragment, then moves the scroll and the focus. */
  private arrive(opening: boolean): void {
    const target = resolveSettingsTarget(this.route.snapshot.fragment);
    const arrival = ++this.arrivals;
    const previous = this.section();
    const changed = !opening && previous !== target.section;
    // Read before the section is hidden: the browser then takes the focus away.
    const active = this.document.activeElement;
    const inSwitcher = !!active?.closest('.settings-nav, .settings-select');
    const inHidden = changed && !!active?.closest(`[data-section="${previous}"]`);

    this.section.set(target.section);
    if (changed) {
      this.announced.set(target.section);
      if (target.section === 'data' && !this.appLock.isLocked()) this.rereadData();
    }

    afterNextRender(
      () => {
        const block = this.block(target);
        this.scrollTo(target, block);
        if (inSwitcher) return;
        const heading = block?.querySelector<HTMLElement>('h2');
        if (heading) {
          this.focus(heading);
        } else if (inHidden) {
          const title = this.host.nativeElement.querySelector<HTMLElement>('h1');
          if (title) this.focus(title);
        }
        if (target.block === 'configuration' || target.block === 'trash') {
          this.scrollAgainAfterBackups(target, arrival);
        }
      },
      { injector: this.injector },
    );
  }

  private block(target: SettingsTarget): HTMLElement | null {
    if (target.block === null) return null;
    return this.host.nativeElement.querySelector<HTMLElement>(`#${target.block}`);
  }

  /** A block alone in its section stays under the title: the page goes to the top instead. */
  private scrollTo(target: SettingsTarget, block: HTMLElement | null): void {
    if (block && target.block !== target.section) {
      block.scrollIntoView?.();
      return;
    }
    const main = this.host.nativeElement.closest('main');
    if (main) main.scrollTop = 0;
  }

  private focus(element: HTMLElement): void {
    if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '-1');
    element.focus({ preventScroll: true });
  }

  private scrollAgainAfterBackups(target: SettingsTarget, arrival: number): void {
    if (!this.backupsPending) return;
    void this.backupsRead.then(() => {
      if (arrival !== this.arrivals) return;
      afterNextRender(
        () => {
          const block = this.block(target);
          if (arrival !== this.arrivals || !block) return;
          if (block.querySelector('h2') === this.document.activeElement) {
            this.scrollTo(target, block);
          }
        },
        { injector: this.injector },
      );
    });
  }

  private rereadData(): void {
    this.trackBackupsRead(this.backups.refresh());
    // `load` is protected: this access is type-checked and leaves the shared component untouched.
    void this.trash()?.['load']();
  }

  private trackBackupsRead(read: Promise<void>): void {
    this.backupsRead = read;
    this.backupsPending = true;
    void read.then(() => {
      if (this.backupsRead === read) this.backupsPending = false;
    });
  }

  ngOnInit(): void {
    if (!this.available) {
      return;
    }
    this.system.getAutostart().then(
      (enabled) => this.autostart.set(enabled),
      () => this.error.set(true),
    );
  }

  protected selectTimeZone(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const value = select.value;
    this.timeZoneError.set(false);
    this.timeZone.setPreference(value === '' ? null : value).catch(() => {
      this.timeZoneError.set(true);
      select.value = this.timeZone.preference() ?? '';
    });
  }

  protected sendTestNotification(): void {
    this.error.set(false);
    this.system.scheduleTestNotification(TEST_NOTIFICATION_DELAY_SECS).catch(() => {
      this.error.set(true);
    });
  }

  protected toggleAutostart(event: Event): void {
    const input = event.target as HTMLInputElement;
    const enabled = input.checked;
    this.error.set(false);
    this.autostartBusy.set(true);
    this.system
      .setAutostart(enabled)
      .then(() => this.autostart.set(enabled))
      .catch(() => {
        input.checked = !enabled;
        this.error.set(true);
      })
      .finally(() => this.autostartBusy.set(false));
  }
}
