import { NetAccessError } from '../../data/net-access';
import type { NetSettings, NetTarget, NetTargetInput, NetTargetScope } from '../../data/net-access';
import type { NetAccessRepository } from '../../data/repositories';

const PRIVATE_IPV4 = /^(10|127)\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./;

/** In-memory NetAccessRepository with deterministic ids and a fixed consent instant (specs only). */
export class FakeNetAccessRepository implements NetAccessRepository {
  targets: NetTarget[] = [];
  /** Method names of every call, in order, with their arguments. */
  readonly calls: { readonly method: string; readonly args: readonly unknown[] }[] = [];
  /** Rejects the next call with this error, then clears itself. */
  nextFailure: NetAccessError | null = null;
  /** When set, `request` and `update` wait for it first: simulates the open native dialog. */
  dialog: Promise<void> | null = null;
  /** When set, `remove` waits for it first. */
  removeGate: Promise<void> | null = null;
  settings: NetSettings = { feedIntervalMinutes: 30 };
  /** When set, `setSettings` waits for it first. */
  settingsGate: Promise<void> | null = null;
  private counter = 0;

  constructor(private readonly now = '2026-12-10T10:00:00.000Z') {}

  seed(target: Partial<NetTarget> & Pick<NetTarget, 'kind'>): NetTarget {
    const created: NetTarget = {
      id: `net-${++this.counter}`,
      scope: 'public',
      label: 'Target',
      url: null,
      host: 'example.com',
      port: null,
      consentedAt: this.now,
      createdAt: this.now,
      updatedAt: this.now,
      ...target,
    };
    this.targets.push(created);
    return created;
  }

  async list(): Promise<NetTarget[]> {
    this.record('list');
    this.failIfAsked();
    return [...this.targets];
  }

  async request(input: NetTargetInput): Promise<NetTarget> {
    this.record('request', input);
    this.failIfAsked();
    await this.dialog;
    const target = { ...this.build(input, `net-${++this.counter}`), createdAt: this.now };
    this.targets.push(target);
    return target;
  }

  async update(id: string, input: NetTargetInput): Promise<NetTarget> {
    this.record('update', id, input);
    this.failIfAsked();
    await this.dialog;
    const index = this.indexOf(id);
    const next = { ...this.build(input, id), createdAt: this.targets[index].createdAt };
    this.targets[index] = next;
    return next;
  }

  async rename(id: string, label: string): Promise<NetTarget> {
    this.record('rename', id, label);
    this.failIfAsked();
    const index = this.indexOf(id);
    this.targets[index] = { ...this.targets[index], label };
    return this.targets[index];
  }

  async remove(id: string): Promise<void> {
    this.record('remove', id);
    this.failIfAsked();
    await this.removeGate;
    this.targets = this.targets.filter((target) => target.id !== id);
  }

  async getSettings(): Promise<NetSettings> {
    this.record('getSettings');
    this.failIfAsked();
    return this.settings;
  }

  async setSettings(settings: NetSettings): Promise<NetSettings> {
    this.record('setSettings', settings);
    this.failIfAsked();
    await this.settingsGate;
    if (![15, 30, 60, 120].includes(settings.feedIntervalMinutes)) {
      throw new NetAccessError('invalid_input', 'Value refused', { field: 'feedIntervalMinutes' });
    }
    this.settings = settings;
    return settings;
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
    const index = this.targets.findIndex((target) => target.id === id);
    if (index < 0) throw new NetAccessError('not_found', 'No such target');
    return index;
  }

  private build(input: NetTargetInput, id: string): NetTarget {
    const hostOf = (url: string): string => new URL(url).hostname.replace(/^\[|\]$/g, '');
    const isUrl = input.kind === 'feed' || input.kind === 'http_probe';
    const host = isUrl ? hostOf(input.url) : input.host;
    const scope: NetTargetScope = PRIVATE_IPV4.test(host) ? 'lan' : 'public';
    return {
      id,
      kind: input.kind,
      scope,
      label: input.label ?? host,
      url: isUrl ? input.url : null,
      host,
      port: isUrl ? null : input.port,
      consentedAt: this.now,
      createdAt: this.now,
      updatedAt: this.now,
    };
  }
}
