//! The ring of the reminders, habits, timers, alarms and pomodoro phases (specs timers-ringing
//! T-D1 and reliable-reminders): Homebase plays it itself, so that it does not depend on the
//! Windows notifications. The sound is generated in memory: no
//! file, name or path ever comes from an input. The scheduler only knows the [`Ringer`] trait.
//!
//! The only file of the module with `unsafe` (see `play`).

use std::sync::LazyLock;
use tauri::{AppHandle, Manager, Runtime, UserAttentionType};

/// Starts and stops the looping ring. Both are safe to repeat and never fail for the caller:
/// `start` only says whether the sound plays. Only `ring::Ring` calls them, under its own mutex.
pub trait Ringer: Send + Sync {
    fn start(&self) -> bool;
    fn stop(&self);
}

const SAMPLE_RATE: u32 = 44_100;
/// One loop: two notes, then silence.
const LOOP_SAMPLES: u32 = SAMPLE_RATE * 2;
const HEADER_BYTES: u32 = 44;

/// Built once and never dropped: `PlaySoundW` reads it while it plays.
static CHIME: LazyLock<Vec<u8>> = LazyLock::new(chime_wav);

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

/// A mono 16-bit PCM WAV file held in memory.
fn chime_wav() -> Vec<u8> {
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
        let value = chime_sample(f64::from(i) / f64::from(SAMPLE_RATE));
        // In range: the two notes add up to at most 0.8.
        let sample = (value * f64::from(i16::MAX)).round() as i16;
        wav.extend_from_slice(&sample.to_le_bytes());
    }
    wav
}

/// Loops `wav` until the next call; `None` stops what plays. `false` if Windows refused.
#[cfg(windows)]
#[allow(unsafe_code)]
fn play(wav: Option<&'static [u8]>) -> bool {
    use windows_sys::Win32::Media::Audio::{
        PlaySoundW, SND_ASYNC, SND_LOOP, SND_MEMORY, SND_NODEFAULT,
    };
    let (sound, flags) = match wav {
        // With SND_MEMORY the pointer is the address of a WAV image, not a string.
        Some(bytes) => (
            bytes.as_ptr().cast::<u16>(),
            SND_MEMORY | SND_ASYNC | SND_LOOP | SND_NODEFAULT,
        ),
        None => (std::ptr::null(), 0),
    };
    // SAFETY: `sound` is null or points to a complete WAV image (its header gives its length)
    // borrowed for `'static`, so it stays valid and unchanged while Windows plays it
    // asynchronously; the module handle is null as SND_RESOURCE is not used.
    unsafe { PlaySoundW(sound, std::ptr::null_mut(), flags) != 0 }
}

#[cfg(not(windows))]
fn play(_wav: Option<&'static [u8]>) -> bool {
    true
}

/// Plays the ring and asks for the user's attention on the taskbar; the window is neither shown
/// nor focused.
pub struct SystemRinger<R: Runtime> {
    app: AppHandle<R>,
}

impl<R: Runtime> SystemRinger<R> {
    pub fn new(app: AppHandle<R>) -> Self {
        Self { app }
    }
}

impl<R: Runtime> Ringer for SystemRinger<R> {
    fn start(&self) -> bool {
        let playing = play(Some(CHIME.as_slice()));
        if !playing {
            eprintln!("schedule: playing the ring failed");
        }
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
        // Windows also reports a failure when nothing was playing: nothing to log.
        play(None);
    }
}

/// Test double: never makes a sound, counts the calls.
#[cfg(test)]
#[derive(Default)]
pub struct RecordingRinger {
    starts: std::sync::atomic::AtomicUsize,
    stops: std::sync::atomic::AtomicUsize,
    playing: std::sync::atomic::AtomicBool,
    failing: std::sync::atomic::AtomicBool,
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
}

#[cfg(test)]
impl Ringer for RecordingRinger {
    fn start(&self) -> bool {
        self.starts
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let playing = !self.failing.load(std::sync::atomic::Ordering::SeqCst);
        self.playing
            .store(playing, std::sync::atomic::Ordering::SeqCst);
        playing
    }

    fn stop(&self) {
        self.stops.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.playing
            .store(false, std::sync::atomic::Ordering::SeqCst);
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
        let wav = chime_wav();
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
        let samples = samples(&chime_wav());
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

    #[test]
    fn the_shared_image_is_built_once() {
        assert_eq!(CHIME.as_ptr(), CHIME.as_ptr());
        assert_eq!(*CHIME, chime_wav());
    }
}
