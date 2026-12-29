-- V11__goals : objectifs manuels (spec goals-widget).
-- Lue et écrite QUE par les commandes Rust goal_* (src/data/goals.rs) : aucun SQL côté front.
-- current_value / target_value : entiers ; unit : unité libre facultative ("niveaux").
-- tag : étiquette libre facultative ("SkyBlock"), comparée sans casse par le front.
-- due_on : échéance facultative (date murale, ADR-003). completed_at : instant où la cible a été
-- atteinte, non nul si et seulement si current_value >= target_value (posé par le Rust).
-- archived_at : objectif masqué mais conservé. Longueurs en points de code.
-- Conditions recopiées dans GOAL_SANE_SQL (src/data/goals.rs) : les garder identiques.
-- Immuable dès son premier lancement sur une base. Pas de BEGIN/COMMIT ni de PRAGMA.

CREATE TABLE goals (
  id            TEXT    NOT NULL PRIMARY KEY
                CHECK (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*' AND instr(id, char(0)) = 0
                       AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
                       AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
                       AND length(replace(id, '-', '')) = 32),
  title         TEXT    NOT NULL
                CHECK (length(trim(title)) >= 1 AND length(title) <= 200
                       AND length(CAST(title AS BLOB)) <= 800 AND instr(title, char(0)) = 0),
  tag           TEXT    NULL
                CHECK (tag IS NULL OR (length(trim(tag)) >= 1 AND length(tag) <= 32
                       AND length(CAST(tag AS BLOB)) <= 128 AND instr(tag, char(0)) = 0)),
  unit          TEXT    NULL
                CHECK (unit IS NULL OR (length(trim(unit)) >= 1 AND length(unit) <= 24
                       AND length(CAST(unit AS BLOB)) <= 96 AND instr(unit, char(0)) = 0)),
  current_value INTEGER NOT NULL CHECK (current_value BETWEEN 0 AND 1000000000000),
  target_value  INTEGER NOT NULL CHECK (target_value BETWEEN 1 AND 1000000000000),
  due_on        TEXT    NULL CHECK (due_on IS NULL OR (
                due_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                AND date(due_on) IS due_on
                AND due_on BETWEEN '1900-01-01' AND '2199-12-31')),
  completed_at  TEXT    NULL CHECK (completed_at IS NULL OR (
                completed_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
                AND strftime('%Y-%m-%dT%H:%M:%fZ', completed_at, '+0 seconds') IS completed_at
                AND completed_at BETWEEN '1900-01-01' AND '2200-01-01')),
  archived_at   TEXT    NULL CHECK (archived_at IS NULL OR (
                archived_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
                AND strftime('%Y-%m-%dT%H:%M:%fZ', archived_at, '+0 seconds') IS archived_at
                AND archived_at BETWEEN '1900-01-01' AND '2200-01-01')),
  created_at    TEXT    NOT NULL CHECK (
                created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
                AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds') IS created_at
                AND created_at BETWEEN '1900-01-01' AND '2200-01-01'),
  updated_at    TEXT    NOT NULL CHECK (
                updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
                AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 seconds') IS updated_at
                AND updated_at BETWEEN '1900-01-01' AND '2200-01-01'),
  CHECK ((completed_at IS NOT NULL) = (current_value >= target_value))
) STRICT;
