-- V13__timer_ringing : pause et sonnerie des chronos et minuteurs, alarmes (spec timers-ringing 3.1).
-- paused_at / paused_ms : pause en cours et cumul des pauses terminées (chronos et minuteurs).
-- ringing : minuteur terminé à acquitter ; le son, lui, reste en mémoire côté Rust.
-- reminders.alarm : ce rappel sonne en boucle tant que sa livraison n'est pas vue.
-- Immuable dès son premier lancement. Pas de BEGIN/COMMIT ni de PRAGMA ici.

ALTER TABLE time_sessions ADD COLUMN paused_at TEXT NULL CHECK (paused_at IS NULL OR (
  paused_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
  AND strftime('%Y-%m-%dT%H:%M:%fZ', paused_at, '+0 seconds') IS paused_at
  AND paused_at BETWEEN '1900-01-01' AND '2200-01-01'
  AND ended_at IS NULL AND kind IN ('stopwatch', 'countdown')));
ALTER TABLE time_sessions ADD COLUMN paused_ms INTEGER NOT NULL DEFAULT 0
  CHECK (paused_ms >= 0 AND (paused_ms = 0 OR kind IN ('stopwatch', 'countdown')));
ALTER TABLE time_sessions ADD COLUMN ringing INTEGER NOT NULL DEFAULT 0
  CHECK (ringing IN (0, 1) AND (ringing = 0 OR (kind = 'countdown' AND end_reason IS 'completed')));
ALTER TABLE reminders ADD COLUMN alarm INTEGER NOT NULL DEFAULT 0 CHECK (alarm IN (0, 1));
