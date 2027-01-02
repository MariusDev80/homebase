import type { SoundAlertKey, SoundState, SoundTestOutcome } from '../models';
import type { SoundRepository } from '../repositories';
import { invokeCommand } from './invoke-command';

/** SoundRepository over the `sound_*` Rust commands (spec reliable-reminders 4.4). */
export class TauriSoundRepository implements SoundRepository {
  state(): Promise<SoundState> {
    return invokeCommand<SoundState>('sound_state');
  }

  async stop(): Promise<void> {
    await invokeCommand<null>('sound_stop');
  }

  async setMuted(muted: boolean): Promise<void> {
    await invokeCommand<null>('sound_set_muted', { muted });
  }

  async setVolume(volume: number): Promise<void> {
    await invokeCommand<null>('sound_set_volume', { volume });
  }

  test(volume: number): Promise<SoundTestOutcome> {
    return invokeCommand<SoundTestOutcome>('sound_test', { volume });
  }

  close(items: readonly SoundAlertKey[]): Promise<number> {
    return invokeCommand<number>('sound_close', { items });
  }
}
