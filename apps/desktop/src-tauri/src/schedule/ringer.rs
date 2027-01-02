//! The ring of the reminders, habits, timers, alarms and pomodoro phases (specs timers-ringing
//! T-D1 and reliable-reminders): Homebase plays it itself, so that it does not depend on the
//! Windows notifications. The sound is generated in memory: no
//! file, name or path ever comes from an input. The scheduler only knows the [`Ringer`] trait.
//!
//! The only file of the module with `unsafe` (see `play`).

use super::volume::Volume;
use std::sync::{Mutex, OnceLock, PoisonError};
use tauri::{AppHandle, Manager, Runtime, UserAttentionType};

/// Starts and stops the looping ring. All are safe to repeat and never fail for the caller:
/// `start` only says whether the sound plays. Only `ring::Ring` calls them, under its own mutex.
pub trait Ringer: Send + Sync {
    /// At the current volume.
    fn start(&self) -> bool;
    fn stop(&self);
    /// Volume of the next sounds. If `playing`, the loop in progress goes on at this level.
    fn set_volume(&self, _volume: Volume, _playing: bool) {}
    /// Plays the ring once, without loop or request for attention, and leaves the current volume
    /// as it is.
    fn play_once(&self, _volume: Volume) -> bool {
        true
    }
}

const SAMPLE_RATE: u32 = 44_100;
/// One loop: two notes, then silence.
const LOOP_SAMPLES: u32 = SAMPLE_RATE * 2;
const HEADER_BYTES: u32 = 44;

/// One image per volume level, built on first use, then never changed nor dropped: `PlaySoundW`
/// reads it while it plays.
static CHIMES: [OnceLock<Vec<u8>>; 10] = [const { OnceLock::new() }; 10];

fn chime(volume: Volume) -> &'static [u8] {
    CHIMES[usize::from(volume.value() / 10 - 1)].get_or_init(|| chime_wav(volume.gain()))
}

/// `(start, frequency)` of the two notes, in seconds and hertz.
const NOTES: [(f64, f64); 2] = [(0.0, 880.0), (0.35, 659.25)];
/// Both notes have faded out here.
const NOTES_END: f64 = 1.3;

fn chime_sample(t: f64) -> f64 {
    NOTES
        .iter()
        .filter(|(start, _)| t >= *start && t < NOTES_END)
        .map(|&(start, frequency)| {
            let age = t - start;
            // Short attack and release ramps: no click, neither inside nor at the loop point.
            let attack = (age / 0.01).min(1.0);
            let release = ((NOTES_END - t) / 0.1).min(1.0);
            let envelope = attack * release * (-age / 0.3).exp();
            0.4 * envelope * (std::f64::consts::TAU * frequency * age).sin()
        })
        .sum()
}

/// A mono 16-bit PCM WAV file held in memory, its amplitude multiplied by `gain` (at most 1).
fn chime_wav(gain: f64) -> Vec<u8> {
    let data_bytes = LOOP_SAMPLES * 2;
    let mut wav = Vec::with_capacity((HEADER_BYTES + data_bytes) as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(HEADER_BYTES - 8 + data_bytes).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16_u32.to_le_bytes()); // size of the format chunk
    wav.extend_from_slice(&1_u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&1_u16.to_le_bytes()); // mono
    wav.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    wav.extend_from_slice(&(SAMPLE_RATE * 2).to_le_bytes()); // bytes per second
    wav.extend_from_slice(&2_u16.to_le_bytes()); // bytes per frame
    wav.extend_from_slice(&16_u16.to_le_bytes()); // bits per sample
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());
    for i in 0..LOOP_SAMPLES {
        let value = chime_sample(f64::from(i) / f64::from(SAMPLE_RATE)) * gain;
        // In range: the two notes add up to at most 0.8.
        let sample = (value * f64::from(i16::MAX)).round() as i16;
        wav.extend_from_slice(&sample.to_le_bytes());
    }
    wav
}

/// Flags of a sound held in memory: with `SND_MEMORY` the pointer is the address of a WAV image,
/// not a string.
#[cfg(windows)]
fn sound_flags(looped: bool) -> windows_sys::Win32::Media::Audio::SND_FLAGS {
    use windows_sys::Win32::Media::Audio::{SND_ASYNC, SND_LOOP, SND_MEMORY, SND_NODEFAULT};
    let once = SND_MEMORY | SND_ASYNC | SND_NODEFAULT;
    if looped {
        once | SND_LOOP
    } else {
        once
    }
}

