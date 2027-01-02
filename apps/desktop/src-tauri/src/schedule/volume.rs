//! Volume of the rings (spec sound-volume 2): a level from 10 to 100 % in steps of 10, and the
//! setting that keeps it. The queries live here, not in `store`, like those of `habit_store`.

use super::error::ScheduleError;
use crate::data::validate::SOUND_VOLUME_KEY;
use sqlx::SqliteConnection;

/// One of 10, 20, … 100 %.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Volume(u8);

impl Volume {
    /// The loudest level, the one of a fresh installation.
    pub const DEFAULT: Volume = Volume(100);

    pub fn new(value: u8) -> Option<Volume> {
        ((10..=100).contains(&value) && value.is_multiple_of(10)).then_some(Volume(value))
    }

    pub fn value(self) -> u8 {
        self.0
    }

    /// Amplitude factor. The ear hears ratios: 1 at 100 %, 0.1 (-20 dB) at 10 %, the same
    /// ratio at each step.
    pub fn gain(self) -> f64 {
        10_f64.powf((f64::from(self.0) - 100.0) / 90.0)
    }
}

/// The stored level. An absent or unusable value is 100: better too loud than unheard.
pub async fn sound_volume(conn: &mut SqliteConnection) -> Result<Volume, ScheduleError> {
    let value: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = ?1")
        .bind(SOUND_VOLUME_KEY)
        .fetch_optional(conn)
        .await?;
    Ok(value
        .and_then(|json| serde_json::from_str::<u8>(&json).ok())
        .and_then(Volume::new)
        .unwrap_or(Volume::DEFAULT))
}

/// Writes the level. The caller holds the module gate; the generic settings commands refuse this
/// key. Deliberately outside the `MAX_SETTINGS` bound, as the mute.
pub async fn set_sound_volume(
    conn: &mut SqliteConnection,
    volume: Volume,
    now: &str,
) -> Result<(), ScheduleError> {
    sqlx::query(
        "INSERT INTO settings (key, value, created_at, updated_at) VALUES (?1, ?2, ?3, ?3) \
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .bind(SOUND_VOLUME_KEY)
    .bind(volume.value().to_string())
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}
