-- V14__resource_pins : épingles des ressources par vue (spec resource-pins).
-- view : 'all', 'none' ou l'identifiant d'une catégorie (alors égal à category_id, pour la cascade).
-- Clé naturelle, sans updated_at : une épingle se crée et se supprime, elle ne se modifie pas.
-- La limite par vue et l'appartenance de l'article à la vue sont garanties par le Rust.
-- Immuable dès son premier lancement sur une base. Pas de contrôle de transaction ni de PRAGMA.

CREATE TABLE resource_pins (
  article_id  TEXT NOT NULL REFERENCES resource_articles(id) ON DELETE CASCADE,
  view        TEXT NOT NULL CHECK (view IN ('all', 'none') OR view IS category_id),
  category_id TEXT NULL REFERENCES resource_categories(id) ON DELETE CASCADE
              CHECK (category_id IS NULL OR view IS category_id),
  created_at  TEXT NOT NULL CHECK (
              created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
              AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds') IS created_at
              AND created_at BETWEEN '1900-01-01' AND '2200-01-01'),
  PRIMARY KEY (article_id, view)
) STRICT;

CREATE INDEX resource_pins_view_idx ON resource_pins (view);
CREATE INDEX resource_pins_category_id_idx ON resource_pins (category_id);
