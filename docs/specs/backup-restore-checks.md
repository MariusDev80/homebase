# Mini-spec : vérification des lignes à la restauration (CHECK, UTF-8)

- **Statut** : acceptée (C1 = a, C2 = a, validées par Marius le 2026-12-29)
- **Date** : 2026-12-29 (amendée le même jour après la revue de la spec : pagination, erreurs, ordre des étapes, emplacement des tests, gardes de `capability_tests.rs`)
- **Auteur** : architect (Opus)
- **Destinataire** : `implementer` (Sonnet), en **deux lots Rust** (§8) :
  - RC1 : contraintes sur copie privée, encodage, plafond de taille, retrait de l'étape 5b ;
  - RC2 : balayage UTF-8 des colonnes `TEXT`.

  Chaque lot lit aussi `CLAUDE.md` (Sécurité), `docs/specs/backup-restore.md` §4.7 et §4.8, `docs/specs/app-launchers.md` §16.6-16.7 et `docs/specs/goals-widget.md` §4.4-4.5.
- **ROADMAP** : phase 3, « (O→S) Sauvegardes : contraintes `CHECK` non revérifiées à la restauration… ».
- **Hors périmètre** :
  - lecture tolérante des tables autres que `goals` (C2) ;
  - contrôle de la base vivante au démarrage ;
  - import de configuration JSON (déjà validé champ par champ) ;
  - contenu de `sqlite_stat1/4` ;
  - tout changement du front.

> Règle : ne pas improviser. Si une supposition (§1.2) se révèle fausse, ou si un critère ne peut pas être tenu sans s'écarter de cette spec, **s'arrêter et rapporter**.

---

## 0. En bref
1. **Contraintes** : après la comparaison de schéma, la base de l'archive est **copiée octet pour octet** dans `<dest>\.inspect\homebase.db`. Cette copie est ouverte **en écriture** (`query_only=ON`, `trusted_schema=OFF`, `ignore_check_constraints=OFF`), on y lance `PRAGMA quick_check`, puis elle est supprimée. SQLite vérifie lui-même **tous** les `CHECK` de toutes les tables, à toutes les versions de schéma, sans liste recopiée à tenir à jour. Ni l'archive ni la base préparée (`dest\homebase.db`) ne sont jamais ouvertes en écriture.
2. **Taille** : avant toute évaluation de contrainte, un agrégat `octet_length` par table refuse toute ligne de plus de 1 Mio (colonnes `TEXT` et `BLOB`, *Amendement (revue de fin de phase 3, 2026-12-29)*). `octet_length` lit la taille dans l'en-tête de l'enregistrement, sans charger la valeur.
3. **UTF-8** : chaque colonne déclarée `TEXT` dans le schéma de confiance est lue en octets (`CAST(… AS BLOB)`) par pages de 32 lignes, puis validée par `std::str::from_utf8`, le même décodage que sqlx.
4. **Encodage** : `PRAGMA encoding` doit valoir `UTF-8`. Aujourd'hui, une base UTF-16 passe la validation (V8).
5. L'étape 5b actuelle (`app_launchers`, `goals`) est **retirée**, car la vérification générique la couvre. Les exemptions correspondantes de `capability_tests.rs` sont retirées aussi. Les tests de lignes forgées restent et passent par le nouveau chemin.
6. Le signalement reste `integrity_failed` (C1). La table fautive n'apparaît que dans le journal.

---

## 1. Contexte

