import { Injectable, inject } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { AppLauncherError, translateAppLauncherError } from '../../data/app-launchers';
import type { AppLauncher } from '../../data/app-launchers';
import { APP_LAUNCHER_REPOSITORY } from '../../data/app-launchers.tokens';
import { isTauriRuntime } from '../../tauri-runtime';
import { WidgetContext, assertWidgetPermission } from '../widgets';

type AppLauncherContext = Pick<WidgetContext, 'type' | 'permissions'>;

/**
 * Gateway of the `apps` widget (permission `launch-apps`, spec app-launchers §8.1): it lists the
 * programs and launches one by id, nothing else. Adding, confirming again, renaming and removing
 * stay in Settings (they open native Windows dialogs). Rust is the authority: it re-checks the
 * file, the window state and the pacing at every launch.
 */
@Injectable({ providedIn: 'root' })
export class AppLauncherService {
  private readonly repository = inject(APP_LAUNCHER_REPOSITORY);

  async list(ctx: AppLauncherContext): Promise<AppLauncher[]> {
    assertWidgetPermission(ctx, 'launch-apps');
    return this.repository.list();
  }

  async launch(ctx: AppLauncherContext, id: string): Promise<void> {
    assertWidgetPermission(ctx, 'launch-apps');
    if (!isTauriRuntime()) {
      throw new AppLauncherError('unavailable', 'Homebase doit être lancé via Tauri');
    }
    try {
      await invoke('app_launcher_launch', { id });
    } catch (error) {
      throw translateAppLauncherError(error);
    }
  }
}
