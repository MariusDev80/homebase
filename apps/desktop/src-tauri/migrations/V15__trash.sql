-- V15__trash : corbeille (spec trash 3.1 et 3.2).
-- Une action de l'utilisateur = un groupe. Seul l'élément supprimé est marqué : ce qu'il contient
-- est masqué parce que son parent l'est, et supprimer un groupe l'efface en cascade.
-- origin : forme seulement, la liste fermée est côté Rust. purge_after : deleted_at + 30 jours,
-- stockée pour pouvoir être repoussée. trash_detached : le tableau d'origine du widget a été effacé.
-- Les vues live_* sont le filtre unique : toute lecture des données passe par elles.
-- Immuable dès son premier lancement sur une base. Pas de BEGIN/COMMIT ni de PRAGMA ici.

CREATE TABLE trash_groups (
  id          TEXT NOT NULL PRIMARY KEY
              CHECK (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*' AND instr(id, char(0)) = 0),
  origin      TEXT NOT NULL
              CHECK (length(origin) BETWEEN 1 AND 32 AND origin NOT GLOB '*[^a-z_]*'
                     AND instr(origin, char(0)) = 0),
  deleted_at  TEXT NOT NULL CHECK (
              deleted_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
              AND strftime('%Y-%m-%dT%H:%M:%fZ', deleted_at, '+0 seconds') IS deleted_at
              AND deleted_at BETWEEN '1900-01-01' AND '2200-01-01'),
  purge_after TEXT NOT NULL CHECK (
              purge_after GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
              AND strftime('%Y-%m-%dT%H:%M:%fZ', purge_after, '+0 seconds') IS purge_after
              AND purge_after BETWEEN '1900-01-01' AND '2200-01-01'
              AND purge_after > deleted_at),
  created_at  TEXT NOT NULL CHECK (
              created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
              AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds') IS created_at
              AND created_at BETWEEN '1900-01-01' AND '2200-01-01'),
  updated_at  TEXT NOT NULL CHECK (
              updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
              AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 seconds') IS updated_at
              AND updated_at BETWEEN '1900-01-01' AND '2200-01-01')
) STRICT;

CREATE INDEX trash_groups_purge_after_idx ON trash_groups (purge_after);

ALTER TABLE dashboards ADD COLUMN trash_group_id TEXT NULL
  REFERENCES trash_groups (id) ON DELETE CASCADE;
ALTER TABLE widget_instances ADD COLUMN trash_group_id TEXT NULL
  REFERENCES trash_groups (id) ON DELETE CASCADE;
ALTER TABLE widget_instances ADD COLUMN trash_detached INTEGER NOT NULL DEFAULT 0
  CHECK (trash_detached IN (0, 1));

CREATE INDEX dashboards_trash_group_id_idx ON dashboards (trash_group_id)
  WHERE trash_group_id IS NOT NULL;
CREATE INDEX widget_instances_trash_group_id_idx ON widget_instances (trash_group_id)
  WHERE trash_group_id IS NOT NULL;

CREATE VIEW live_dashboards AS
  SELECT id, name, sort_order, created_at, updated_at, icon, theme, theme_version
    FROM dashboards
   WHERE trash_group_id IS NULL;

CREATE VIEW live_widgets AS
  SELECT id, dashboard_id, widget_type, grid_x, grid_y, grid_w, grid_h, config, config_version,
         created_at, updated_at
    FROM widget_instances
   WHERE trash_group_id IS NULL
     AND dashboard_id IN (SELECT id FROM live_dashboards);

CREATE VIEW live_notes AS
  SELECT id, widget_instance_id, title, body, created_at, updated_at
    FROM notes
   WHERE widget_instance_id IS NULL
      OR widget_instance_id IN (SELECT id FROM live_widgets);

CREATE VIEW live_todo_lists AS
  SELECT id, widget_instance_id, name, created_at, updated_at
    FROM todo_lists
   WHERE widget_instance_id IS NULL
      OR widget_instance_id IN (SELECT id FROM live_widgets);

CREATE VIEW live_todos AS
  SELECT id, list_id, title, due_on, completed_at, sort_order, created_at, updated_at,
         description, rrule, important
    FROM todos
   WHERE list_id IN (SELECT id FROM live_todo_lists);
