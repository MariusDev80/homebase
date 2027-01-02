import {
  DataError,
  type InstantIso,
  type SoundAlert,
  type SoundAlertKey,
  type SoundRepository,
  type SoundState,
  type SoundTestOutcome,
} from '../../data';

type Method = 'state' | 'stop' | 'setMuted' | 'setVolume' | 'test' | 'close';

/** In-memory SoundRepository: lines are added by hand, the commands follow spec 4.4. */
export class FakeSoundRepository implements SoundRepository {
  alerts: SoundAlert[] = [];
  muted = false;
  volume = 100;
  testOutcome: SoundTestOutcome = 'played';
  /** Arguments of every `setVolume` and `test` call, in order. */
  readonly volumesWritten: number[] = [];
  readonly volumesTested: number[] = [];
  nextDueAt: InstantIso | null = null;
  /** Real number of open lines when more than those read; null: the number of `alerts`. */
  total: number | null = null;
  /** Every call, in order. */
  readonly log: string[] = [];
  readonly closed: (readonly SoundAlertKey[])[] = [];
  private readonly failures = new Map<Method, unknown>();
  private readonly held = new Map<Method, Promise<void>>();

  /** The next call of `method` rejects with `error`. */
  failNext(method: Method, error: unknown = new DataError('busy', 'Busy')): void {
    this.failures.set(method, error);
  }

  /** The next call of `method` waits for the returned function. */
  hold(method: Method): () => void {
    let release!: () => void;
    this.held.set(method, new Promise<void>((resolve) => (release = resolve)));
    return () => release();
  }

  count(method: Method): number {
    return this.log.filter((entry) => entry === method).length;
  }

  async state(): Promise<SoundState> {
    // Answered with what was there when the call left.
    const answer: SoundState = {
      muted: this.muted,
      volume: this.volume,
      alerts: [...this.alerts],
      total: this.total ?? this.alerts.length,
      nextDueAt: this.nextDueAt,
    };
    await this.enter('state');
    return answer;
  }

  async stop(): Promise<void> {
    await this.enter('stop');
    this.silence();
  }

  async setMuted(muted: boolean): Promise<void> {
    await this.enter('setMuted');
    this.muted = muted;
    if (muted) this.silence();
  }

  async setVolume(volume: number): Promise<void> {
    this.volumesWritten.push(volume);
    await this.enter('setVolume');
    this.volume = volume;
  }

  async test(volume: number): Promise<SoundTestOutcome> {
    this.volumesTested.push(volume);
    const answer = this.testOutcome;
    await this.enter('test');
    return answer;
  }

  async close(items: readonly SoundAlertKey[]): Promise<number> {
    this.closed.push(items);
    await this.enter('close');
    const before = this.alerts.length;
    this.alerts = this.alerts.filter((alert) => !items.some((key) => matches(alert, key)));
    return before - this.alerts.length;
  }

  private silence(): void {
    this.alerts = this.alerts.map((alert) => ({ ...alert, leftMs: null }));
  }

  private async enter(method: Method): Promise<void> {
    this.log.push(method);
    const wait = this.held.get(method);
    this.held.delete(method);
    const failed = this.failures.has(method);
    const error = this.failures.get(method);
    this.failures.delete(method);
    await wait;
    if (failed) throw error;
  }
}

function matches(alert: SoundAlert, key: SoundAlertKey): boolean {
  if (alert.kind === 'session') return key.kind === 'session' && key.id === alert.id;
  return (
    key.kind === 'reminder' &&
    key.reminderId === alert.reminderId &&
    key.occurrenceKey === alert.occurrenceKey
  );
}
