# Mini-spec : vérification des lignes à la restauration (CHECK, UTF-8)

- **Statut** : proposée (C1 et C2 à trancher par Marius, §10)
- **Date** : 2026-12-29
- **Auteur** : architect (Opus)
- **Destinataire** : `implementer` (Sonnet), en **deux lots Rust** (§8) : RC1 (contraintes sur copie privée, encodage, retrait de l'étape 5b), RC2 (balayage UTF-8 des colonnes `TEXT`). Chaque lot lit aussi `CLAUDE.md` (Sécurité), `docs/specs/backup-restore.md` §4.7 et §4.8, `docs/specs/app-launchers.md` §16.6-16.7, `docs/specs/goals-widget.md` §4.4-4.5.
- **ROADMAP** : phase 3, « (O→S) Sauvegardes : contraintes `CHECK` non revérifiées à la restauration… ».
- **Hors périmètre** : lecture tolérante des tables autres que `goals` (C2) ; contrôle de la base vivante au démarrage ; import de configuration JSON (déjà validé champ par champ) ; contenu de `sqlite_stat1/4` ; tout changement du front (sauf si C1 = b).

> Règle : ne pas improviser. Si une supposition (§1.2) se révèle fausse, ou si un critère ne peut pas être tenu sans s'écarter de cette spec, **s'arrêter et rapporter**.

---

## 0. En bref
1. **Contraintes** : après la comparaison de schéma, la base de l'archive est **copiée octet pour octet** dans un dossier de travail privé (`<dest>\.inspect\`). Cette copie est ouverte **en écriture** (`query_only=ON`, `trusted_schema=OFF`), on y lance `PRAGMA quick_check`, puis elle est supprimée. SQLite y vérifie lui-même **tous** les `CHECK` de toutes les tables, à toutes les versions de schéma, sans liste recopiée à tenir à jour. Ni l'archive ni la base préparée (`dest\homebase.db`) ne sont jamais ouvertes en écriture.
2. **UTF-8** : chaque colonne déclarée `TEXT` dans le schéma de confiance est lue en octets (`CAST(… AS BLOB)`), par pages de 32 lignes, et validée par `std::str::from_utf8`, le même décodage que sqlx. Une ligne de plus de 1 Mio de texte est refusée.
3. **Encodage** : `PRAGMA encoding` doit valoir `UTF-8`. Une base UTF-16 passe la validation aujourd'hui (voir V8).
4. L'étape 5b actuelle (`app_launchers`, `goals`) est **retirée** : la vérification générique la couvre. Ses tests restent et passent par le nouveau chemin. Le signalement reste `integrity_failed` (C1) ; la table fautive n'apparaît que dans le journal.

---

## 1. Contexte

### 1.1 Faits vérifiés
| # | Fait | Source |
|---|---|---|
| V1 | Dans `sqlite3AddCheckConstraint`, l'expression d'un `CHECK` n'est conservée que si `!sqlite3BtreeIsReadonly(...)` ; sinon elle est supprimée dès l'analyse du schéma. Sur une connexion `read_only`, il n'y a donc **aucun** `CHECK` à vérifier, quel que soit le pragma utilisé. Même cause pour `ATTACH` en lecture seule | SQLite 3.46.0 `src/build.c` |
| V2 | `integrity_check` et `quick_check` vérifient `NOT NULL` (« NULL value in %s.%s ») et les types `STRICT` (« non-%s value in %s.%s »). Ce contrôle ne dépend pas du mode lecture seule : l'étape 1 actuelle refuse donc **déjà** une ligne de type faux. Les `CHECK` y sont vérifiés si `pTab->pCheck` existe (« CHECK constraint failed in %s »). Les messages ne contiennent que des noms, jamais de valeur | SQLite 3.46.0 `src/pragma.c` |
| V3 | `quick_check` = `integrity_check` sans les contrôles `UNIQUE` ni la cohérence des index ; il est en O(N) au lieu de O(N log N) | https://www.sqlite.org/pragma.html#pragma_quick_check |
| V4 | Constaté en AL2 : sur une connexion en écriture, `integrity_check` signale bien une violation de `CHECK` | `app-launchers.md` §16.6 |
| V5 | Les 18 tables utilisateur de V1 à V11 sont `STRICT` ; aucun `TRIGGER`, `VIEW`, table virtuelle, `WITHOUT ROWID` ni `AUTOINCREMENT`. Les `CHECK` ajoutés par `ALTER TABLE ADD COLUMN` (V4, V5, V6) sont réécrits dans le `CREATE TABLE` de `sqlite_schema` | `migrations/*.sql` ; `dashboard-theme.md` V17 |
| V6 | `MAX_DB_BYTES` = 1 Gio ; la base de l'archive est extraite dans `dest` (`restore-staging.tmp\` ou `.incoming\check\`) | `backup/mod.rs` l. 49 ; `restore.rs` l. 233 ; `external.rs` l. 193 |
| V7 | Au démarrage, `restore-pending\` doit contenir **exactement** le manifeste et les fichiers listés, avec leurs SHA-256. `restore-staging.tmp\` est supprimé et `.incoming\` est vidé | `backup-restore.md` §4.8, démarrage, étapes 1 et 4 |
| V8 | L'encodage de la base n'est contrôlé nulle part. `sqlite_schema` est lu en texte converti en UTF-8, donc une base UTF-16 passe la comparaison de schéma | recherche `encoding` dans `src/` ; `validate.rs::read_schema` |
| V9 | Hors `goals`, toutes les lectures décodent du `String` sqlx : `net/targets/store.rs` (`Raw`), `apps/store.rs` (`try_get`), `data/*`. Une seule valeur en UTF-8 invalide fait échouer toute la requête | code |
| V10 | `length()` ne compte pas les octets de continuation (`10xxxxxx`). Une borne en caractères (`length(body) <= 100000`) ne borne donc pas les octets d'un texte invalide. Seules certaines colonnes ont une borne `length(CAST(… AS BLOB))` | `migrations/V2`, `V1` ; fait établi de la tâche |
| V11 | Taille maximale légitime d'une ligne de texte : `notes.body`, 100 000 caractères et ≤ 400 000 octets (Rust) ; `settings.value` et `widget_instances.config` ≤ 65 536 caractères (≤ 262 144 octets). Toute ligne légitime fait moins de 410 000 octets de texte | `V1`, `V2`, `data/validate.rs` |
| V12 | Le front a une liste fermée `ARCHIVE_PROBLEMS`. Le texte de `integrity_failed` est « la base est endommagée. » | `core/backup/backup.types.ts` l. 69, `fr.json` l. 1536 |
| V13 | `futures-util` n'est pas une dépendance directe : un flux `fetch()` de sqlx demanderait une dépendance de plus. Toutes les tables ont un `rowid` (V5) | `Cargo.toml` |
| V14 | `try_extract` (tests) vérifie déjà que rien n'est écrit hors de `dest` et que `dest` disparaît en cas d'échec | `validate_tests.rs` l. 155 |

### 1.2 Supposé
| # | Supposition | Vérifiée par |
|---|---|---|
| S1 | Les fonctions natives des `CHECK` (`json_valid`, `json_type`, `json_array_length`, `strftime`, `date`, `trim`, `instr`, `char`, `substr`, `replace`, `lower`) restent utilisables avec `trusted_schema=OFF`, car elles sont « innocuous » | CA-RC1-3 (archives saines de v1 à v11 acceptées). Si c'est faux : **s'arrêter et rapporter** |
| S2 | `quick_check` sur la copie signale les `CHECK` comme le fait `integrity_check` (V3) | Cas forgés de CA-RC1-2. Si c'est faux : utiliser `integrity_check` et le noter dans le rapport |
| S3 | Avec les options par défaut, sqlx-sqlite 0.8.6 ne fixe pas `journal_mode` et ne lance pas `optimize` à la fermeture. Sans gravité dans tous les cas : seule la copie serait touchée | Lecture de `sqlx-sqlite-0.8.6/src/options/` dans le registre cargo (rapport) |
| S4 | Pour une base réaliste (quelques Mio, ~20 000 lignes), le surcoût total reste sous 1 s ; pour 1 Gio forgé, il est de l'ordre de la minute, borné | CA-RC2-5 (temps mesuré dans le rapport) |
| S5 | On peut forger une base UTF-16 qui passe les étapes 1 à 4 (`PRAGMA encoding = 'UTF-16le'` avant toute table) | CA-RC1-5. Sinon : test unitaire de la garde seule, écart rapporté |

---

## 2. Décisions (préfixe C)

| # | Question | Options | Recommandation | Qui |
|---|---|---|---|---|
| **C1** | Signalement d'une ligne invalide | a) `integrity_failed` (texte inchangé), table et colonne dans le journal seulement ; b) nouveau problème `invalid_data` (« des données de la base sont invalides : archive modifiée ou forgée. ») ; c) b avec le nom de la table | **a** : Marius ne peut pas réparer une archive, donc le nom de la table ne l'aide pas à agir. « Endommagée » reste juste pour une archive forgée. Aucun changement du front. b coûte une variante Rust, la liste du front, une clé i18n et des tests | **Marius** |
| **C2** | Lecture tolérante ligne par ligne (comme `goals`) pour les autres tables | a) **hors périmètre** ; b) l'étendre aux 17 autres tables | **a** : après cette tâche, une ligne invalide ne peut entrer que par une archive restaurée **avant** le correctif, ou par une modification du fichier sur disque, ce qui est hors modèle (logiciel local aux droits de Marius). b touche une vingtaine de lectures pour un risque résiduel quasi nul. `goal_list` garde sa tolérance | **Marius** |
| C3 | Comment vérifier les `CHECK` | a) requêtes explicites générées depuis le DDL de confiance ; b) **copie privée en écriture + `quick_check`** ; b′) désérialisation en mémoire ; b″) base préparée ouverte en `mode=rw` + `query_only` ; c) réinsertion dans une base de confiance attachée | **b** (§3) | architecte |
| C4 | Étape 5b (`app_launchers`, `goals`) | garder comme sous-ensemble ou **retirer** | **Retirer** l'appel dans `validate.rs`. C'est une copie manuelle de V10 qui risque de diverger, et b vérifie les mêmes `CHECK` avec la sémantique exacte de SQLite. Les types sont déjà vérifiés en étape 1 (V2). `COUNT_INVALID_SQL` reste pour `goal_list`. Les tests de lignes forgées restent | architecte |
| C5 | Bornes du balayage UTF-8 | Plafond de 1 Mio de texte par ligne (agrégat SQL avant lecture) ; pages de 32 lignes par `rowid` | Moins de 32 Mio en mémoire au pire ; aucune dépendance ajoutée (V13). Le plafond est bien au-dessus du maximum légitime (V11) | architecte |
| C6 | Encodage | `PRAGMA encoding` ≠ `UTF-8` → `unexpected_schema` | Homebase ne crée que des bases UTF-8 (`VACUUM INTO` conserve l'encodage). Le balayage en octets n'a de sens qu'en UTF-8 | architecte |

---

## 3. Pourquoi la copie privée (C3)
- **a) Requêtes explicites** : il faudrait extraire mécaniquement les `CHECK` du `CREATE TABLE` (analyseur de chaînes, commentaires et parenthèses) et reproduire la sémantique de SQLite : un `CHECK` qui vaut `NULL` passe, et le résultat est converti en `NUMERIC`. C'est du code et des tests pour réimplémenter ce que SQLite fait déjà. C'est rejeté.
- **b′) Mémoire** : jusqu'à 1 Gio de RAM (V6), et un `sqlite3_deserialize` en écriture demanderait de l'`unsafe` (FFI hors sqlx). C'est rejeté.
- **b″) Base préparée en `rw` + `query_only`** : pas de copie, mais c'est ouvrir en écriture le fichier qui sera installé, ce que la ROADMAP exclut. Un en-tête WAL y créerait `-wal`/`-shm`, ce qui ferait échouer le contrôle de contenu exact au démarrage (V7). C'est rejeté.
- **c) Réinsertion** : `INSERT … SELECT` dans la base de confiance en mémoire ou dans un fichier. Elle convertit silencieusement les types `STRICT` (`'12'` devient `12`), coûte autant qu'une copie et ajoute un `ATTACH`. Elle n'apporte rien de plus que b, puisque l'étape 4 garantit déjà un texte de schéma identique à celui de nos migrations. C'est rejeté.
- **b) retenue** : environ 60 lignes, et c'est SQLite qui vérifie. Elle respecte le principe : le fichier installé n'est jamais ouvert en écriture, son SHA-256 est revérifié au démarrage (V7), et la copie est jetable, privée, jamais installée, toujours supprimée. Elle est sûre parce qu'elle a lieu **après** l'étape 4 : les seules expressions évaluées sont nos `CHECK` et nos index, puisqu'il n'y a ni déclencheur ni vue (V5). `quick_check` n'exécute aucun déclencheur, et la connexion est en `trusted_schema=OFF`, `query_only=ON`, `mmap_size=0`, `cell_size_check=ON`. Coût : une copie de la taille de la base, de quelques Mio en pratique et de 1 Gio au plus, sur le même volume.

---

## 4. Ordre de l'inspection (`inspect`, `backup-restore.md` §4.7 étape 9)
1 à 3 : inchangés. 4 : inchangé, suivi de **4b** : `PRAGMA encoding` lu sur la connexion d'inspection ; une valeur autre que `UTF-8` donne `unexpected_schema`. 5 : inchangé (`foreign_key_check`). **5b** (remplace l'actuelle) : `check_constraints_on_copy` ; une erreur donne `integrity_failed`. **5c** : `scan_text` sur la connexion d'inspection ; une erreur donne `integrity_failed`. 6 : inchangé.

---

## 5. Interfaces (nouveau module `backup/rows.rs`, tests dans `backup/rows_tests.rs`)

```rust
/// Step 5b: CHECK, NOT NULL and STRICT types of every row, by `PRAGMA quick_check` on a private
/// writable copy of `db` in `<db dir>/.inspect/`. The archive and `db` are never opened for
/// writing; the copy and its companions are always removed (guard + explicit removal).
pub(crate) async fn check_constraints_on_copy(db: &Path) -> Result<(), BackupError>;

/// Tables of the trusted schema at `version` (in-memory database built from `db::migrations()`
/// like `expected_schema`, `_sqlx_migrations` included, `sqlite_%` excluded) with their columns
/// declared `TEXT` (`pragma_table_xinfo`), in `sqlite_schema` then `cid` order.
pub(crate) async fn trusted_text_columns(version: i64) -> Result<Vec<TextColumns>, BackupError>;
pub(crate) struct TextColumns { pub table: String, pub columns: Vec<String> }

pub(crate) const MAX_ROW_TEXT_BYTES: i64 = 1_048_576;
pub(crate) const TEXT_SCAN_PAGE_ROWS: i64 = 32;
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum TextFault { RowTooLarge { table: String }, InvalidUtf8 { table: String, column: String } }

/// Step 5c. For each table: one aggregate (`count(*) WHERE coalesce(length(CAST(c AS BLOB)), 0)
/// + … > MAX_ROW_TEXT_BYTES`), then pages `SELECT rowid, CAST(c1 AS BLOB), … WHERE rowid > ?1
/// ORDER BY rowid LIMIT 32`, each non-null value checked with `std::str::from_utf8`.
pub(crate) async fn scan_text(conn: &mut SqliteConnection, tables: &[TextColumns]) -> Result<(), TextFault>;
```

Règles :
- **Copie** : `fs::create_dir(<db dir>/.inspect)`, qui échoue si le dossier existe déjà. Puis `OpenOptions::create_new` et `io::copy`, comme `restore.rs::copy_raw_file`, suivis de `sync_all`. Le nom `.inspect` ne peut pas entrer en collision avec une entrée d'archive (liste blanche §4.7.5). Il est supprimé par `remove_with_retry` après `conn.close()`. Sur le chemin du succès, un échec de suppression **renvoie l'erreur** : `dest` serait alors refusé au démarrage (V7), et l'appelant le supprime. Un garde `Drop` couvre la panique et l'annulation.
- **Connexion de la copie** : `filename(copy)`, `read_only(false)`, `create_if_missing(false)`, `foreign_keys(false)`, pragmas `trusted_schema=OFF`, `cell_size_check=ON`, `mmap_size=0`, `query_only=ON`. Le résultat de `quick_check` doit être une ligne unique `ok`. Sinon, journaliser au plus 5 lignes du résultat (des noms seulement, V2), puis renvoyer `integrity_failed`. Les erreurs SQLite passent par `corruption()` ; les erreurs d'E/S restent `disk_full`/`io`.
- **SQL du balayage** : noms de tables et de colonnes pris **uniquement** dans la base de confiance en mémoire, jamais dans l'archive, entre guillemets doubles (`"` doublé). Seul `rowid` est passé en paramètre. Le journal donne `backup: invalid UTF-8 in <table>.<column>` ou `backup: oversized text row in <table>`, jamais de contenu.
- `validate.rs` : supprimer le bloc 5b `app_launchers` (SQL en dur) et l'appel à `COUNT_INVALID_SQL`. Mettre à jour les commentaires de `data/goals.rs` (en-tête, `goal_sane!`) et de `validate_tests.rs::a_forged_goal_row_of_the_wrong_type_is_refused`, qui est refusé en étape 1 (V2) et non en 5b.

---

## 6. Cas limites
| # | Cas | Comportement |
|---|---|---|
| CL1 | Archive v1 à v10 | La copie porte le schéma `expected_schema(v)` : seuls les `CHECK` de cette version s'appliquent ; le balayage suit `trusted_text_columns(v)` |
| CL2 | `CHECK` qui vaut `NULL` | Accepté, comme un `INSERT` chez nous (sémantique de SQLite). `GOAL_SANE_SQL`, plus strict, ne sert plus qu'à `goal_list` |
| CL3 | Base de l'archive en mode WAL (en-tête) | La copie ouverte en écriture crée `-wal`/`-shm` dans `.inspect\`, qui est supprimé. La base préparée n'est jamais touchée |
| CL4 | Disque plein pendant la copie | `disk_full` ; `dest` est supprimé |
| CL5 | Arrêt brutal pendant l'inspection | `.inspect\` reste dans `restore-staging.tmp\` ou `.incoming\check\`, tous deux nettoyés au démarrage (V7) |
| CL6 | Annulation (future abandonnée) | `DestGuard` supprime `dest`, `.inspect\` compris |
| CL7 | Antivirus qui retient la copie | `remove_with_retry` ; si l'échec persiste sur le chemin du succès, erreur `io` et pas de restauration |
| CL8 | Base UTF-16 | `unexpected_schema` (4b) |
| CL9 | Texte valide contenant NUL, emoji, caractères astraux | Accepté par le balayage ; les `CHECK` traitent NUL là où il est interdit |
| CL10 | Texte invalide sur toute colonne `TEXT` : `X'C3'`, surrogat `X'EDA080'`, surlong `X'C080'`, > U+10FFFF `X'F4908080'`, continuation seule `X'80'` | `integrity_failed` |
| CL11 | Ligne de plus de 1 Mio de texte (octets de continuation qui passent `length()`, V10) | `integrity_failed`, avant toute allocation de la ligne |
| CL12 | Colonnes `BLOB` (`icon_png`, `checksum`) | Non balayées ; un type faux est refusé en étape 1 (V2) |
| CL13 | Doublons, clés `UNIQUE` | Étape 1 (`integrity_check` vérifie les index, y compris en lecture seule) |
| CL14 | Base vivante restaurée avant ce correctif avec une ligne invalide | Non détectée (C2) |
| CL15 | Changement d'heure, fuseaux, hors-ligne, conflits de synchronisation, suppression | Sans objet : aucune date calculée, mono-poste, rien n'est supprimé hors du dossier de travail |
| CL16 | « Restaurer depuis un fichier » (validation au choix du fichier, `external.rs`) | Même coût de copie et même contrôle |

---

## 7. Sécurité
- Ni l'archive ni la base installée ne sont jamais ouvertes en écriture. La copie est un brouillon privé : sa connexion a `query_only`, et le schéma vérifié identique au nôtre (aucun déclencheur ni vue) garantit que seules nos expressions sont évaluées.
- Aucune valeur de l'archive n'entre dans le texte SQL : les identifiants viennent de la base de confiance, `rowid` est lié en paramètre.
- Déni de service borné : `MAX_DB_BYTES`, plafond par ligne, pages de 32 lignes, un seul parcours par table.
- Journal : noms de table et de colonne, nombres. Aucun contenu, aucun chemin.
- Moins de SQL recopié à la main (C4), donc pas de dérive entre une migration et son contrôle.
- Hors modèle (inchangé) : un logiciel local qui modifie `dest` pendant l'inspection.

---

## 8. Lots (depuis `F:/Marius/Projects/homebase`, lettre de lecteur en **majuscule**)

Commandes de chaque lot : `npm run rust:fmt:check`, `npm run rust:lint`, `npm run rust:test`, puis `npm run format:check`, `npm run lint`, `npm run test`.

### RC1 : contraintes sur copie privée, encodage, retrait de 5b
Fichiers : créer `src/backup/rows.rs` (`check_constraints_on_copy`) et `rows_tests.rs`, déclarés dans `backup/mod.rs` ; modifier `validate.rs` (4b, 5b, retrait), `data/goals.rs` (commentaires seulement) et `validate_tests.rs` (commentaire, nouveaux cas). Dans `rows_tests.rs`, une **fixture saine** insère une ligne valide par table (parents d'abord), au schéma courant.

Tests :
1. `every_user_table_has_a_forged_check_case` : l'ensemble des tables de `forged_check_cases()` est égal aux tables utilisateur de `expected_schema(supported)`, hors `sqlite_%` et `_sqlx_migrations`. Une table V12 sans cas fait échouer la CI.
2. `a_row_breaking_a_check_is_refused_in_every_table` : fixture saine, plus un `UPDATE` sous `ignore_check_constraints` par table, qui donne `integrity_failed`. Le jeu inclut au moins : `dashboards.icon = 'BAD!'` et `dashboards.theme = '[]'` (`CHECK` venus d'`ALTER`), `todos.important = 2`, `todos.rrule` sans `due_on`, un `CHECK` de table (`net_targets` : `kind = 'feed'` et `scope = 'lan'` ; `time_sessions` : `end_reason = 'completed'` et `ended_at` ≠ `ends_at`), `feed_filters.authors = 'x'` et `reminder_deliveries.outcome = 'x'`.
3. Les tests existants `a_forged_app_launcher_row_breaking_a_check_is_refused`, `a_forged_goal_row_breaking_a_check_is_refused` et `a_forged_goal_row_of_the_wrong_type_is_refused` passent **sans modification de leurs cas**.
4. `healthy_archives_of_every_version_are_accepted` : v de 1 à `supported`, `make_database(v, true)`, archive acceptée. La fixture saine complète est aussi acceptée au schéma courant (S1).
5. Anciennes versions : v = 6 avec `todos.important = 2` donne `integrity_failed` ; v = 9, sans table `goals`, avec une ligne `net_targets` forgée donne `integrity_failed`.
6. `the_staged_database_is_never_written` : après acceptation, le SHA-256 de `dest\homebase.db` est égal à celui du manifeste, et `dest` contient exactement `manifest.json`, `homebase.db` et les images : ni `.inspect`, ni `-wal`, `-shm` ou `-journal`. Même vérification avec une base d'archive en mode WAL.
7. `a_utf16_database_is_refused` : `unexpected_schema` (S5).

Critères :
- **CA-RC1-1** Les commandes du lot sont vertes.
- **CA-RC1-2** Les tests 1, 2, 3 et 5 sont verts (S2 confirmée ou repli rapporté).
- **CA-RC1-3** Le test 4 est vert (S1).
- **CA-RC1-4** `rg -n "app_launchers WHERE NOT|COUNT_INVALID_SQL" apps/desktop/src-tauri/src/backup` ne renvoie rien ; `rg -n "read_only\(false\)|query_only" apps/desktop/src-tauri/src/backup --glob '!*_tests.rs'` ne trouve que `rows.rs`.
- **CA-RC1-5** Les tests 6 et 7 sont verts ; S3 est confirmée ou infirmée dans le rapport.
- **CA-RC1-6** Aucun `unsafe` ni dépendance ajoutés (`git diff -- apps/desktop/src-tauri/Cargo.toml` vide).

### RC2 : balayage UTF-8
Fichiers : `rows.rs` (`trusted_text_columns`, `scan_text`, constantes), `rows_tests.rs`, `validate.rs` (5c). Partager avec `expected_schema` le code qui construit la base en mémoire, sans en changer la sortie.

Tests :
1. `trusted_text_columns(supported)` contient `goals.title`, `notes.body` et `_sqlx_migrations.description`, et ne contient ni `app_launchers.icon_png` ni aucune colonne `INTEGER`. **Garde** : dans les tables utilisateur `STRICT`, tout type déclaré appartient à {`TEXT`, `INTEGER`, `BLOB`}. Un futur `ANY` ou `REAL` fait échouer le test et impose une décision.
2. `every_text_column_with_invalid_utf8_is_reported` : pour **chaque** couple (table, colonne) de `trusted_text_columns(supported)`, fixture saine, puis `UPDATE … SET <col> = CAST(X'41C3' AS TEXT)` sous `ignore_check_constraints`, puis `scan_text` sur une connexion en lecture seule. Le résultat doit être `InvalidUtf8 { table, column }`. Le test est mécanique : une colonne ajoutée est couverte d'office.
3. Séquences invalides de CL10 sur `goals.title` : toutes signalées. Valeurs valides (`'é'`, emoji, `'a' || char(0) || 'b'`) : acceptées.
4. Pagination : 100 lignes `shortcuts`, une seule invalide en 70ᵉ position, est détectée. Plafond : `notes.body` = `'A'` suivi de 1 048 576 octets `0x80` (`unhex(replace(hex(zeroblob(N)), '00', '80'))`) donne `RowTooLarge` ; une note de 100 000 emoji (400 000 octets) est acceptée.
5. De bout en bout : une archive avec `goals.title = CAST(X'41C3' AS TEXT)`, puis une autre avec `notes.body` invalide, sont refusées en `integrity_failed` par `extract_validated`.
6. Charge : 5 000 `todos`, 5 000 `reminders`, 10 000 `reminder_deliveries`, 500 `feed_items`, 20 notes de 100 000 caractères et 200 `goals` sont acceptés ; le temps est imprimé.

Critères :
- **CA-RC2-1** Les commandes du lot sont vertes.
- **CA-RC2-2** Les tests 1 à 5 sont verts.
- **CA-RC2-3** `rg -n "format!\(" apps/desktop/src-tauri/src/backup/rows.rs` : chaque `format!` de SQL n'interpole que des identifiants issus de `TextColumns`, entre guillemets (vérifié par le reviewer).
- **CA-RC2-4** Aucune dépendance ajoutée.
- **CA-RC2-5** Le temps du test 6 figure dans le rapport, en debug. S'il dépasse 10 s : **s'arrêter et rapporter** (S4).

Rapport attendu à chaque lot : fichiers modifiés, résultats des commandes, S1 à S5 confirmées ou non, écarts. Revue `reviewer` à la fin de RC2.

---

## 9. Vérifications manuelles (Marius, `npm run dev`)
- **M-RC-1** Réglages › Sauvegardes › « Restaurer depuis un fichier » : choisir la dernière sauvegarde manuelle réelle. Elle doit être acceptée (le résumé s'affiche). Annuler ensuite. Ce test garantit qu'une vraie base n'est pas refusée à tort (S1).
- **M-RC-2** Restaurer jusqu'au bout la sauvegarde quotidienne la plus récente : redémarrage, données intactes. La validation ne doit pas durer plus de quelques secondes.

---

## 10. Décisions pour Marius
| # | Recommandation | Si Marius choisit autrement |
|---|---|---|
| C1 | Garder « la base est endommagée. » (`integrity_failed`), table seulement dans le journal | b : variante `InvalidData` dans `ArchiveProblem`, entrée `invalid_data` dans `ARCHIVE_PROBLEMS` et dans `fr.json`, test de sérialisation ; c : en plus, un champ `table` borné à la liste de confiance |
| C2 | Pas de lecture tolérante hors `goals` | Lot RC3 : lecture en `CAST(… AS BLOB)` et décodage ligne par ligne dans chaque module de lecture (`data/*`, `net`, `feed`, `schedule`, `apps`), sur le modèle de `goals.rs` |

---

## 11. Risques
- **RC-R1** Espace disque temporaire égal à la taille de la base (1 Gio au plus) pendant la validation : `disk_full` explicite, rien n'est laissé derrière.
- **RC-R2** Une future migration qui ajoute une fonction non « innocuous » dans un `CHECK` ferait refuser toutes les archives : le test 4 de RC1 le détecte en CI.
- **RC-R3** Une base déjà vivante n'est pas revérifiée (C2, CL14).

---

## 12. Amendements proposés (non appliqués)
- **`docs/ROADMAP.md`, phase 3** : remplacer l'item « (O→S) Sauvegardes : contraintes `CHECK`… » par « (O) Mini-spec `docs/specs/backup-restore-checks.md` » (coché à l'acceptation), puis deux lignes : `(S) Lot RC1 : CHECK revérifiés sur copie privée, encodage UTF-8, retrait de l'étape 5b` et `(S) Lot RC2 : balayage UTF-8 des colonnes TEXT à la restauration`.
- **`docs/specs/backup-restore.md` §4.7 étape 9** : ajouter 4b (encodage), 5b (copie privée + `quick_check`) et 5c (balayage UTF-8), avec la mention « *Amendement (spec backup-restore-checks, 2026-12-29)* ». Préciser dans l'étape 1 que `integrity_check` en lecture seule vérifie `NOT NULL` et les types `STRICT`, mais pas les `CHECK` (V1, V2).
- **`docs/adr/002-data-layer.md` l. 116 (Restauration)** : après « `integrity_check` », ajouter « contraintes `CHECK` revérifiées par `quick_check` sur une copie privée jetable (jamais la base installée), encodage UTF-8 exigé, textes UTF-8 valides ».
- **`docs/SECURITY-NOTES.md`** : dans « Lancement d'applications », remplacer les deux puces l. 124-131 par « Restauration : tous les `CHECK` de toutes les tables sont revérifiés par SQLite (`quick_check` sur une copie privée en écriture ; spec backup-restore-checks) ; une ligne forgée mais bien formée reste protégée par le sceau. » Dans « Objectifs », l. 152-154 : l'étape 5b devient la vérification générique. L. 159-162 (« Reste ouvert ») : remplacer par « Toute colonne `TEXT` en UTF-8 invalide fait refuser l'archive ; la lecture tolérante ne reste que dans `goal_list` (C2). »
- **`docs/specs/app-launchers.md` §16.7** et **`docs/specs/goals-widget.md` §4.4** : ajouter une note « contrôle explicite remplacé par la vérification générique (spec backup-restore-checks, C4) ».
