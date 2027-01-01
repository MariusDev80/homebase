-- V16__sound_bar : son joué et lignes ouvertes de la barre du son (spec reliable-reminders 3.1).
-- rang : écrit après un démarrage réussi de la sonnerie, rappels d'habitudes compris ; 0 =
-- application fermée, sourdine, retard ou son impossible à jouer.
-- alert_open : 1 = la ligne est encore dans la barre du son. 0 par défaut : l'historique déjà
-- présent n'ouvre aucune ligne. Jamais 1 pour un rappel d'habitude en retard (tenu par le Rust).
-- Immuable dès son premier lancement. Pas de BEGIN/COMMIT ni de PRAGMA ici.

ALTER TABLE reminder_deliveries ADD COLUMN rang INTEGER NOT NULL DEFAULT 0
  CHECK (rang IN (0, 1) AND (rang = 0 OR outcome = 'on_time'));

ALTER TABLE reminder_deliveries ADD COLUMN alert_open INTEGER NOT NULL DEFAULT 0
  CHECK (alert_open IN (0, 1) AND (alert_open = 0 OR seen_at IS NULL));

ALTER TABLE time_sessions ADD COLUMN alert_open INTEGER NOT NULL DEFAULT 0
  CHECK (alert_open IN (0, 1) AND (alert_open = 0
    OR (kind <> 'stopwatch' AND end_reason IS NOT NULL AND end_reason = 'completed')));

CREATE INDEX reminder_deliveries_alert_open_idx ON reminder_deliveries (due_at)
  WHERE alert_open = 1;
CREATE INDEX time_sessions_alert_open_idx ON time_sessions (ends_at) WHERE alert_open = 1;
