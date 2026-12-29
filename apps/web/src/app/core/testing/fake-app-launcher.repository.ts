import { AppLauncherError } from '../../data/app-launchers';
import type { AppLauncher } from '../../data/app-launchers';
import type { AppLauncherRepository } from '../../data/repositories';

/** PNG 1 x 1 (base64, 68 bytes): the reference icon of the specs. */
export const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** Deterministic lowercase UUID for the n-th fake program. */
export function fakeAppId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

/** In-memory AppLauncherRepository with deterministic ids and a fixed consent instant (specs only). */
export class FakeAppLauncherRepository implements AppLauncherRepository {
  apps: AppLauncher[] = [];
  /** Method names of every call, in order, with their arguments. */
  readonly calls: { readonly method: string; readonly args: readonly unknown[] }[] = [];
  /** Rejects the next call with this error, then clears itself. */
  nextFailure: AppLauncherError | null = null;
  /** When set, `request` and `reconfirm` wait for it first: simulates the open native dialog. */
  dialog: Promise<void> | null = null;
  /** When set, `rename` waits for it first. */
  renameGate: Promise<void> | null = null;
  private counter = 0;

  constructor(private readonly now = '2026-12-10T10:00:00.000Z') {}

  seed(app: Partial<AppLauncher> = {}): AppLauncher {
    const n = ++this.counter;
    const created: AppLauncher = {
      id: fakeAppId(n),
      label: `App ${n}`,
      path: `C:\\Program Files\\App${n}\\app${n}.exe`,
      fileName: `app${n}.exe`,
      status: 'ready',
      iconPng: null,
      consentedAt: this.now,
      createdAt: this.now,
      updatedAt: this.now,
      ...app,
    };
    this.apps.push(created);
    return created;
  }

  async list(): Promise<AppLauncher[]> {
    this.record('list');
    this.failIfAsked();
    return [...this.apps];
  }

  async request(timeZone: string): Promise<AppLauncher> {
    this.record('request', timeZone);
    this.failIfAsked();
    await this.dialog;
    return this.seed();
  }

  async reconfirm(id: string, timeZone: string): Promise<AppLauncher> {
    this.record('reconfirm', id, timeZone);
    this.failIfAsked();
    await this.dialog;
    const index = this.indexOf(id);
    this.apps[index] = { ...this.apps[index], status: 'ready' };
    return this.apps[index];
  }

  async rename(id: string, label: string): Promise<AppLauncher> {
    this.record('rename', id, label);
    this.failIfAsked();
    await this.renameGate;
    const index = this.indexOf(id);
    this.apps[index] = { ...this.apps[index], label };
    return this.apps[index];
  }

  async remove(id: string): Promise<void> {
    this.record('remove', id);
    this.failIfAsked();
    this.apps = this.apps.filter((app) => app.id !== id);
  }

  private record(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args });
  }

  private failIfAsked(): void {
    const failure = this.nextFailure;
    if (failure !== null) {
      this.nextFailure = null;
      throw failure;
    }
  }

  private indexOf(id: string): number {
    const index = this.apps.findIndex((app) => app.id === id);
    if (index < 0) throw new AppLauncherError('not_found', 'No such program');
    return index;
  }
}