/// Plays `wav`, once or until the next call; `None` stops what plays. `false` if Windows refused.
#[cfg(windows)]
#[allow(unsafe_code)]
fn play(wav: Option<&'static [u8]>, looped: bool) -> bool {
    use windows_sys::Win32::Media::Audio::PlaySoundW;
    let (sound, flags) = match wav {
        Some(bytes) => (bytes.as_ptr().cast::<u16>(), sound_flags(looped)),
        None => (std::ptr::null(), 0),
    };
    // SAFETY: `sound` is null or points to a complete WAV image (its header gives its length)
    // borrowed for `'static`, so it stays valid and unchanged while Windows plays it
    // asynchronously; the module handle is null as SND_RESOURCE is not used.
    unsafe { PlaySoundW(sound, std::ptr::null_mut(), flags) != 0 }
}

#[cfg(not(windows))]
fn play(_wav: Option<&'static [u8]>, _looped: bool) -> bool {
    true
}

/// What plays, and at which level: [`SystemRinger`] without its window, so that a test can give
/// it another `output` than [`play`].
struct Player {
    volume: Mutex<Volume>,
    output: fn(Option<&'static [u8]>, bool) -> bool,
}

impl Player {
    fn new(output: fn(Option<&'static [u8]>, bool) -> bool) -> Self {
        Self {
            volume: Mutex::new(Volume::DEFAULT),
            output,
        }
    }

    fn start(&self) -> bool {
        let volume = *self.volume.lock().unwrap_or_else(PoisonError::into_inner);
        let playing = (self.output)(Some(chime(volume)), true);
        if !playing {
            eprintln!("schedule: playing the ring failed");
        }
        playing
    }

    fn stop(&self) {
        // Windows also reports a failure when nothing was playing: nothing to log.
        (self.output)(None, false);
    }

    fn set_volume(&self, volume: Volume, playing: bool) {
        *self.volume.lock().unwrap_or_else(PoisonError::into_inner) = volume;
        if playing {
            // The ring had started: a failure here only leaves a line in the log.
            self.start();
        }
    }

    fn play_once(&self, volume: Volume) -> bool {
        let playing = (self.output)(Some(chime(volume)), false);
        if !playing {
            eprintln!("schedule: playing the ring failed");
        }
        playing
    }
}

/// Plays the ring and asks for the user's attention on the taskbar; the window is neither shown
/// nor focused.
pub struct SystemRinger<R: Runtime> {
    app: AppHandle<R>,
    player: Player,
}

impl<R: Runtime> SystemRinger<R> {
    pub fn new(app: AppHandle<R>) -> Self {
        Self {
            app,
            player: Player::new(play),
        }
    }
}

impl<R: Runtime> Ringer for SystemRinger<R> {
    fn start(&self) -> bool {
        let playing = self.player.start();
        if let Some(window) = self.app.get_webview_window("main") {
            if window
                .request_user_attention(Some(UserAttentionType::Informational))
                .is_err()
            {
                eprintln!("schedule: requesting attention failed");
            }
        }
        playing
    }

    fn stop(&self) {
        self.player.stop();
    }

    fn set_volume(&self, volume: Volume, playing: bool) {
        self.player.set_volume(volume, playing);
    }

    fn play_once(&self, volume: Volume) -> bool {
        self.player.play_once(volume)
    }
}

/// Test double: never makes a sound, counts the calls.
#[cfg(test)]
pub struct RecordingRinger {
    starts: std::sync::atomic::AtomicUsize,
    stops: std::sync::atomic::AtomicUsize,
    playing: std::sync::atomic::AtomicBool,
    failing: std::sync::atomic::AtomicBool,
    volume: Mutex<Volume>,
    /// The level of each start.
    start_volumes: Mutex<Vec<u8>>,
    volume_calls: Mutex<Vec<(u8, bool)>>,
    once: Mutex<Vec<u8>>,
    /// A one-shot plays: until a stop or the next start.
    playing_once: std::sync::atomic::AtomicBool,
}

#[cfg(test)]
impl Default for RecordingRinger {
    fn default() -> Self {
        Self {
            starts: Default::default(),
            stops: Default::default(),
            playing: Default::default(),
            failing: Default::default(),
            volume: Mutex::new(Volume::DEFAULT),
            start_volumes: Default::default(),
            volume_calls: Default::default(),
            once: Default::default(),
            playing_once: Default::default(),
        }
    }
}

#[cfg(test)]
impl RecordingRinger {
    /// Makes the next starts fail, as a refused `PlaySoundW` does.
    pub fn set_failing(&self, failing: bool) {
        self.failing
            .store(failing, std::sync::atomic::Ordering::SeqCst);
    }

