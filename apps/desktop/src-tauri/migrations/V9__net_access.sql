-- V9__net_access : accès réseau sortants (spec http-client) : cibles consenties, filtres et
-- historique des flux, réglage d'actualisation.
-- Ces tables ne sont lues et écrites QUE par les commandes Rust des modules net, feed et probe :
-- aucun SQL côté front.
-- net_targets.kind : 'feed' (URL https publique), 'http_probe' (URL), 'tcp_probe' et
-- 'minecraft_probe' (host + port). scope déduit par Rust ('lan' = IP littérale privée).
-- consented_at : NULL réservé à un futur import « à confirmer » (N9 = a) ; toujours renseigné en v1.
-- net_settings : une ligne au plus (id = 1) ; absente = 30 minutes.
-- Immuable dès son premier lancement sur une base, même de développement. Pas de BEGIN/COMMIT
-- ni de PRAGMA ici : sqlx exécute chaque migration dans une transaction.

CREATE TABLE net_targets (
  id           TEXT    NOT NULL PRIMARY KEY
               CHECK (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*' AND instr(id, char(0)) = 0),
  kind         TEXT    NOT NULL
               CHECK (kind IN ('feed', 'http_probe', 'tcp_probe', 'minecraft_probe')),
  scope        TEXT    NOT NULL CHECK (scope IN ('public', 'lan')),
  url          TEXT    NULL CHECK (url IS NULL OR (length(url) BETWEEN 1 AND 2048
                      AND length(CAST(url AS BLOB)) <= 2048)),
  host         TEXT    NOT NULL CHECK (length(host) BETWEEN 1 AND 253 AND length(CAST(host AS BLOB)) <= 253),
  port         INTEGER NULL CHECK (port IS NULL OR port BETWEEN 1 AND 65535),
  label        TEXT    NOT NULL
               CHECK (length(trim(label)) >= 1 AND length(label) <= 100
                      AND length(CAST(label AS BLOB)) <= 400),
  consented_at TEXT    NULL CHECK (consented_at IS NULL OR (consented_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z' AND instr(consented_at, char(0)) = 0)),
  created_at   TEXT    NOT NULL CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z' AND instr(created_at, char(0)) = 0),
  updated_at   TEXT    NOT NULL CHECK (updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z' AND instr(updated_at, char(0)) = 0),
  CHECK ((kind IN ('tcp_probe', 'minecraft_probe')) = (url IS NULL)),
  CHECK ((kind IN ('tcp_probe', 'minecraft_probe')) = (port IS NOT NULL)),
  CHECK (NOT (kind = 'feed' AND scope = 'lan'))
) STRICT;

CREATE UNIQUE INDEX net_targets_identity_idx
  ON net_targets (kind, COALESCE(url, ''), host, COALESCE(port, 0));

CREATE TABLE feed_filters (
  target_id      TEXT NOT NULL PRIMARY KEY
                 REFERENCES net_targets (id) ON DELETE CASCADE,
  authors        TEXT NOT NULL CHECK (json_valid(authors) AND json_type(authors) = 'array'),
  title_contains TEXT NOT NULL
                 CHECK (json_valid(title_contains) AND json_type(title_contains) = 'array'),
  updated_at     TEXT NOT NULL CHECK (updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z' AND instr(updated_at, char(0)) = 0)
) STRICT;

CREATE TABLE feed_items (
  target_id     TEXT NOT NULL REFERENCES net_targets (id) ON DELETE CASCADE,
  item_id       TEXT NOT NULL CHECK (length(item_id) = 32 AND item_id NOT GLOB '*[^0-9a-f]*'
                              AND instr(item_id, char(0)) = 0),
  title         TEXT NULL CHECK (title IS NULL OR (length(title) <= 300
                      AND length(CAST(title AS BLOB)) <= 1200)),
  url           TEXT NULL CHECK (url IS NULL OR (length(url) <= 2048
                      AND length(CAST(url AS BLOB)) <= 8192)),
  published_at  TEXT NULL CHECK (published_at IS NULL OR (published_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z' AND instr(published_at, char(0)) = 0)),
  excerpt       TEXT NULL CHECK (excerpt IS NULL OR (length(excerpt) <= 500
                      AND length(CAST(excerpt AS BLOB)) <= 2000)),
  author        TEXT NULL CHECK (author IS NULL OR (length(author) <= 100
                      AND length(CAST(author AS BLOB)) <= 400)),
  first_seen_at TEXT NOT NULL CHECK (first_seen_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z' AND instr(first_seen_at, char(0)) = 0),
  last_seen_at  TEXT NOT NULL CHECK (last_seen_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z' AND instr(last_seen_at, char(0)) = 0),
  PRIMARY KEY (target_id, item_id)
) STRICT;

CREATE INDEX feed_items_order_idx
  ON feed_items (target_id, COALESCE(published_at, first_seen_at) DESC);

CREATE TABLE net_settings (
  id                    INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  feed_interval_minutes INTEGER NOT NULL CHECK (feed_interval_minutes IN (15, 30, 60, 120)),
  updated_at            TEXT    NOT NULL CHECK (updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z' AND instr(updated_at, char(0)) = 0)
) STRICT;
