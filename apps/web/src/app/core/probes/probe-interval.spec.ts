import { TestBed } from '@angular/core/testing';
import { JsonValue, SETTINGS_REPOSITORY } from '../../data';
import { FakeSettingsRepository } from '../testing/fake-settings.repository';
import {
  PROBE_INTERVAL_DEFAULT,
  PROBE_INTERVAL_MINUTES,
  PROBE_INTERVAL_SETTING_KEY,
  ProbeIntervalSetting,
} from './probe-interval';

describe('ProbeIntervalSetting', () => {
  let repo: FakeSettingsRepository;

  function create(): ProbeIntervalSetting {
    TestBed.configureTestingModule({
      providers: [{ provide: SETTINGS_REPOSITORY, useValue: repo }],
    });
    return TestBed.inject(ProbeIntervalSetting);
  }

  beforeEach(() => {
    repo = new FakeSettingsRepository();
  });

  it('offers 1, 2, 5 and 15 minutes, 2 by default', () => {
    expect([...PROBE_INTERVAL_MINUTES]).toEqual([1, 2, 5, 15]);
    expect(PROBE_INTERVAL_DEFAULT).toBe(2);
    expect(PROBE_INTERVAL_SETTING_KEY).toBe('net.probe-interval-minutes');
  });

  it('is 2 before and after reading an absent value', async () => {
    const setting = create();
    expect(setting.minutes()).toBe(2);
    await setting.load();
    expect(setting.minutes()).toBe(2);
  });

  it('reads a stored value of the list', async () => {
    repo.values.set(PROBE_INTERVAL_SETTING_KEY, 5);
    const setting = create();
    await setting.load();
    expect(setting.minutes()).toBe(5);
  });

  it.each<[string, JsonValue]>([
    ['3', 3],
    ['"2"', '2'],
    ['null', null],
    ['an object', {}],
  ])('reads %s as the default', async (_label, value) => {
    repo.values.set(PROBE_INTERVAL_SETTING_KEY, value);
    const setting = create();
    await setting.load();
    expect(setting.minutes()).toBe(2);
  });

  it('falls back to the default without rejecting when the read fails', async () => {
    repo.failGet = true;
    const setting = create();
    await expect(setting.load()).resolves.toBeUndefined();
    expect(setting.minutes()).toBe(2);
  });

  it('reads only once when load is called twice', async () => {
    const setting = create();
    const get = vi.spyOn(repo, 'get');
    await Promise.all([setting.load(), setting.load()]);
    await setting.load();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('writes the value under its key and updates the signal', async () => {
    const setting = create();
    await setting.set(15);
    expect(repo.values.get(PROBE_INTERVAL_SETTING_KEY)).toBe(15);
    expect(setting.minutes()).toBe(15);
  });

  it('a late read does not overwrite a value written meanwhile', async () => {
    repo.values.set(PROBE_INTERVAL_SETTING_KEY, 1);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const original = repo.get.bind(repo);
    repo.get = async (key) => {
      await gate;
      return original(key);
    };
    const setting = create();
    const loading = setting.load();
    const writing = setting.set(15);
    release();
    await Promise.all([loading, writing]);
    expect(setting.minutes()).toBe(15);
    expect(repo.values.get(PROBE_INTERVAL_SETTING_KEY)).toBe(15);
  });

  it('rejects a value outside the list without writing', async () => {
    const setting = create();
    const set = vi.spyOn(repo, 'set');
    await expect(setting.set(3 as never)).rejects.toBeInstanceOf(TypeError);
    expect(set).not.toHaveBeenCalled();
    expect(setting.minutes()).toBe(2);
  });

  it('keeps the signal and propagates the error when the write fails', async () => {
    repo.values.set(PROBE_INTERVAL_SETTING_KEY, 5);
    const setting = create();
    await setting.load();
    repo.failSet = true;
    await expect(setting.set(1)).rejects.toThrow('set failed');
    expect(setting.minutes()).toBe(5);
  });
});
