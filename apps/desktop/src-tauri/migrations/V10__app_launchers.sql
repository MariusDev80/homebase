-- V10__app_launchers : programmes autorisés au lancement (spec app-launchers).
-- Lue et écrite QUE par les commandes Rust du module apps : aucun SQL côté front.
-- path : chemin canonique local « X:\…\nom.exe » (jamais UNC ni \\?\), affiché au consentement.
-- file_size, file_write_time (FILETIME, UTC) : empreinte relevée au consentement.
-- icon_png : PNG (≤ 48 px, ≤ 16 Kio) réencodé par le Rust depuis l'icône de l'exécutable
--            (spec §5.6) ; NULL = pastille initiale. Jamais dans l'export JSON.
-- consent_mac : HMAC-SHA256 hexadécimal (spec §5.7) sous la clé d'installation
--               (fichier app-launchers.id, jamais en base) ; invalide = « à confirmer ».
-- Immuable dès son premier lancement sur une base. Pas de BEGIN/COMMIT ni de PRAGMA.

CREATE TABLE app_launchers (
  id              TEXT    NOT NULL PRIMARY KEY
                  CHECK (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*' AND instr(id, char(0)) = 0),
  label           TEXT    NOT NULL
                  CHECK (length(trim(label)) >= 1 AND length(label) <= 80
                         AND length(CAST(label AS BLOB)) <= 320 AND instr(label, char(0)) = 0),
  path            TEXT    NOT NULL
                  CHECK (length(path) BETWEEN 8 AND 1024 AND length(CAST(path AS BLOB)) <= 4096
                         AND path GLOB '[A-Za-z]:\*' AND lower(substr(path, -4)) = '.exe'
                         AND instr(path, char(0)) = 0 AND instr(substr(path, 3), ':') = 0
                         AND instr(path, '/') = 0),
  file_size       INTEGER NOT NULL CHECK (file_size >= 1),
  file_write_time INTEGER NOT NULL CHECK (file_write_time >= 0),
  icon_png        BLOB
                  CHECK (icon_png IS NULL
                         OR (length(icon_png) BETWEEN 57 AND 16384
                             AND substr(icon_png, 1, 8) = X'89504E470D0A1A0A')),
  consent_mac     TEXT    NOT NULL
                  CHECK (length(consent_mac) = 64 AND consent_mac NOT GLOB '*[^0-9a-f]*'),
  consented_at    TEXT    NOT NULL CHECK (consented_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z' AND instr(consented_at, char(0)) = 0),
  created_at      TEXT    NOT NULL CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z' AND instr(created_at, char(0)) = 0),
  updated_at      TEXT    NOT NULL CHECK (updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z' AND instr(updated_at, char(0)) = 0)
) STRICT;

CREATE UNIQUE INDEX app_launchers_path_idx ON app_launchers (path);
