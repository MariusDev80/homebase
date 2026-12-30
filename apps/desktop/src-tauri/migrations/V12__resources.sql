-- V12__resources : page Ressources (ADR-005, spec resources).
-- Lues et écrites QUE par les commandes Rust resource_* (src/data/resources/) : aucun SQL côté front.
-- name_key / tag_key : texte en minuscules Unicode, calculé par le Rust, pour l'unicité sans casse.
-- parent_id : la profondeur (4) et l'absence de cycle sont garanties par le Rust, pas par le schéma.
-- path : toujours images/<id>.webp ou images/<id>.gif, relatif à la racine de données.
-- orphaned_at : instant où l'image a cessé d'être citée ; fichier effacé 30 jours plus tard.
-- resource_link_choices : choix mémorisés pour les liens externes des articles. url : adresse
-- normalisée (URL.href), donc en ASCII imprimable sans espace.
-- body en dernier : lister les articles ne lit pas les pages de débordement des corps.
-- Longueurs en points de code.
-- Immuable dès son premier lancement sur une base. Pas de contrôle de transaction ni de PRAGMA.

CREATE TABLE resource_categories (
  id         TEXT NOT NULL PRIMARY KEY
             CHECK (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*' AND instr(id, char(0)) = 0
                    AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
                    AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
                    AND length(replace(id, '-', '')) = 32),
  parent_id  TEXT NULL REFERENCES resource_categories(id) ON DELETE RESTRICT
             CHECK (parent_id IS NULL OR parent_id <> id),
  name       TEXT NOT NULL
             CHECK (length(trim(name)) >= 1 AND length(name) <= 60
                    AND length(CAST(name AS BLOB)) <= 240 AND instr(name, char(0)) = 0),
  name_key   TEXT NOT NULL
             CHECK (length(trim(name_key)) >= 1 AND length(name_key) <= 180
                    AND length(CAST(name_key AS BLOB)) <= 720 AND instr(name_key, char(0)) = 0),
  created_at TEXT NOT NULL CHECK (
             created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
             AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds') IS created_at
             AND created_at BETWEEN '1900-01-01' AND '2200-01-01'),
  updated_at TEXT NOT NULL CHECK (
             updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
             AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 seconds') IS updated_at
             AND updated_at BETWEEN '1900-01-01' AND '2200-01-01')
) STRICT;

CREATE UNIQUE INDEX resource_categories_parent_id_name_key_idx
  ON resource_categories (coalesce(parent_id, ''), name_key);
CREATE INDEX resource_categories_parent_id_idx ON resource_categories (parent_id);

CREATE TABLE resource_articles (
  id          TEXT NOT NULL PRIMARY KEY
              CHECK (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*' AND instr(id, char(0)) = 0
                     AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
                     AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
                     AND length(replace(id, '-', '')) = 32),
  category_id TEXT NULL REFERENCES resource_categories(id) ON DELETE SET NULL,
  title       TEXT NOT NULL
              CHECK (length(trim(title)) >= 1 AND length(title) <= 200
                     AND length(CAST(title AS BLOB)) <= 800 AND instr(title, char(0)) = 0),
  created_at  TEXT NOT NULL CHECK (
              created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
              AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds') IS created_at
              AND created_at BETWEEN '1900-01-01' AND '2200-01-01'),
  updated_at  TEXT NOT NULL CHECK (
              updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
              AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 seconds') IS updated_at
              AND updated_at BETWEEN '1900-01-01' AND '2200-01-01'),
  body        TEXT NOT NULL
              CHECK (length(body) <= 100000 AND length(CAST(body AS BLOB)) <= 400000
                     AND instr(body, char(0)) = 0)
) STRICT;

CREATE INDEX resource_articles_category_id_idx ON resource_articles (category_id);

CREATE TABLE resource_article_tags (
  article_id TEXT NOT NULL REFERENCES resource_articles(id) ON DELETE CASCADE,
  tag_key    TEXT NOT NULL
             CHECK (length(trim(tag_key)) >= 1 AND length(tag_key) <= 96
                    AND length(CAST(tag_key AS BLOB)) <= 384 AND instr(tag_key, char(0)) = 0),
  tag        TEXT NOT NULL
             CHECK (length(trim(tag)) >= 1 AND length(tag) <= 32
                    AND length(CAST(tag AS BLOB)) <= 128 AND instr(tag, char(0)) = 0),
  created_at TEXT NOT NULL CHECK (
             created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
             AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds') IS created_at
             AND created_at BETWEEN '1900-01-01' AND '2200-01-01'),
  PRIMARY KEY (article_id, tag_key)
) STRICT;

CREATE INDEX resource_article_tags_tag_key_idx ON resource_article_tags (tag_key);

CREATE TABLE resource_images (
  id          TEXT NOT NULL PRIMARY KEY
              CHECK (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*' AND instr(id, char(0)) = 0
                     AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
                     AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
                     AND length(replace(id, '-', '')) = 32),
  article_id  TEXT NULL REFERENCES resource_articles(id) ON DELETE SET NULL,
  path        TEXT NOT NULL
              CHECK (path IN ('images/' || id || '.webp', 'images/' || id || '.gif')),
  width       INTEGER NOT NULL CHECK (width BETWEEN 1 AND 4096),
  height      INTEGER NOT NULL CHECK (height BETWEEN 1 AND 4096),
  byte_size   INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 5242880),
  orphaned_at TEXT NULL CHECK (orphaned_at IS NULL OR (
              orphaned_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
              AND strftime('%Y-%m-%dT%H:%M:%fZ', orphaned_at, '+0 seconds') IS orphaned_at
              AND orphaned_at BETWEEN '1900-01-01' AND '2200-01-01')),
  created_at  TEXT NOT NULL CHECK (
              created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
              AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds') IS created_at
              AND created_at BETWEEN '1900-01-01' AND '2200-01-01'),
  updated_at  TEXT NOT NULL CHECK (
              updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
              AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 seconds') IS updated_at
              AND updated_at BETWEEN '1900-01-01' AND '2200-01-01')
) STRICT;

CREATE INDEX resource_images_article_id_idx ON resource_images (article_id);

CREATE TABLE resource_link_choices (
  id         TEXT NOT NULL PRIMARY KEY
             CHECK (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*' AND instr(id, char(0)) = 0
                    AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
                    AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
                    AND length(replace(id, '-', '')) = 32),
  url        TEXT NOT NULL
             CHECK ((url GLOB 'http://?*' OR url GLOB 'https://?*')
                    AND url NOT GLOB '*[^!-~]*' AND instr(url, char(0)) = 0
                    AND length(CAST(url AS BLOB)) <= 2048),
  choice     TEXT NOT NULL CHECK (choice IN ('trusted', 'blocked')),
  created_at TEXT NOT NULL CHECK (
             created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
             AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds') IS created_at
             AND created_at BETWEEN '1900-01-01' AND '2200-01-01'),
  updated_at TEXT NOT NULL CHECK (
             updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
             AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 seconds') IS updated_at
             AND updated_at BETWEEN '1900-01-01' AND '2200-01-01')
) STRICT;

CREATE UNIQUE INDEX resource_link_choices_url_idx ON resource_link_choices (url);
