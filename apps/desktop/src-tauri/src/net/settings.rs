//! Feed refresh interval (spec http-client §8.7, §11, §12): one global setting, stored in the
//! Rust-only table `net_settings` (at most one row, `id = 1`), cached in memory.

use super::command_error::NetCommandError;
use crate::backup::BackupState;
use crate::data::error::DataError;
use crate::data::with_conn;
use crate::data::DataCtx;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::State;

pub const ALLOWED_MINUTES: [u16; 4] = [15, 30, 60, 120];
pub const DEFAULT_MINUTES: u16 = 30;

/// Wire form of `NetSettings` (§11.2, §11.3). The value is read as an integer so that a number
/// outside the list is an `invalid_input { field }` of ours; a non-integer is refused by the
/// deserialisation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NetSettings {
    pub feed_interval_minutes: i64,
}

/// In-memory copy, loaded on first read and updated by `set` (a restoration restarts the app).
#[derive(Default)]
pub struct NetSettingsState {
    cached: Mutex<Option<u16>>,
}

impl NetSettingsState {
    fn cached(&self) -> Option<u16> {
        *self.cached.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn store(&self, minutes: u16) {
        *self.cached.lock().unwrap_or_else(|e| e.into_inner()) = Some(minutes);
    }

    /// Reader side: keeps a value written by `set` while the database was being read.
    fn store_if_empty(&self, minutes: u16) -> u16 {
        *self
            .cached
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_or_insert(minutes)
    }
}

fn validated(value: i64) -> Option<u16> {
    u16::try_from(value)
        .ok()
        .filter(|minutes| ALLOWED_MINUTES.contains(minutes))
}

/// Missing row or a value outside the list (a database edited outside the app): the default.
async fn load(ctx: &DataCtx) -> Result<u16, DataError> {
    with_conn!(ctx, conn => {
        let stored: Option<i64> = sqlx::query_scalar(
            "SELECT feed_interval_minutes FROM net_settings WHERE id = 1",
        )
        .fetch_optional(&mut conn)
        .await?;
        Ok(match stored {
            None => DEFAULT_MINUTES,
            Some(value) => validated(value).unwrap_or_else(|| {
                eprintln!("net: ignoring an invalid stored feed interval");
                DEFAULT_MINUTES
            }),
        })
    })
}

/// Current interval in minutes (cached).
pub(crate) async fn interval_minutes(
    ctx: &DataCtx,
    state: &NetSettingsState,
) -> Result<u16, NetCommandError> {
    if let Some(minutes) = state.cached() {
        return Ok(minutes);
    }
    let loaded = load(ctx).await?;
    Ok(state.store_if_empty(loaded))
}

pub(crate) async fn get(
    ctx: &DataCtx,
    state: &NetSettingsState,
) -> Result<NetSettings, NetCommandError> {
    Ok(NetSettings {
        feed_interval_minutes: i64::from(interval_minutes(ctx, state).await?),
    })
}

pub(crate) async fn set(
    ctx: &DataCtx,
    state: &NetSettingsState,
    settings: &NetSettings,
) -> Result<NetSettings, NetCommandError> {
    ctx.ensure_writable()?;
    let minutes = validated(settings.feed_interval_minutes)
        .ok_or_else(|| NetCommandError::invalid("feedIntervalMinutes"))?;
    let now = ctx.now();
    with_conn!(ctx, conn => {
        sqlx::query(
            "INSERT INTO net_settings (id, feed_interval_minutes, updated_at) VALUES (1, ?1, ?2)
             ON CONFLICT (id) DO UPDATE SET
               feed_interval_minutes = excluded.feed_interval_minutes,
               updated_at = excluded.updated_at",
        )
        .bind(i64::from(minutes))
        .bind(&now)
        .execute(&mut conn)
        .await?;
        Ok(())
    })?;
    state.store(minutes);
    Ok(NetSettings {
        feed_interval_minutes: i64::from(minutes),
    })
}

#[tauri::command]
pub async fn net_settings_get(
    backup: State<'_, BackupState>,
    state: State<'_, NetSettingsState>,
) -> Result<NetSettings, NetCommandError> {
    get(&DataCtx::from_backup(&backup), &state).await
}

#[tauri::command]
pub async fn net_settings_set(
    backup: State<'_, BackupState>,
    state: State<'_, NetSettingsState>,
    settings: NetSettings,
) -> Result<NetSettings, NetCommandError> {
    set(&DataCtx::from_backup(&backup), &state, &settings).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backup::test_support::run;
    use crate::data::tests::support::Fixture;

    fn settings(minutes: i64) -> NetSettings {
        NetSettings {
            feed_interval_minutes: minutes,
        }
    }

    fn minutes(fx: &Fixture, state: &NetSettingsState) -> i64 {
        run(get(&fx.ctx, state)).unwrap().feed_interval_minutes
    }

    #[test]
    fn absent_row_gives_thirty() {
        let fx = Fixture::create();
        assert_eq!(minutes(&fx, &NetSettingsState::default()), 30);
        assert_eq!(fx.scalar("SELECT COUNT(*) FROM net_settings"), 0);
    }

    #[test]
    fn set_is_read_back_and_persists_across_a_new_cache() {
        let fx = Fixture::create();
        let state = NetSettingsState::default();
        assert_eq!(
            run(set(&fx.ctx, &state, &settings(15))).unwrap(),
            settings(15)
        );
        assert_eq!(minutes(&fx, &state), 15);
        assert_eq!(minutes(&fx, &NetSettingsState::default()), 15);
        // The second write updates the single row.
        run(set(&fx.ctx, &state, &settings(120))).unwrap();
        assert_eq!(fx.scalar("SELECT COUNT(*) FROM net_settings"), 1);
        assert_eq!(minutes(&fx, &NetSettingsState::default()), 120);
    }

    #[test]
    fn values_outside_the_list_are_invalid_and_change_nothing() {
        let fx = Fixture::create();
        let state = NetSettingsState::default();
        run(set(&fx.ctx, &state, &settings(60))).unwrap();
        for bad in [10, 0, -15, 31, 65_535 + 15, i64::MAX] {
            assert_eq!(
                run(set(&fx.ctx, &state, &settings(bad))),
                Err(NetCommandError::invalid("feedIntervalMinutes")),
                "{bad}"
            );
        }
        assert_eq!(minutes(&fx, &state), 60);
        assert_eq!(minutes(&fx, &NetSettingsState::default()), 60);
    }

    #[test]
    fn the_wire_value_has_the_exact_key() {
        assert_eq!(
            serde_json::to_value(settings(60)).unwrap(),
            serde_json::json!({ "feedIntervalMinutes": 60 })
        );
    }

    #[test]
    fn wire_shape_refuses_non_integers_and_unknown_keys() {
        let ok: NetSettings = serde_json::from_str(r#"{"feedIntervalMinutes":15}"#).unwrap();
        assert_eq!(ok, settings(15));
        for bad in [
            r#"{"feedIntervalMinutes":15.5}"#,
            r#"{"feedIntervalMinutes":"15"}"#,
            r#"{"feedIntervalMinutes":15,"extra":1}"#,
            r#"{}"#,
        ] {
            assert!(serde_json::from_str::<NetSettings>(bad).is_err(), "{bad}");
        }
        assert_eq!(
            serde_json::to_string(&settings(30)).unwrap(),
            r#"{"feedIntervalMinutes":30}"#
        );
    }

    #[test]
    fn the_schema_refuses_a_value_outside_the_list() {
        let fx = Fixture::create();
        assert!(fx.exec_fails(&format!(
            "INSERT INTO net_settings (id, feed_interval_minutes, updated_at)
             VALUES (1, 7, '{}')",
            crate::data::tests::support::T0
        )));
        // A row written outside the app (checks off) with a bad value reads as the default.
        fx.exec_unchecked(&format!(
            "INSERT INTO net_settings (id, feed_interval_minutes, updated_at)
             VALUES (1, 7, '{}')",
            crate::data::tests::support::T0
        ));
        assert_eq!(minutes(&fx, &NetSettingsState::default()), 30);
    }

    #[test]
    fn a_reader_never_overwrites_a_value_stored_meanwhile() {
        let state = NetSettingsState::default();
        state.store(15);
        // A reader that loaded 30 before `set` stored 15 gets 15 and leaves the cache alone.
        assert_eq!(state.store_if_empty(30), 15);
        assert_eq!(state.cached(), Some(15));
    }

    #[test]
    fn a_cached_value_is_used_without_the_database() {
        let fx = Fixture::create();
        let state = NetSettingsState::default();
        run(set(&fx.ctx, &state, &settings(15))).unwrap();
        assert_eq!(run(get(&fx.without_disk(), &state)).unwrap(), settings(15));
    }

    #[test]
    fn writes_refused_means_unavailable_and_reads_stay_allowed() {
        let fx = Fixture::create();
        let state = NetSettingsState::default();
        assert_eq!(
            run(set(&fx.read_only(), &state, &settings(15))),
            Err(NetCommandError::Unavailable)
        );
        assert_eq!(fx.scalar("SELECT COUNT(*) FROM net_settings"), 0);
        assert_eq!(run(get(&fx.read_only(), &state)).unwrap(), settings(30));
    }
}