### 1.1 Faits vérifiés (confirmés par la revue)
| # | Fait | Source |
|---|---|---|
| V1 | Dans `sqlite3AddCheckConstraint`, l'expression d'un `CHECK` n'est conservée que si `!sqlite3BtreeIsReadonly(...)`. Sinon, elle est supprimée dès l'analyse du schéma. Une connexion `read_only` n'a donc **aucun** `CHECK` à vérifier, quel que soit le pragma. Même cause pour un `ATTACH` en lecture seule | SQLite 3.46.0 `src/build.c` (vérification d'époque ; embarquée depuis le lot dépendances, 2026-12-29 : 3.54.1) |
| V2 | `integrity_check` et `quick_check` vérifient `NOT NULL` (« NULL value in %s.%s ») et les types `STRICT` (« non-%s value in %s.%s »), sans condition de lecture seule. L'étape 1 actuelle refuse donc **déjà** une ligne de type faux. Les `CHECK` sont vérifiés si `pTab->pCheck` existe et si `SQLITE_IgnoreChecks` est absent (`sqlite3.c` l. 140736). Les messages ne contiennent que des noms, jamais de valeur | SQLite 3.46.0 `src/pragma.c` |
| V3 | `quick_check` = `integrity_check` sans les contrôles `UNIQUE` ni la cohérence des index ; O(N) au lieu de O(N log N) | https://www.sqlite.org/pragma.html#pragma_quick_check |
| V4 | Constaté en AL2, puis confirmé par la revue (S1, S2) : sur une connexion en écriture, `quick_check` et `integrity_check` signalent « CHECK constraint failed » ; `json_valid`, `strftime` et `date` s'évaluent avec `trusted_schema=OFF` | `app-launchers.md` §16.6 ; revue |
| V5 | Les 18 tables utilisateur de V1 à V11 sont `STRICT`. Aucun `TRIGGER`, `VIEW`, table virtuelle, `WITHOUT ROWID` ni `AUTOINCREMENT`. Les `CHECK` ajoutés par `ALTER TABLE ADD COLUMN` (V4, V5, V6) sont réécrits dans le `CREATE TABLE` de `sqlite_schema` | `migrations/*.sql` ; `dashboard-theme.md` V17 |
| V6 | `MAX_DB_BYTES` = 1 Gio. La base de l'archive est extraite dans `dest` : `restore-staging.tmp\` ou `.incoming\check\` | `backup/mod.rs` l. 49 ; `restore.rs` l. 233 ; `external.rs` l. 193 |
| V7 | Au démarrage, `restore-pending\` doit contenir **exactement** le manifeste et les fichiers listés, avec leurs SHA-256. `restore-staging.tmp\` est supprimé et `.incoming\` est vidé. La préparation d'une restauration commence par supprimer `restore-staging.tmp\` | `backup-restore.md` §4.8 (préparation étape 1 ; démarrage étapes 1 et 4) |
| V8 | L'encodage de la base n'est contrôlé nulle part. `sqlite_schema` est lu converti en UTF-8, donc une base UTF-16 passe la comparaison de schéma | recherche `encoding` dans `src/` ; `validate.rs::read_schema` |
| V9 | Hors `goals`, toutes les lectures décodent un `String` sqlx (`net/targets/store.rs`, `apps/store.rs`, `data/*`). Une seule valeur en UTF-8 invalide fait échouer toute la requête | code |
| V10 | `length()` ne compte pas les octets de continuation. Une borne en caractères (`length(body) <= 100000`) ne borne donc pas les octets d'un texte invalide. `length(CAST(c AS BLOB))` charge la valeur, alors que `octet_length(c)` sur une colonne la mesure « from metadata » sans la lire | `migrations/V2`, `V1` ; https://www.sqlite.org/lang_corefunc.html#octet_length |
| V11 | Taille maximale légitime d'une ligne de texte : `notes.body` 100 000 caractères, au plus 400 000 octets (Rust) ; `settings.value` et `widget_instances.config` au plus 65 536 caractères (262 144 octets). Toute ligne légitime fait moins de 410 000 octets | `V1`, `V2`, `data/validate.rs` |
| V12 | Le front a une liste fermée `ARCHIVE_PROBLEMS`. Texte de `integrity_failed` : « la base est endommagée. » | `core/backup/backup.types.ts` l. 69, `fr.json` l. 1536 |
| V13 | `futures-util` n'est pas une dépendance directe. Toutes les tables ont un `rowid`, mais un `rowid` forgé peut être négatif, jusqu'à `i64::MIN`. Toutes les tables utilisateur actuelles ont au moins une colonne `TEXT` (`created_at`/`updated_at` ou équivalent) | `Cargo.toml` ; V5 ; revue |
| V14 | Fonctions de test privées de `validate_tests.rs` : `db_bytes` (l. 33, `foreign_keys(false)`), `archive` (l. 103), `try_extract` (l. 155, vérifie que rien n'est écrit hors de `dest` et que `dest` disparaît en cas d'échec), `refused` (l. 167), `db_archive` (l. 178). Signature de `test_support::make_database` : `(path, up_to, with_sample_rows)` | `validate_tests.rs`, `test_support.rs` l. 21 |
| V15 | `capability_tests.rs` exempte `backup/validate.rs` à cause de l'étape 5b, dans `app_launcher_sql_stays_in_apps_module` (l. 853) et `goal_sql_stays_in_data_goals` (l. 1063) ; le commentaire l. 1048 cite 5b. Les deux gardes exemptent les fichiers `*_tests.rs` mais lisent `test_support.rs` comme du code de production | `capability_tests.rs` l. 842-869, 1047-1079 |
| V16 | `restore.rs::copy_raw_file` (l. 348) et `validate.rs::corruption` (l. 265) sont privées | code |

### 1.2 Supposé
| # | Supposition | Vérifiée par |
|---|---|---|
| S3 | sqlx-sqlite 0.8.6 avec les options par défaut ne fixe pas `journal_mode` et ne lance pas `optimize` à la fermeture (confirmé par la revue ; de toute façon seule la copie serait touchée). *Amendement (lot dépendances, 2026-12-29)* : le projet est en sqlx 0.9.1 ; à revérifier sur 0.9.1 si ce point redevient critique | — |
| S4 | Pour une base réaliste (quelques Mio, ~20 000 lignes), le surcoût total reste sous 1 s. Pour 1 Gio forgé, il est de l'ordre de la minute, mais borné | CA-RC2-5 |
| S5 | On peut forger une base UTF-16 qui passe les étapes 1 à 4 (`PRAGMA encoding = 'UTF-16le'` avant toute table) | CA-RC1-5. Sinon : test unitaire de la garde seule, écart rapporté |
| S6 | `octet_length` existe dans la SQLite embarquée (fonction ajoutée en 3.43.0 ; `libsqlite3-sys` 0.30.1 embarque la 3.46, constaté en AL2 ; *Amendement (lot dépendances, 2026-12-29)* : `libsqlite3-sys` 0.40.0 embarque la 3.54.1) et ne charge pas la valeur d'une colonne | Le test de plafond de RC1 passe, et `SELECT sqlite_version()` dans le rapport. Si c'est faux : **s'arrêter et rapporter** |

---

## 2. Décisions (préfixe C)

| # | Question | Options | Décision | Qui |
|---|---|---|---|---|
| **C1** | Signalement d'une ligne invalide | a) `integrity_failed`, table et colonne dans le journal seulement ; b) nouveau problème `invalid_data` ; c) b avec la table | **a** (validée) : aucun changement du front | **Marius** |
| **C2** | Lecture tolérante ligne par ligne pour les autres tables | a) hors périmètre ; b) l'étendre | **a** (validée) | **Marius** |
| C3 | Comment vérifier les `CHECK` | a) requêtes explicites générées depuis le DDL ; b) **copie privée en écriture + `quick_check`** ; b′) mémoire ; b″) base préparée en `rw` + `query_only` ; c) réinsertion dans une base de confiance | **b** (§3) | architecte |
| C4 | Étape 5b (`app_launchers`, `goals`) | garder ou **retirer** | **Retirer** l'appel de `validate.rs` et les exemptions de `capability_tests.rs` (V15) : c'est une copie manuelle de V10 qui peut diverger. `COUNT_INVALID_SQL` reste pour `goal_list`, les tests forgés restent | architecte |
| C5 | Bornes du texte | Plafond de 1 Mio par ligne par `octet_length`, colonnes `TEXT` et `BLOB` (étape 4c, avant toute évaluation de contrainte) ; pages UTF-8 de 32 lignes (5c) | Au pire 32 Mio en mémoire ; aucune dépendance ajoutée. Plafond très au-dessus du maximum légitime (V11) | architecte |
| C6 | Encodage | `PRAGMA encoding` ≠ `UTF-8` → `unexpected_schema` | Homebase ne crée que des bases UTF-8 (`VACUUM INTO` conserve l'encodage) | architecte |
| C7 | Copie de fichier | Réutiliser `copy_raw_file` (V16) ou écrire une copie locale | **Copie locale dans `rows.rs`** (`create_new` + `io::copy`, **sans** `sync_all`) : la copie est jetable et n'a pas besoin d'être durable, contrairement à `copy_raw_file`, qui reste telle quelle | architecte |
| C8 | Erreurs SQLite des nouvelles étapes | Passer toutes les erreurs par `corruption()`, rendue `pub(super)` et étendue au code primaire **18** (`SQLITE_TOOBIG`) | Les codes 11, 18 et 26 donnent `integrity_failed`. Une valeur trop grande est forcément forgée et doit être refusée, jamais remonter en `database` | architecte |
| C9 | Emplacement des aides de test | Voir §8 | Fixture saine et cas forgés dans `rows_tests.rs`, pas dans `test_support.rs`, que les gardes de V15 liraient comme du code de production | architecte |

---

## 3. Pourquoi la copie privée (C3)
- **a) Requêtes explicites** : il faudrait extraire les `CHECK` du DDL (chaînes, commentaires, parenthèses) et reproduire la sémantique de SQLite (un `NULL` passe, le résultat est converti en `NUMERIC`). Rejeté.
- **b′) Mémoire** : jusqu'à 1 Gio de RAM, et un `sqlite3_deserialize` en écriture demande de l'`unsafe`. Rejeté.
- **b″) Base préparée en `rw` + `query_only`** : on ouvrirait en écriture le fichier qui sera installé, ce que la ROADMAP exclut. Un en-tête WAL y créerait aussi `-wal`/`-shm`, et le contrôle de contenu exact du démarrage échouerait (V7). Rejeté.
- **c) Réinsertion** : elle convertit les types `STRICT` (`'12'` devient `12`), coûte autant qu'une copie et ajoute un `ATTACH`. L'étape 4 garantit déjà un schéma identique au nôtre, donc rien n'est gagné. Rejeté.
- **b) retenue** : environ 60 lignes, et c'est SQLite qui fait la vérification.
  - Le principe est respecté : le fichier installé n'est jamais ouvert en écriture et son SHA-256 est revérifié au démarrage. La copie est jetable, privée, jamais installée, toujours supprimée.
  - C'est sûr parce que la copie intervient **après** l'étape 4 : seuls nos `CHECK` et nos index sont évalués, puisqu'il n'y a ni déclencheur ni vue (V5). `quick_check` n'exécute aucun déclencheur.
  - Coût : une copie de la taille de la base, sur le même volume.

---

## 4. Ordre de l'inspection (`inspect`, `backup-restore.md` §4.7 étape 9)

Pour toutes les nouvelles étapes :
- les erreurs SQLite passent par `corruption()` (C8) ;
- les erreurs d'E/S restent `disk_full`/`io` ;
- une `TextFault` est journalisée, puis donne `integrity_failed`.

1. **Étapes 1 à 4** : inchangées.
2. **4b** : `PRAGMA encoding`, lu sur la connexion d'inspection. Une valeur autre que `UTF-8` → `unexpected_schema`.
3. **4c** : `check_row_sizes`. Une ligne de plus de `MAX_ROW_BYTES` → `integrity_failed`. Cette étape couvre les colonnes `TEXT` et `BLOB` (`trusted_sized_columns`, *Amendement (revue de fin de phase 3, 2026-12-29)*). Elle passe **avant** 5 et 5b, pour qu'aucune contrainte (`json_valid(theme)`, `length(body)`…) ne s'évalue sur une valeur énorme.
4. **5** : inchangée (`foreign_key_check`).
5. **5b** (remplace l'actuelle) : `check_constraints_on_copy`. Un résultat de `quick_check` autre que `ok` → `integrity_failed`.
6. **5c** : `scan_text`, sur la connexion d'inspection. Texte invalide → `integrity_failed`.
7. **6** : inchangée.

---

## 5. Interfaces (nouveau module `backup/rows.rs`, déclaré dans `backup/mod.rs`)

```rust
/// Step 5b: CHECK, NOT NULL and STRICT types of every row, by `PRAGMA quick_check` on a private
/// writable copy of `db` at `<db dir>/.inspect/homebase.db`. The archive and `db` are never
/// opened for writing; the copy and its companions are always removed.
pub(super) async fn check_constraints_on_copy(db: &Path) -> Result<(), BackupError>;

/// Tables of the trusted schema at `version`: an in-memory database built from `db::migrations()`
/// like `expected_schema` (`_sqlx_migrations` included, `sqlite_%` excluded), read by
/// `text_columns_of`.
pub(super) async fn trusted_text_columns(version: i64) -> Result<Vec<TextColumns>, BackupError>;
/// Columns whose declared type is `TEXT` (ASCII case-insensitive, `pragma_table_xinfo`) of every
/// table of `conn` (`sqlite_%` excluded). Tables without a TEXT column are left out.
/// Order: table name, then `cid` (deterministic). Only ever called on a trusted database.
pub(super) async fn text_columns_of(conn: &mut SqliteConnection) -> Result<Vec<TextColumns>, BackupError>;
pub(super) struct TextColumns { pub table: String, pub columns: Vec<String> }

pub(super) const MAX_ROW_BYTES: i64 = 1_048_576;
pub(super) const TEXT_SCAN_PAGE_ROWS: i64 = 32;
#[derive(Debug, PartialEq, Eq)]
pub(super) enum TextFault { RowTooLarge { table: String }, InvalidUtf8 { table: String, column: String } }

/// Columns declared `TEXT` or `BLOB` of the trusted schema (revue de fin : le plafond couvre aussi
/// les BLOB, pour qu'une icône ou un checksum forgé géant soit refusé avant `quick_check`).
pub(super) async fn trusted_sized_columns(version: i64) -> Result<Vec<TextColumns>, BackupError>;

/// Step 4c, on `trusted_sized_columns`: per table, `SELECT count(*) FROM "t" WHERE
/// coalesce(octet_length("c1"), 0) + … > ?1`. No value is loaded. `Ok(Some(_))` names the first
/// table at fault.
pub(super) async fn check_row_sizes(conn: &mut SqliteConnection, tables: &[TextColumns])
    -> Result<Option<TextFault>, BackupError>;

/// Step 5c: per table, keyset pages. The first page is `SELECT rowid, CAST("c1" AS BLOB), …
/// FROM "t" ORDER BY rowid LIMIT 32`. The next ones add `WHERE rowid > ?1` (last rowid seen).
/// The scan stops after a page of fewer than 32 rows. Each non-null value goes through
/// `std::str::from_utf8`. `Ok(Some(_))` names the first table and column at fault.
pub(super) async fn scan_text(conn: &mut SqliteConnection, tables: &[TextColumns])
    -> Result<Option<TextFault>, BackupError>;
```

### 5.1 Copie et connexion (`check_constraints_on_copy`)
1. `fs::create_dir(<db dir>/.inspect)`, qui échoue si le dossier existe déjà.
2. Créer le garde `Drop`, qui supprime `.inspect` par `remove_with_retry`. Il est créé **juste après** le dossier, donc **avant** la copie et la connexion, et déclaré avant la connexion pour être détruit après elle.
3. Copier vers `.inspect\homebase.db` (C7 : `OpenOptions::create_new`, `io::copy`, sans `sync_all`). Le nom `.inspect` ne peut pas entrer en collision avec une entrée d'archive (liste blanche §4.7.5).
4. Ouvrir la connexion : `filename(copy)`, `read_only(false)`, `create_if_missing(false)`, `foreign_keys(false)`, pragmas `trusted_schema=OFF`, `ignore_check_constraints=OFF` (explicite, V2), `cell_size_check=ON`, `mmap_size=0`, `query_only=ON`.
5. `PRAGMA quick_check` doit renvoyer une ligne unique `ok`. Sinon : journaliser au plus 5 lignes du résultat (des noms seulement, V2), puis `integrity_failed`.
6. `conn.close()`, puis suppression explicite de `.inspect`. Sur le chemin du succès, un échec de suppression **renvoie l'erreur** (`io`) : avec ce dossier, `dest` serait refusé au démarrage (V7). L'appelant supprime alors `dest`.

### 5.2 SQL du texte (4c, 5c)
- Les noms de tables et de colonnes viennent **uniquement** de `trusted_text_columns`, jamais de l'archive. Ils sont écrits entre guillemets doubles (`"` doublé).
- Seuls le plafond et le dernier `rowid` sont liés en paramètre.
- Journal : `backup: oversized text row in <table>` ou `backup: invalid UTF-8 in <table>.<column>`, jamais de contenu.

### 5.3 Autres modifications
- **`validate.rs`** :
  - `corruption()` devient `pub(super)` et couvre les codes 11, 18 et 26 (C8) ;
  - supprimer le bloc 5b `app_launchers` (SQL en dur, commentaire compris : la garde l. 842 ne l'exempte plus) et l'appel à `COUNT_INVALID_SQL` ;
  - ajouter 4b, 4c, 5b et 5c.
- **`data/goals.rs`** : commentaires seulement (en-tête, `goal_sane!`) ; ne plus citer l'étape 5b.
- **`validate_tests.rs`** : le commentaire de `a_forged_goal_row_of_the_wrong_type_is_refused` indique un refus en étape 1 (V2), plus en 5b.
- **`capability_tests.rs`** :
  - retirer `|| path.ends_with("/src/backup/validate.rs")` aux l. 853 et 1063 ;
  - commentaire l. 1048 : « lives in `src/data/goals.rs` only » ;
  - `rows.rs` ne contient le mot `app_launchers` nulle part, commentaires compris, et aucun motif SQL de `goals`. Les deux gardes le vérifient sans exemption.

---

## 6. Cas limites
| # | Cas | Comportement |
|---|---|---|
| CL1 | Archive v1 à v10 | La copie porte `expected_schema(v)`. 4c suit `trusted_sized_columns(v)` (`TEXT` et `BLOB`), 5c suit `trusted_text_columns(v)` (`TEXT` seul) |
| CL2 | `CHECK` qui vaut `NULL` | Accepté, comme pour un `INSERT` chez nous. `GOAL_SANE_SQL`, plus strict, ne sert plus qu'à `goal_list` |
| CL3 | Base d'archive en mode WAL (en-tête) | La copie en écriture crée `-wal`/`-shm` dans `.inspect\`, qui est supprimé. La base préparée n'est jamais touchée |
| CL4 | Disque plein pendant la copie | `disk_full` ; `dest` supprimé |
| CL5 | Arrêt brutal pendant l'inspection | `.inspect\` reste dans `restore-staging.tmp\` ou `.incoming\check\`, nettoyés au démarrage (V7) |
| CL6 | Annulation (future abandonnée) | L'inspection tourne sur un fil bloquant qui continue. Sous Windows, `DestGuard` peut échouer sur un fichier encore ouvert. Les restes sont supprimés au démarrage suivant, et `restore-staging.tmp\` aussi au début de la prochaine préparation (V7). Jamais d'installation : rien n'est renommé en `restore-pending\` |
| CL7 | Antivirus qui retient la copie | `remove_with_retry`. Si l'échec persiste sur le chemin du succès : `io`, pas de restauration |
| CL8 | Base UTF-16 | `unexpected_schema` (4b) |
| CL9 | Texte valide avec NUL, emoji ou caractères astraux | Accepté par 5c ; les `CHECK` traitent NUL là où il est interdit |
| CL10 | Texte invalide dans une colonne `TEXT` : `X'C3'`, surrogat `X'EDA080'`, surlong `X'C080'`, > U+10FFFF `X'F4908080'`, continuation seule `X'80'` | `integrity_failed` (5c) |
| CL11 | Ligne de plus de 1 Mio de texte (octets de continuation qui passent `length()`, V10) | `integrity_failed` en 4c (colonnes `TEXT` ou `BLOB`). `octet_length` ne charge pas la valeur (S6), et aucune contrainte ne l'a encore évaluée |
| CL12 | Valeur au-delà de `SQLITE_MAX_LENGTH` (`SQLITE_TOOBIG`) à n'importe quelle étape | `integrity_failed` par `corruption()` (C8) |
| CL13 | `rowid` négatifs, jusqu'à `i64::MIN` | Lus : la première page n'a pas de borne basse |
| CL14 | Colonnes `BLOB` (`icon_png`, `checksum`) | Non balayées ; un type faux est refusé en étape 1 (V2) |
| CL15 | Doublons, clés `UNIQUE` | Étape 1 (`integrity_check` vérifie les index, même en lecture seule) |
| CL16 | « Restaurer depuis un fichier » | L'archive est validée **deux fois**, au choix du fichier (`external.rs`) puis à la restauration. La copie, `quick_check` et les balayages sont donc payés deux fois. Accepté : c'est rare et borné par S4 |
| CL17 | Base vivante restaurée avant ce correctif avec une ligne invalide | Non détectée (C2) |
| CL18 | Changement d'heure, fuseaux, hors-ligne, conflits de synchronisation, suppression | Sans objet : aucune date calculée, mono-poste, rien n'est supprimé hors du dossier de travail |

---

## 7. Sécurité
- Ni l'archive ni la base installée ne sont jamais ouvertes en écriture. La copie est un brouillon privé, ouvert avec `query_only`. Son schéma, vérifié identique au nôtre, garantit que seules nos expressions sont évaluées.
- Aucune valeur de l'archive n'entre dans le texte SQL : les identifiants viennent de la base de confiance, le plafond et `rowid` sont liés en paramètre.
- Le déni de service est borné :
  - par `MAX_DB_BYTES` ;
  - par le plafond par ligne, vérifié sans charger les valeurs et avant les contraintes ;
  - par les pages de 32 lignes ;
  - par le nombre de parcours de chaque table : deux pour le texte et les `BLOB` (agrégat 4c, pages 5c), plus `integrity_check`, `foreign_key_check` et `quick_check` sur la copie.
- Journal : noms et nombres seulement, aucun contenu ni chemin.
- Moins de SQL recopié à la main (C4) ; les gardes de `capability_tests.rs` se resserrent (V15).
- Hors modèle (inchangé) : un logiciel local qui modifierait `dest` pendant l'inspection.

---

## 8. Lots (depuis `F:/Marius/Projects/homebase`, lettre de lecteur en **majuscule**)

Commandes de chaque lot : `npm run rust:fmt:check`, `npm run rust:lint`, `npm run rust:test`, puis `npm run format:check`, `npm run lint`, `npm run test`.

**Emplacement des tests (C9, les deux lots)** :
- **`backup/rows_tests.rs`** (`#[cfg(test)] mod rows_tests;` dans `backup/mod.rs`) :
  - les tests unitaires des fonctions de `rows.rs` ;
  - les aides partagées, déclarées `pub(super)` :
    - `make_healthy_database(path)` : `make_database(path, supported_schema_version(), false)`, puis une ligne valide par table utilisateur, parents d'abord. L'insertion se fait sur une connexion avec **`CHECK` et clés étrangères actifs** (`foreign_keys(true)`, `journal_mode(Delete)`). On vérifie ensuite que `foreign_key_check` est vide et que `quick_check` renvoie `ok` : la fixture prouve ainsi elle-même qu'elle est valide ;
    - `forge(path, sql)` : connexion `foreign_keys(false)`, `journal_mode(Delete)`, `PRAGMA ignore_check_constraints = ON`, puis `raw_sql`, puis fermeture, comme `db_bytes` ;
    - `forged_check_cases() -> Vec<(&'static str, String)>` : (table, SQL).
- **`backup/validate_tests.rs`** : les tests de bout en bout. Ils passent par les aides privées existantes `archive`, `try_extract` et `refused`, et construisent leurs octets par `make_healthy_database` + `forge` + `fs::read`, sur le modèle de `a_forged_goal_row_of_the_wrong_type_is_refused`. Aucune aide n'est déplacée.
- **Pas dans `test_support.rs`** : ce fichier n'est pas un `*_tests.rs`, et les gardes de V15 y verraient du SQL `app_launchers`/`goals`.

### RC1 : contraintes sur copie privée, encodage, plafond de taille, retrait de 5b
Fichiers :
- **créés** : `rows.rs` (`check_constraints_on_copy`, `trusted_text_columns`, `text_columns_of`, `check_row_sizes`, `TextColumns`, `TextFault`, constantes) et `rows_tests.rs` ;
- **modifiés** : `backup/mod.rs`, `validate.rs` (4b, 4c, 5b, retrait, `corruption`), `data/goals.rs` (commentaires), `validate_tests.rs` et `capability_tests.rs` (§5.3).

Tests, dans `rows_tests.rs` :
1. `every_user_table_has_a_forged_check_case` : les tables de `forged_check_cases()` sont exactement les tables utilisateur de `expected_schema(supported)`, hors `sqlite_%` et `_sqlx_migrations`.
2. `trusted_text_columns(supported)` :
   - même résultat sur deux appels, trié par table puis `cid` ;
   - contient `goals.title`, `notes.body` et `_sqlx_migrations.description` ;
   - ne contient ni `app_launchers.icon_png` (le test peut écrire `"app_launchers"`, il est exempté), ni aucune colonne `INTEGER` ;
   - contient les 18 tables utilisateur et `_sqlx_migrations` (V13).
3. `text_columns_of`, sur une base en mémoire de test (`CREATE TABLE t (a text, n INTEGER) STRICT; CREATE TABLE u (n INTEGER) STRICT`) :
   - `t.a` est retenu malgré la minuscule ;
   - `u` est absente.
4. **Gardes de schéma** :
   - dans les tables utilisateur `STRICT`, tout type déclaré appartient à {`TEXT`, `INTEGER`, `BLOB`} ;
   - aucune colonne d'aucune table de confiance ne s'appelle `rowid`, `oid` ou `_rowid_` (insensible à la casse), puisque 5c pagine par `rowid`.
5. `check_row_sizes` :
   - `notes.body` = `'A'` suivi de 1 048 576 octets `0x80` (`unhex(replace(hex(zeroblob(N)), '00', '80'))`, forgé) → `Some(RowTooLarge { table: "notes" })` ;
   - une note de 100 000 emoji (400 000 octets) → `None` (S6).

Tests, dans `validate_tests.rs` :

6. `a_row_breaking_a_check_is_refused_in_every_table` : pour chaque cas de `forged_check_cases()`, fixture saine + `forge` → `integrity_failed`. Les cas ne modifient que des colonnes non clés des lignes saines, pour que l'étape 5 passe. Le jeu inclut au moins :
   - les `CHECK` venus d'`ALTER` : `dashboards.icon = 'BAD!'`, `dashboards.theme = '[]'`, `todos.important = 2` ;
   - `todos.rrule` sans `due_on` ;
   - des `CHECK` de table : `net_targets` avec `kind = 'feed'` et `scope = 'lan'`, `time_sessions` avec `end_reason = 'completed'` et `ended_at` ≠ `ends_at` ;
   - `feed_filters.authors = 'x'` et `reminder_deliveries.outcome = 'x'`.
7. Les tests existants `a_forged_app_launcher_row_breaking_a_check_is_refused`, `a_forged_goal_row_breaking_a_check_is_refused` et `a_forged_goal_row_of_the_wrong_type_is_refused` passent **sans modification de leurs cas**.
8. `healthy_archives_of_every_version_are_accepted` : pour v de 1 à `supported`, `make_database(path, v, true)` → archive acceptée. `make_healthy_database` → archive acceptée.
9. Anciennes versions, sur `make_database(path, v, true)` + `forge` :
   - v = 6 : `UPDATE dashboards SET icon = 'BAD!'` → `integrity_failed` ;
   - v = 9, sans table `goals` : un `INSERT` dans `net_targets` avec `kind = 'feed'` et `scope = 'lan'` → `integrity_failed`.
10. `the_staged_database_is_never_written` : après acceptation, le SHA-256 de `dest\homebase.db` est égal à celui du manifeste, et `dest` contient exactement `manifest.json`, `homebase.db` et les images (ni `.inspect`, ni `-wal`, `-shm` ou `-journal`). Même vérification avec une base d'archive en mode WAL.
11. `a_utf16_database_is_refused` → `unexpected_schema` (S5).
12. `an_oversized_text_row_is_refused` : archive avec la note de 1 Mio + 1 octet du test 5 → `integrity_failed`.

Critères :
- **CA-RC1-1** Commandes du lot vertes, y compris les deux gardes de `capability_tests.rs` sans exemption de `validate.rs`.
- **CA-RC1-2** Tests 1, 6, 7 et 9 verts.
- **CA-RC1-3** Test 8 vert.
- **CA-RC1-4** Les recherches suivantes ne renvoient rien :
  - `rg -n "app_launchers WHERE NOT|COUNT_INVALID_SQL" apps/desktop/src-tauri/src/backup` ;
  - `rg -n "app_launchers" apps/desktop/src-tauri/src/backup/rows.rs apps/desktop/src-tauri/src/backup/validate.rs` ;
  - `rg -n "validate\.rs" apps/desktop/src-tauri/src/capability_tests.rs`.

  Et `rg -n "read_only\(false\)|query_only" apps/desktop/src-tauri/src/backup --glob '!*_tests.rs'` ne trouve que `rows.rs`.
- **CA-RC1-5** Tests 2 à 5 et 10 à 12 verts. `sqlite_version()` est cité dans le rapport (S6).
- **CA-RC1-6** Aucun `unsafe` ni dépendance ajoutés (`git diff -- apps/desktop/src-tauri/Cargo.toml` vide).

### RC2 : balayage UTF-8
Fichiers : `rows.rs` (`scan_text`), `rows_tests.rs`, `validate.rs` (5c), `validate_tests.rs`.

Tests, dans `rows_tests.rs`. `scan_text` est appelé sur une connexion en lecture seule ; le forgeage passe par `forge` :
1. `every_text_column_with_invalid_utf8_is_reported` : pour **chaque** couple (table, colonne) de `trusted_text_columns(supported)`, fixture saine puis `UPDATE … SET "<col>" = CAST(X'41C3' AS TEXT)` → `Some(InvalidUtf8 { table, column })`. Une colonne ajoutée plus tard est couverte d'office.
2. Les séquences de CL10 dans `goals.title` sont toutes signalées. Les valeurs valides (`'é'`, emoji, `'a' || char(0) || 'b'`) donnent `None`.
3. **Pagination** (table `shortcuts`, 100 lignes saines) :
   - une ligne invalide en 70ᵉ position est signalée ;
   - une ligne invalide forgée au `rowid` -5 est signalée ;
   - une autre au `rowid` `-9223372036854775808` (`i64::MIN`) est signalée ;
   - exactement 32 et 64 lignes saines → `None` (fin de pages exacte).

Tests, dans `validate_tests.rs` :

4. Archives de bout en bout, refusées en `integrity_failed` : `goals.title = CAST(X'41C3' AS TEXT)`, puis `notes.body` invalide. Ces deux valeurs passent les `CHECK`.
5. **Charge** : 5 000 `todos`, 5 000 `reminders`, 10 000 `reminder_deliveries`, 500 `feed_items`, 20 notes de 100 000 caractères et 200 `goals` → acceptés ; le temps est imprimé.

Critères :
- **CA-RC2-1** Commandes du lot vertes.
- **CA-RC2-2** Tests 1 à 4 verts.
- **CA-RC2-3** Dans `rows.rs`, chaque `format!` de SQL n'interpole que des identifiants issus de `TextColumns`, entre guillemets (vérifié par le reviewer).
- **CA-RC2-4** Aucune dépendance ajoutée.
- **CA-RC2-5** Le temps du test 5 en debug figure dans le rapport. Au-delà de 10 s : **s'arrêter et rapporter** (S4).

Rapport attendu à chaque lot : fichiers, résultats des commandes, S3 à S6 confirmées ou non, écarts. Revue `reviewer` à la fin de RC2.

---

## 9. Vérifications manuelles (Marius, `npm run dev`)
- **M-RC-1** Réglages › Sauvegardes › « Restaurer depuis un fichier » : choisir la dernière sauvegarde manuelle réelle. Elle doit être acceptée et le résumé s'afficher. Annuler ensuite. Une vraie base ne doit pas être refusée à tort.
- **M-RC-2** Restaurer jusqu'au bout la sauvegarde quotidienne la plus récente : redémarrage, données intactes. La validation dure au plus quelques secondes.

---

## 10. Décisions pour Marius (tranchées le 2026-12-29 : C1 = a, C2 = a)
| # | Recommandation | Si Marius choisit autrement |
|---|---|---|
| C1 | Garder « la base est endommagée. » (`integrity_failed`), table seulement dans le journal | b : variante `InvalidData` dans `ArchiveProblem`, entrée `invalid_data` dans `ARCHIVE_PROBLEMS` et `fr.json`, test de sérialisation ; c : en plus, champ `table` borné à la liste de confiance |
| C2 | Pas de lecture tolérante hors `goals` | Lot RC3 : lecture en `CAST(… AS BLOB)` et décodage ligne par ligne dans chaque module de lecture, sur le modèle de `goals.rs` |

---

## 11. Risques
- **RC-R1** Espace disque temporaire égal à la taille de la base (1 Gio au plus) pendant la validation, doublé en séquence sur le chemin « depuis un fichier » (CL16). En cas de manque : `disk_full` explicite, rien n'est laissé derrière, sauf après une annulation ou un arrêt brutal, où le démarrage nettoie.
- **RC-R2** Une future migration qui mettrait une fonction non « innocuous » dans un `CHECK` ferait refuser toutes les archives. Le test 8 de RC1 le détecte en CI.
- **RC-R3** Une base déjà vivante n'est pas revérifiée (C2, CL17).

---

## 12. Amendements (appliqués le 2026-12-29 par l'orchestrateur)
- **`docs/ROADMAP.md`, phase 3** : remplacer l'item « (O→S) Sauvegardes : contraintes `CHECK`… » par « (O) Mini-spec `docs/specs/backup-restore-checks.md` » (cochée), suivie de deux lignes :
  - `(S) Lot RC1 : CHECK revérifiés sur copie privée, encodage UTF-8, plafond de taille, retrait de l'étape 5b` ;
  - `(S) Lot RC2 : balayage UTF-8 des colonnes TEXT à la restauration`.
- **`docs/specs/backup-restore.md`** :
  - **D1 (l. 107-110)** : « Trois réglages » devient « Quatre réglages ». Ajouter : « **Copie de contrôle** (jetable, `<dest>\.inspect\homebase.db`, jamais installée) : `read_only(false)`, `create_if_missing(false)`, `foreign_keys(false)`, pragmas `trusted_schema=OFF`, `ignore_check_constraints=OFF`, `cell_size_check=ON`, `mmap_size=0`, `query_only=ON`. Seulement `PRAGMA quick_check` (spec backup-restore-checks). »
  - **§4.7 étape 9 (l. 356)** : l'en-tête « ne fait que des `SELECT` » vaut pour la connexion d'inspection. Ajouter : « l'étape 5b ouvre en écriture une **copie privée**, jamais `dest\homebase.db` ».
  - **§4.7 étapes** : ajouter 4b (encodage), 4c (plafond `octet_length` sur `TEXT` et `BLOB`), 5b (copie + `quick_check`) et 5c (UTF-8), avec la mention « *Amendement (spec backup-restore-checks, 2026-12-29)* ».
  - **§4.7 étape 1** : préciser qu'en lecture seule, `integrity_check` vérifie `NOT NULL` et les types `STRICT`, mais pas les `CHECK` (V1, V2).
- **`docs/adr/002-data-layer.md` l. 116 (Restauration)** : après « `integrity_check` », ajouter « contraintes `CHECK` revérifiées par `quick_check` sur une copie privée jetable (jamais la base installée), encodage UTF-8 exigé, textes UTF-8 valides et bornés ».
- **`docs/SECURITY-NOTES.md`** :
  - « Lancement d'applications », l. 124-131 : remplacer les deux puces par « Restauration : tous les `CHECK` de toutes les tables sont revérifiés par SQLite (`quick_check` sur une copie privée en écriture ; spec backup-restore-checks) ; une ligne forgée mais bien formée reste protégée par le sceau. » ;
  - « Objectifs », l. 152-154 : l'étape 5b devient la vérification générique ;
  - « Objectifs », l. 159-162 : remplacer par « Toute colonne `TEXT` en UTF-8 invalide ou démesurée fait refuser l'archive ; la lecture tolérante ne reste que dans `goal_list` (C2). »
- **`docs/specs/app-launchers.md` §16.7** et **`docs/specs/goals-widget.md` §4.4** : ajouter une note « contrôle explicite remplacé par la vérification générique (spec backup-restore-checks, C4) ».
- **`docs/specs/goals-widget.md` §4.5 l. 241** : « atteint l'étape 5b » devient « est refusée dès l'étape 1 (`integrity_check` contrôle les types `STRICT`, spec backup-restore-checks V2) ».
