import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../../tauri-runtime';
import {
  AppLauncherError,
  parseAppLauncher,
  parseAppLauncherList,
  translateAppLauncherError,
  type AppLauncher,
} from '../app-launchers';
import type { IdGenerator } from '../clock';
import type { AppLauncherRepository } from '../repositories';

async function call(name: string, args?: Record<string, unknown>): Promise<unknown> {
  if (!isTauriRuntime()) {
    throw new AppLauncherError('unavailable', 'Homebase doit être lancé via Tauri');
  }
  try {
    return await invoke<unknown>(name, args);
  } catch (error) {
    throw translateAppLauncherError(error);
  }
}

/** AppLauncherRepository over the `app_launcher_*` Rust commands: no path, argument or directory is ever sent. */
export class TauriAppLauncherRepository implements AppLauncherRepository {
  constructor(private readonly newId: IdGenerator) {}

  async list(): Promise<AppLauncher[]> {
    return parseAppLauncherList(await call('app_launcher_list'));
  }

  async request(timeZone: string): Promise<AppLauncher> {
    return parseAppLauncher(await call('app_launcher_request', { id: this.newId(), timeZone }));
  }

  async reconfirm(id: string, timeZone: string): Promise<AppLauncher> {
    return parseAppLauncher(await call('app_launcher_reconfirm', { id, timeZone }));
  }

  async rename(id: string, label: string): Promise<AppLauncher> {
    return parseAppLauncher(await call('app_launcher_rename', { id, label }));
  }

  async remove(id: string): Promise<void> {
    await call('app_launcher_delete', { id });
  }
}