    pub fn starts(&self) -> usize {
        self.starts.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn stops(&self) -> usize {
        self.stops.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn is_playing(&self) -> bool {
        self.playing.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn volume(&self) -> u8 {
        self.volume.lock().expect("volume").value()
    }

    pub fn start_volumes(&self) -> Vec<u8> {
        self.start_volumes.lock().expect("starts").clone()
    }

    /// The `(volume, playing)` of each `set_volume`.
    pub fn volume_calls(&self) -> Vec<(u8, bool)> {
        self.volume_calls.lock().expect("calls").clone()
    }

    /// The level of each one-shot.
    pub fn once(&self) -> Vec<u8> {
        self.once.lock().expect("once").clone()
    }

    pub fn is_playing_once(&self) -> bool {
        self.playing_once.load(std::sync::atomic::Ordering::SeqCst)
    }
}

#[cfg(test)]
impl Ringer for RecordingRinger {
    fn start(&self) -> bool {
        self.starts
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let playing = !self.failing.load(std::sync::atomic::Ordering::SeqCst);
        self.playing
            .store(playing, std::sync::atomic::Ordering::SeqCst);
        self.playing_once
            .store(false, std::sync::atomic::Ordering::SeqCst);
        self.start_volumes
            .lock()
            .expect("starts")
            .push(self.volume());
        playing
    }

    fn stop(&self) {
        self.stops.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.playing
            .store(false, std::sync::atomic::Ordering::SeqCst);
        self.playing_once
            .store(false, std::sync::atomic::Ordering::SeqCst);
    }

    fn set_volume(&self, volume: Volume, playing: bool) {
        *self.volume.lock().expect("volume") = volume;
        self.volume_calls
            .lock()
            .expect("calls")
            .push((volume.value(), playing));
    }

    fn play_once(&self, volume: Volume) -> bool {
        self.once.lock().expect("once").push(volume.value());
        let playing = !self.failing.load(std::sync::atomic::Ordering::SeqCst);
        self.playing_once
            .store(playing, std::sync::atomic::Ordering::SeqCst);
        playing
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u16_at(wav: &[u8], at: usize) -> u16 {
        u16::from_le_bytes([wav[at], wav[at + 1]])
    }

    fn u32_at(wav: &[u8], at: usize) -> u32 {
        u32::from_le_bytes([wav[at], wav[at + 1], wav[at + 2], wav[at + 3]])
    }

    fn samples(wav: &[u8]) -> Vec<i16> {
        wav[44..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| i16::from_le_bytes(*pair))
            .collect()
    }

    #[test]
    fn the_ring_is_a_well_formed_mono_16_bit_wav_of_two_seconds() {
        let wav = chime_wav(1.0);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(u32_at(&wav, 4) as usize, wav.len() - 8);
        assert_eq!(&wav[8..16], b"WAVEfmt ");
        assert_eq!(u32_at(&wav, 16), 16);
        assert_eq!((u16_at(&wav, 20), u16_at(&wav, 22)), (1, 1), "PCM mono");
        assert_eq!(u32_at(&wav, 24), 44_100);
        assert_eq!(u32_at(&wav, 28), 88_200);
        assert_eq!((u16_at(&wav, 32), u16_at(&wav, 34)), (2, 16));
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(u32_at(&wav, 40) as usize, wav.len() - 44);
        assert_eq!(wav.len(), 44 + 2 * 2 * 44_100);
    }

    #[test]
    fn the_ring_is_audible_without_clipping_and_loops_without_a_click() {
        let samples = samples(&chime_wav(1.0));
        let peak = samples
            .iter()
            .map(|s| i32::from(*s).abs())
            .max()
            .expect("samples");
        assert!(peak > 8_000, "too quiet: {peak}");
        assert!(peak < 28_000, "too close to clipping: {peak}");
        for edge in [samples[0], samples[samples.len() - 1]] {
            assert!(i32::from(edge).abs() < 50, "click at the loop point");
        }
        // No step bigger than what a 880 Hz wave of this amplitude does.
        assert!(samples
            .windows(2)
            .all(|w| (i32::from(w[1]) - i32::from(w[0])).abs() < 3_500));
        // The second half is silence.
        assert!(samples[samples.len() * 3 / 4..].iter().all(|&s| s == 0));
    }

    fn level(value: u8) -> Volume {
        Volume::new(value).expect("volume")
    }

    fn levels() -> impl Iterator<Item = Volume> {
        (1..=10).map(|step| level(step * 10))
    }

    fn peak(wav: &[u8]) -> i32 {
        samples(wav)
            .iter()
            .map(|s| i32::from(*s).abs())
            .max()
            .expect("samples")
    }

    /// The image of the only level there was before the volume, computed on that code. Closest
    /// sample to a rounding boundary: 1.5e-5, against about 1e-11 between math libraries (Node
    /// gives the same hash), so a failure means the formula changed, not the platform.
    #[test]
    fn the_image_at_100_percent_is_the_one_from_before_the_volume() {
        use sha2::{Digest, Sha256};
        let hash: String = Sha256::digest(chime(Volume::DEFAULT))
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        assert_eq!(
            hash,
            "96d6aac16fa1db5416a64dbd2ab53bc03a91b0458f4237bd94c61a2503bf9b3a"
        );
    }

    #[test]
    fn every_level_is_well_formed_louder_than_the_one_below_and_clean() {
        let full = chime(Volume::DEFAULT);
        let mut previous = 0;
        for volume in levels() {
            let wav = chime(volume);
            assert_eq!(wav.len(), full.len());
            assert_eq!(wav[..44], full[..44], "same header");
            let peak = peak(wav);
            assert!(peak > previous, "{volume:?}: {peak} <= {previous}");
            assert!(peak < 28_000, "{volume:?}: {peak}");
            previous = peak;
            let samples = samples(wav);
            for edge in [samples[0], samples[samples.len() - 1]] {
                assert!(i32::from(edge).abs() < 50, "click at the loop point");
            }
        }
        let tenth = f64::from(peak(full)) / 10.0;
        assert!((f64::from(peak(chime(level(10)))) - tenth).abs() <= 1.0);
    }

    #[test]
    fn each_level_has_one_image_built_once() {
        let mut addresses: Vec<*const u8> = levels().map(|v| chime(v).as_ptr()).collect();
        for (volume, address) in levels().zip(&addresses) {
            assert_eq!(chime(volume).as_ptr(), *address);
            assert_eq!(chime(volume), chime_wav(volume.gain()));
        }
        addresses.sort_unstable();
        addresses.dedup();
        assert_eq!(addresses.len(), 10);
    }

    #[test]
    fn the_levels_are_the_ten_steps_and_nothing_else() {
        for value in 0..=u8::MAX {
            let listed = (10..=100).contains(&value) && value % 10 == 0;
            assert_eq!(
                Volume::new(value).map(Volume::value),
                listed.then_some(value)
            );
        }
        assert_eq!(Volume::DEFAULT.gain(), 1.0);
        assert!((level(10).gain() - 0.1).abs() < 1e-12);
    }

    #[cfg(windows)]
    #[test]
    fn only_the_ring_loops() {
        use windows_sys::Win32::Media::Audio::{SND_ASYNC, SND_LOOP, SND_MEMORY, SND_NODEFAULT};
        let once = SND_MEMORY | SND_ASYNC | SND_NODEFAULT;
        assert_eq!(sound_flags(false), once);
        assert_eq!(sound_flags(true), once | SND_LOOP);
    }

    /// `(address of the image or 0 for a stop, looped)`.
    type Call = (usize, bool);

    thread_local! {
        static CALLS: std::cell::RefCell<Vec<Call>> = const { std::cell::RefCell::new(Vec::new()) };
    }

    fn record(wav: Option<&'static [u8]>, looped: bool) -> bool {
        CALLS.with(|calls| {
            calls
                .borrow_mut()
                .push((wav.map_or(0, |w| w.as_ptr() as usize), looped))
        });
        true
    }

    fn calls() -> Vec<Call> {
        CALLS.with(|calls| calls.take())
    }

    fn image(value: u8) -> usize {
        chime(level(value)).as_ptr() as usize
    }

    #[test]
    fn the_player_rings_at_the_current_volume_and_a_one_shot_leaves_it() {
        let player = Player::new(record);
        player.start();
        player.stop();
        assert_eq!(calls(), [(image(100), true), (0, false)]);

        // Nothing rings: nothing is played.
        player.set_volume(level(40), false);
        assert_eq!(calls(), []);
        player.start();
        assert_eq!(calls(), [(image(40), true)]);

        // Something rings: the loop goes on at the new level.
        player.set_volume(level(70), true);
        assert_eq!(calls(), [(image(70), true)]);

        player.play_once(level(20));
        player.start();
        assert_eq!(calls(), [(image(20), false), (image(70), true)]);
    }
}
