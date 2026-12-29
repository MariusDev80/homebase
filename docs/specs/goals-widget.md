# Mini-spec : widget Objectifs

- **Statut** : acceptée (2026-12-29). GD1 à GD6 validées par Marius le 2026-12-29 telles que recommandées (§2.1) ; Marius confirme le besoin du filtre par étiquette propre à chaque widget (un tableau Hypixel n'affiche que « SkyBlock »). Revue indépendante « OK avec réserves », toutes appliquées (§14).
- **Amendement (spec backup-restore-checks, 2026-12-29)** : l'« étape 5b » de `backup/validate.rs` citée dans cette spec (V16, GT1, GT3, §4.4, §9, §14.17) est remplacée par la vérification générique de toutes les tables (`quick_check` sur une copie privée jetable). `GOAL_SANE_SQL` et `COUNT_INVALID_SQL` ne servent plus qu'à `goal_list`.
- **Date** : 2026-12-29
- **Auteur** : architect (Opus)
- **Destinataire** : `implementer` (Sonnet), en **trois lots** (§10) : G1 (Rust : V11, commandes `goal_*`, contrôle à la restauration), G2 (front : données, store, logique pure, configuration, source calendrier), G3 (widget). Chaque lot lit aussi `CLAUDE.md` (Sécurité, Conventions), `docs/DESIGN.md` (§3 « Panneau dans une carte », « Ligne de tâche », §5), ADR-001 §3.2 et §3.4, ADR-002 (O3), ADR-003 §3.1, ADR-004 §3.2, `docs/specs/habits.md` §4.4 et §4.7 (modèle du store, de la fiche et de la liste), `docs/specs/app-launchers.md` §16.6 à §16.8 (lecture tolérante, contrôle à la restauration, isolation bidi).
- **ROADMAP** : phase 3, lots G1, G2, G3 et vérifications M-GO-1 à M-GO-8.
- **Branche** : `phase-3-goals`. Chemins TS relatifs à `apps/web/src/app/`, chemins Rust relatifs à `apps/desktop/src-tauri/`.
- **Hors périmètre** (ne pas improviser) : historique de la progression (GD5) ; liste d'étapes ; valeurs décimales ; plusieurs étiquettes (GD3) ; renommage d'une étiquette sur tous les objectifs à la fois ; date de début ; rappel ou notification d'échéance ; ordre manuel ; recherche globale (`Ctrl+K`) ; export JSON de configuration (GD6) ; API de jeu (PLAN §5) ; Playwright.

> Règle : ne pas improviser. Si une supposition (§1.2) se révèle fausse, ou si un critère ne peut pas être tenu sans s'écarter de cette spec, **s'arrêter et rapporter**.

---

## 0. En bref
1. Un objectif = un titre, une **valeur actuelle et une valeur cible entières** (avec une unité libre facultative : « 23 / 30 niveaux »), une **échéance facultative** (date murale) et une **étiquette libre facultative** (« SkyBlock »). Il est **atteint** dès que la valeur actuelle atteint la cible ; le Rust pose alors `completed_at`.
2. Les objectifs sont **globaux** (comme les habitudes) : chaque widget en affiche une vue, filtrée par étiquette dans sa configuration (un tableau Hypixel ne montre que « SkyBlock »). Supprimer un widget ne supprime aucun objectif.
3. Table `goals` (V11), lue et écrite **uniquement** par six commandes Rust `goal_*` du module `data`. Une archive dont une ligne `goals` sort des `CHECK` est refusée à la restauration ; la lecture reste tolérante en défense en profondeur. Le front revalide les DTO et accepte tout ce que la lecture Rust laisse passer.
4. Dans le widget : barre de progression, boutons −1 / +1, fiche dans la carte (« Enregistrer » explicite), archivage et suppression. L'échéance d'un objectif ouvert apparaît dans le Calendrier (toute la journée, ton `attention`, reportée sur aujourd'hui en cas de retard).

---

## 1. Contexte

### 1.1 Faits vérifiés (lecture du dépôt, branche `phase-3-goals`, 2026-12-29)
| # | Fait | Source |
|---|---|---|
| V1 | Dernière migration : V10 (`app_launchers`) ; `db.rs` liste les migrations en dur, `registered_migrations_match_files_exactly` exige la correspondance avec les fichiers ; `checksums.json` les accompagne | `migrations/`, `src/db.rs` |
| V2 | Versions figées dans les tests : `backup/sqlite.rs` l. 70 (`supported_schema_version() == 10`) ; `backup/validate_tests.rs` l. 629 (`supported: 10`), l. 634-641 (archive 10 + fausse migration 11), l. 1349-1368 (`expected_schema_of_version_10_…`). Le front liste les tables dans `data/migrations.spec.ts` l. 69 ; V9 et V10 n'ont pas d'autre bloc front (tests Rust seulement) | fichiers cités |
| V3 | Module `data` : `DataCtx::from_backup`, `ensure_writable()` en tête de toute écriture, `with_conn!`, `DataError` (`invalid_input { field }`, `not_found`, `conflict`, `constraint`, `limit_reached`, `busy`, `corrupt_data`, `unavailable`, `database`) ; limite par `BEGIN IMMEDIATE` + `count` (`dashboards.rs` l. 173-181) ; `todos.rs` sert de modèle (constantes SQL, `fetch`/`must_fetch`, commandes minces sur des fonctions `pub(crate)` testées sans Tauri). Aucun `RETURNING` dans `src/` | `src/data/{mod,error,todos,dashboards}.rs`, grep |
| V4 | `validate.rs` compte en **unités UTF-16** (`trimmed_text`) ; `schedule/text.rs` compte en **points de code** et refuse contrôles et caractères de mise en forme (U+200B à U+200F, U+202A à U+202E, U+2066 à U+2069, U+FEFF). SQLite `length()` compte des points de code | `src/data/validate.rs`, `src/schedule/text.rs` |
| V5 | `hb_trim` (Rust, `backup/names.rs`) et `hbTrim` + `codePointLength` (front, `core/backup/hb-trim.ts`) ont le même ensemble et les mêmes vecteurs ; U+FEFF, `\n`, U+0085 et U+202F en font partie (retirés **aux bords**) | fichiers cités |
| V6 | L'export JSON de configuration ne couvre que `dashboards`, `widget_instances`, `settings` ; tâches, rappels et habitudes sont **dans la sauvegarde seulement** (habits H9, todo-details V8) | `src/backup/config_transfer.rs` l. 227-240 |
| V7 | `invokeCommand` traduit les erreurs Rust (`limit_reached` → `forbidden`) et rejette `unavailable` hors Tauri ; les dépôts habitudes et tâches ne revalident pas les réponses ; `data/app-launchers.ts` les revalide par Valibot `strictObject` aux **bornes de la migration** (§16.8) | `data/tauri/invoke-command.ts`, `data/app-launchers.ts` |
| V8 | Jetons paresseux hors barrel : `HABIT_REPOSITORY` (`data/schedule.tokens.ts`), `APP_LAUNCHER_REPOSITORY` (`data/app-launchers.tokens.ts`) ; `check-initial-bundle.mjs` interdit des noms de commande dans les morceaux initiaux et exige leur présence ailleurs dans le dist (pertinence) | fichiers cités |
| V9 | Calendrier : `CalendarEvent` (`time.kind: 'all-day'`, `tone`, `status?: 'overdue' …`, `originalOn?`) ; la source des tâches reporte une échéance passée sur aujourd'hui (`todo-calendar.ts`) ; `rangeLocalDates(range)` ; `CalendarChanges.notify(type)` ; tons employés : `accent` (rappels), `neutral` (tâches, habitudes prévues), `success` (habitude faite), `danger` (retard) : `attention` est libre | `core/calendar/*`, `widgets/{todo,habits}/*-calendar*.ts` |
| V10 | `calendar-label.ts` (`KNOWN_SOURCES`) et `calendar-sources-panel.component.ts` (`NAMED_SOURCES`) nomment les sources connues ; sinon repli sur le `titleKey` du widget. Clés `widgets.calendar.source.*` et `sourceName.*` dans `fr.json` l. 640, 649 | fichiers cités |
| V11 | `core/time` exporte `addDays`, `daysBetween`, `compareLocalDates`, `addMonths` (`month.ts`, jour borné à la fin d'un mois plus court), `Today`, `TimeDisplay`, `DueRefresher` ; `widgets/todo/todo-due.ts` calcule les libellés d'échéance | `core/time/index.ts`, `core/time/month.ts` |
| V12 | Isolation bidi : `isolate()` (U+2068…U+2069) existe en double dans `widgets/apps` et `features/settings` ; `<bdi>` dans les gabarits | `apps.component.ts` l. 95 |
| V13 | Lignes forgées dans les tests : `PRAGMA ignore_check_constraints` (`data/tests/support.rs`) ; `PRAGMA writable_schema` pour réécrire `sqlite_schema` (`backup/validate_tests.rs` l. 663 et suiv.) | fichiers cités |
| V14 | PrimeIcons fournit `pi-bullseye`, `pi-flag`, `pi-tag`, `pi-plus`, `pi-minus`, `pi-check-circle`, `pi-exclamation-circle`, `pi-sliders-h` | `node_modules/primeicons/primeicons.css` |
| V15 | `common.desktopOnly` existe. Bundle : `check-initial-size.mjs` compare le total initial à la **référence** 482 825 o (± 2 kB), pas à la taille d'avant le lot ; dist actuel 483,51 kB (mesure de l'orchestrateur), donc plafond 484,82 kB et marge ≈ 1,3 kB | `fr.json` l. 1072, `apps/web/bundle-baseline.json` |
| V16 | Restauration : `backup/validate.rs` étape 5b (l. 424-460) compte les lignes `app_launchers` hors `CHECK` de V10 (`version >= 10`) et refuse l'archive (`ArchiveProblem::IntegrityFailed`) | `src/backup/validate.rs` |
| V17 | Garde Rust de confinement du SQL d'une table : `app_launcher_sql_stays_in_apps_module` (`production_part`, exemptions `capability_tests.rs`, `_tests.rs`, `backup/validate.rs`) | `src/capability_tests.rs` l. 833-864 |
| V18 | CSP : `style-src 'self' 'unsafe-inline'` ; une liaison de style Angular est déjà employée (`[style.top.px]`, `sidebar.component.html` l. 127) : `[style.width.%]` est donc permis (ex-S3, confirmée) | `tauri.conf.json`, gabarit cité |

### 1.2 Supposé
| # | Supposition | Vérifiée par |
|---|---|---|
| S1 | `<datalist>` (suggestions d'étiquettes) s'affiche dans WebView2 et reste utilisable au clavier ; sinon, repli : liste de boutons d'étiquettes sous le champ | M-GO-3 |
| S2 | Avec la définition et la config du widget, le total initial reste ≤ 484,82 kB (`web:check-bundle` vert). Taille mesurée **avant** G3 et après, au rapport. Dépassement : **s'arrêter et rapporter** ; relever la référence est une décision de Marius | CA-G3-2 |
| S4 | Une ligne de type faux peut être forgée dans la table STRICT en retirant `STRICT` de `sqlite_schema` (`writable_schema`), en réouvrant la connexion, en insérant, puis en rétablissant le texte d'origine (§4.5). Sinon : vecteur retiré, `typeof` gardé en défense seulement, écart rapporté | CA-G1-3 |

---

## 2. Décisions

### 2.1 Décisions pour Marius (toutes validées le 2026-12-29)

- **GD1 — Modèle de progression. Validée.**
  - *Décision* : **valeur actuelle / valeur cible entières**, unité libre facultative (« niveaux », « coins », « % »). Bornes : actuelle 0 à 10¹², cible 1 à 10¹². L'objectif est **atteint** quand actuelle ≥ cible (dépassement permis : « 32 / 30 », barre pleine). Pourcentage affiché = `floor(100 × actuelle / cible)` plafonné à 100 (99,6 % reste « 99 % » tant que ce n'est pas atteint).
  - *Options écartées* : pourcentage seul (inclus : cible 100, unité « % ») ; liste d'étapes cochables ; mélange.
  - *Conséquences* : couvre « niveau 30 en Farming » et « 1 000 000 000 coins ». Pas de valeur de départ : « 23 / 30 » se lit depuis 0.
- **GD2 — « Durée définie ». Validée.**
  - *Décision* : **échéance facultative seule** (`due_on`, date murale, ADR-003 : jamais d'heure ni de fuseau), avec des raccourcis « Dans 1 semaine / 1 mois / 3 mois » calculés depuis aujourd'hui (`dueShortcut`, §6.4). Retard = échéance < aujourd'hui (fuseau de l'utilisateur) et non atteint. Calendrier : événement « toute la journée » le jour de l'échéance ; en retard, reporté sur aujourd'hui avec le statut « en retard » (comme les tâches).
  - *Options écartées* : échéance obligatoire ; période début + échéance ; durée stockée.
- **GD3 — Étiquette. Validée.**
  - *Décision* : **une étiquette libre facultative** par objectif, 1 à 32 caractères après `hbTrim`, sans caractère de contrôle ni de mise en forme. Comparée **sans casse** (`toLowerCase`) ; à l'enregistrement, une saisie reprend l'orthographe d'une étiquette égale portée par un **autre** objectif (§5.2). Filtre par étiquette dans la configuration de chaque widget.
  - *Option écartée* : plusieurs étiquettes.
- **GD4 — Portée des objectifs. Validée.**
  - *Décision* : **globaux** (comme les habitudes, H5) : tous les widgets Objectifs voient les mêmes objectifs, chacun filtré par sa config. Supprimer un widget ne supprime rien.
  - *Option écartée* : objectifs rattachés à une instance de widget (`ON DELETE CASCADE`).
- **GD5 — Historique de progression. Validée.**
  - *Décision* : **aucun en v1** : seules `completed_at` (« Atteint le 2 janvier ») et `updated_at` sont gardées.
  - *Option écartée* : journal des changements et courbe (faisable plus tard par une migration sans toucher `goals`).
- **GD6 — Export JSON. Validée.**
  - *Décision* : objectifs dans la **sauvegarde seulement**, **pas** dans l'export JSON de configuration, comme tâches, rappels et habitudes (V6).
  - *Option écartée* : export et import JSON (`formatVersion` 4, règle de remplacement).

### 2.2 Décisions techniques (préfixe GT)
| # | Question | Décision |
|---|---|---|
| **GT1** | Frontière | Commandes Rust typées du module `data` (`src/data/goals.rs`, seul fichier avec du SQL sur `goals`, hors l'étape 5b de `backup/validate.rs`) ; aucune commande ne reçoit de SQL, de nom de table ni de chemin. Six permissions `allow-goal-*` |
| **GT2** | Unité de longueur | **Points de code partout** (formulaire, Rust, `CHECK`, revalidation front) : aucun écart UTF-16 / points de code (leçon de app-launchers §16.8) |
| **GT3** | Lignes hors `CHECK` (archive forgée, CHECK non revérifiés, app-launchers §16.6) | 1) **Restauration** : étape 5b de `backup/validate.rs` étendue à `goals` (`version >= 11`) : une ligne hors `<SANE>` → `IntegrityFailed` (décision de l'orchestrateur, §4.4). 2) **Lecture tolérante**, défense en profondeur : `goal_list` ne renvoie que les lignes qui satisfont `<SANE>` ; le nombre d'écartées est journalisé. 3) **Front** : règle « **le front accepte tout ce que `<SANE>` laisse passer** » (§5.1) ; un rejet au front ne peut venir que d'un défaut du Rust |
| **GT4** | +1 / −1 | Commande atomique `goal_add_progress(id, delta)` (SQL `MIN(MAX(current + delta, 0), 10¹²)`), sans lecture préalable : deux widgets ou des clics rapides ne perdent aucun pas. Pas d'interface optimiste : bouton désactivé pendant l'appel, puis remplacement par la ligne renvoyée |
| **GT5** | Fiche | Panneau dans la carte, **« Enregistrer » explicite** (champs couplés actuelle/cible, comme habits H10) ; remplacement complet (`goal_update`) ; dernier écrit gagne (ADR-002 §3.5) |
| **GT6** | Doublon à la création | Id généré **une fois** à l'ouverture de la fiche ; `conflict` au second essai → `update` avec la saisie (habits §4.4) |
| **GT7** | Archivage | `archived_at` : masqué du widget et du calendrier, conservé ; section repliée « Archivés (n) » avec Restaurer et Supprimer (habits H7). Supprimer = définitif, confirmation en ligne |
| **GT8** | Limite | 200 objectifs (archivés compris) ; le 201e → `limit_reached` (« 200 objectifs au plus. ») |
| **GT9** | Index | Aucun : ≤ 200 lignes, toujours lues en entier |
| **GT10** | Calendrier | Source par type (`loadCalendarSource`), lit le dépôt (pas le store), comme les habitudes. Objectifs ouverts (non atteints, non archivés) avec échéance ; ton `attention` (libre, V9), `danger` + `overdue` + `originalOn` en retard |
| **GT11** | Réglages | Aucune section dans Réglages : tout se fait dans le widget (précédent habitudes) |
| **GT12** | Playwright | Aucun (pas d'infrastructure) : Vitest + vérifications manuelles |

---

## 3. Modèle de données : `migrations/V11__goals.sql` (G1)

Texte exact (LF, sans BOM), **figé à la revue de G1** ; aucun `npm run dev` entre le début de G1 et cette revue.

```sql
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
```
- La contrainte de `id` est exactement la forme `8-4-4-4-12` minuscule (`is_uuid_shape`, regex UUID du front).
- `src/db.rs` : `version: 11, description: "goals"` ; `checksums.json` : SHA-256 du fichier.
- Pas de clé étrangère : la table est indépendante des widgets (GD4) et des tableaux (`dashboard_delete` ne la touche pas).

---

## 4. Rust : `src/data/goals.rs` (G1)

### 4.1 DTO, constantes, commandes
```rust
// data/mod.rs : `pub mod goals;` et
pub const MAX_GOALS: i64 = 200;

// data/validate.rs (ajouts, testés par vecteurs)
pub const MAX_GOAL_TITLE_CHARS: usize = 200;   // points de code
pub const MAX_GOAL_TAG_CHARS: usize = 32;
pub const MAX_GOAL_UNIT_CHARS: usize = 24;
pub const MAX_GOAL_VALUE: i64 = 1_000_000_000_000;
/// Même ensemble que `schedule::text::has_control` : `char::is_control` (C0, DEL, C1),
/// U+200B..U+200F, U+202A..U+202E, U+2066..U+2069, U+FEFF.
pub fn has_hidden_char(s: &str) -> bool;
/// `hb_trim`, puis 1..=max points de code, puis aucun caractère de `has_hidden_char`.
/// Renvoie le texte coupé ; sinon InvalidInput { field }.
pub fn plain_text<'a>(raw: &'a str, max: usize, field: &str) -> Result<&'a str, DataError>;

// data/goals.rs
/// Conjonction des conditions des CHECK de V11 (recopiées à l'identique) et des types (§4.2).
/// Seule source de vérité pour `goal_list` et l'étape 5b de la restauration (§4.4).
pub(crate) const GOAL_SANE_SQL: &str = "…";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GoalNewDto {
    pub id: String,
    pub title: String,
    /// Obligatoires : `null` = aucune, clé absente = erreur de désérialisation (précédent habits).
    #[serde(deserialize_with = "Option::deserialize")] pub tag: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")] pub unit: Option<String>,
    pub current_value: i64,
    pub target_value: i64,
    #[serde(deserialize_with = "Option::deserialize")] pub due_on: Option<String>,
}
/// Remplacement complet (mêmes champs sans `id`, mêmes attributs).
pub struct GoalInputDto { /* title, tag, unit, current_value, target_value, due_on */ }

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalDto {
    pub id: String, pub title: String, pub tag: Option<String>, pub unit: Option<String>,
    pub current_value: i64, pub target_value: i64, pub due_on: Option<String>,
    pub completed_at: Option<String>, pub archived_at: Option<String>,
    pub created_at: String, pub updated_at: String,
}

#[tauri::command] pub async fn goal_list(backup) -> Result<Vec<GoalDto>, DataError>;
#[tauri::command] pub async fn goal_create(backup, input: GoalNewDto) -> Result<GoalDto, DataError>;
#[tauri::command] pub async fn goal_update(backup, id: String, input: GoalInputDto) -> Result<GoalDto, DataError>;
#[tauri::command] pub async fn goal_add_progress(backup, id: String, delta: i64) -> Result<GoalDto, DataError>;
#[tauri::command] pub async fn goal_set_archived(backup, id: String, archived: bool) -> Result<GoalDto, DataError>;
#[tauri::command] pub async fn goal_delete(backup, id: String) -> Result<bool, DataError>;
```
Chaque commande est une enveloppe d'une fonction `pub(crate)` sur `&DataCtx` (modèle `todos.rs`), testée sans Tauri avec `FixedClock`. Les écritures relisent la ligne par `must_fetch` (pas de `UPDATE … RETURNING` : aucun précédent dans `src/`, V3).

### 4.2 Comportement
| Fonction | Contrôles (dans l'ordre, avant tout accès disque) | Effet |
|---|---|---|
| `list` | — | `SELECT … FROM goals WHERE (<SANE>) ORDER BY created_at, id` ; puis `SELECT count(*) FROM goals WHERE NOT COALESCE((<SANE>), 0)` : si > 0, `eprintln!("goals: {n} invalid row(s) skipped")` (aucun contenu) |
| `create` | `ensure_writable` ; `new_id` ; `title` (`plain_text`, 200) ; `tag` / `unit` si non nuls (`plain_text`, 32 / 24 ; vide après coupe → `invalid_input`) ; `currentValue` ∈ `0..=MAX_GOAL_VALUE` ; `targetValue` ∈ `1..=MAX_GOAL_VALUE` ; `dueOn` si non nul (`time::formats::parse_local_date`, strict, 1900-01-01..2199-12-31) | `BEGIN IMMEDIATE` ; `INSERT` (id pris → `conflict`, **avant** la limite) ; `count(*) > 200` → `rollback`, `limit_reached` ; `completed_at = CASE WHEN cur >= target THEN now END` ; `created_at = updated_at = now` ; textes stockés coupés |
| `update` | `ensure_writable` ; mêmes contrôles sans `id` | `UPDATE … SET title, tag, unit, current_value, target_value, due_on, completed_at = CASE WHEN ?cur >= ?target THEN COALESCE(completed_at, ?now) ELSE NULL END, updated_at = ?now WHERE id = ?1` ; 0 ligne → `not_found` |
| `add_progress` | `ensure_writable` ; `delta != 0 && (-MAX_GOAL_VALUE..=MAX_GOAL_VALUE).contains(&delta)` sinon `invalid_input { field: "delta" }` (jamais `delta.abs()`, qui déborde sur `i64::MIN`) | Soit `N = MIN(MAX(current_value + ?2, 0), 1000000000000)` : `UPDATE goals SET current_value = N, completed_at = CASE WHEN N >= target_value THEN COALESCE(completed_at, ?3) ELSE NULL END, updated_at = ?3 WHERE id = ?1 AND N <> current_value` ; 0 ligne → relire : absent → `not_found`, présent (bord atteint) → ligne inchangée |
| `set_archived` | `ensure_writable` | `archived_at = CASE WHEN ?2 = 1 THEN COALESCE(archived_at, ?3) ELSE NULL END`, `updated_at = ?3` ; 0 ligne → `not_found` |
| `delete` | `ensure_writable` | `DELETE` ; `true` si une ligne est supprimée |

- `<SANE>` = `GOAL_SANE_SQL` : la conjonction **des expressions de chaque `CHECK` de V11**, recopiées (forme exacte de l'id comprise), plus `typeof(id) = 'text' AND typeof(title) = 'text' AND typeof(tag) IN ('text', 'null') AND typeof(unit) IN ('text', 'null') AND typeof(current_value) = 'integer' AND typeof(target_value) = 'integer' AND typeof(due_on) IN ('text', 'null') AND typeof(completed_at) IN ('text', 'null') AND typeof(archived_at) IN ('text', 'null') AND typeof(created_at) = 'text' AND typeof(updated_at) = 'text'`. Toujours employée entre parenthèses ; la négation passe par `NOT COALESCE((<SANE>), 0)` (une expression `NULL` compte comme fausse). Une ligne écartée compte toujours dans la limite de 200 (§12).
- Noms de champ `invalid_input` : `id`, `title`, `tag`, `unit`, `currentValue`, `targetValue`, `dueOn`, `delta`. Une valeur non entière ou hors `i64` est refusée par la désérialisation Tauri (`invalid args`, traduit en `invalid_input` par le front).
- Horodatages : `ctx.now()` seulement (horloge injectée). Aucun `Timestamp::now`, aucun `unwrap()` hors tests, aucune valeur concaténée dans le SQL.

### 4.3 Enregistrement, capacités, garde
- `build.rs` (liste des commandes), les **deux** `invoke_handler` de `lib.rs` et le test `commands_are_registered_in_both_invoke_handlers` ; `capabilities/default.json` : `allow-goal-list`, `allow-goal-create`, `allow-goal-update`, `allow-goal-add-progress`, `allow-goal-set-archived`, `allow-goal-delete` ; phrase ajoutée à sa description : « The goal commands (goal_*) read and write only the goals table, with bounded, validated inputs. » ; `capability_tests.rs` : liste exacte mise à jour + test `goal_commands_add_exactly_six_permissions`. Aucune permission de plugin.
- Garde permanente `goal_sql_stays_in_data_goals` (`capability_tests.rs`, modèle `app_launcher_sql_stays_in_apps_module`) : pour chaque source sous `src/` hors `capability_tests.rs`, `*_tests.rs`, dossiers `tests/`, `src/data/goals.rs` et `src/backup/validate.rs`, la partie de production (`production_part`) mise en minuscules ne contient aucun de `from goals`, `into goals`, `update goals`, `table goals`, `join goals`. Le module s'appelle `goals` (`data::goals::goal_list` dans `lib.rs`) : la garde vise donc le SQL, pas le mot seul. Auto-test : chacun des cinq motifs est détecté dans un échantillon, `data::goals::goal_list` ne l'est pas.

### 4.4 Restauration : étape 5b de `backup/validate.rs`
Dans le bloc 5b existant (après `app_launchers`), ajouter : si `version >= 11`, `SELECT count(*) FROM goals WHERE NOT COALESCE((GOAL_SANE_SQL), 0)` ; > 0 → `invalid(ArchiveProblem::IntegrityFailed)`. Commentaire : la condition est la constante de `data/goals.rs`, tenue identique à V11 par CA-G1-3. La connexion reste en lecture seule (aucune ouverture en écriture de l'archive).

*Note (spec backup-restore-checks, C4, 2026-12-29)* : contrôle explicite remplacé par la vérification générique (`quick_check` sur une copie privée jetable). `COUNT_INVALID_SQL` ne sert plus qu'à `goal_list`.

### 4.5 Forger une ligne de type faux (tests, S4)
1. Lire `SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'goals'` (texte d'origine).
2. `PRAGMA writable_schema = ON; UPDATE sqlite_schema SET sql = replace(sql, ') STRICT', ')') WHERE type = 'table' AND name = 'goals'; PRAGMA writable_schema = OFF;` puis fermer et rouvrir la connexion.
3. `PRAGMA ignore_check_constraints = ON;` puis insérer une ligne saine sauf `current_value = 'abc'` (texte non convertible : reste `text` malgré l'affinité INTEGER).
4. Rétablir le texte d'origine par `writable_schema` (même méthode, `SET sql = ?1`), fermer, rouvrir. Le schéma redevient identique à `expected_schema(11)`, si bien qu'une archive ainsi forgée est refusée dès l'étape 1 (`integrity_check` contrôle les types `STRICT`, spec backup-restore-checks V2).

---

## 5. Front : données, store, logique pure, configuration (G2)

### 5.1 `data/`
```ts
// data/models.ts (+ export par data/index.ts)
export interface GoalInput {
  readonly title: string;
  readonly tag: string | null;
  readonly unit: string | null;
  readonly currentValue: number;
  readonly targetValue: number;
  readonly dueOn: LocalDateIso | null;
}
export interface Goal extends GoalInput {
  readonly id: string;
  readonly completedAt: InstantIso | null;
  readonly archivedAt: InstantIso | null;
  readonly createdAt: InstantIso;
  readonly updatedAt: InstantIso;
}
export const GOAL_LIMITS = {
  maxGoals: 200, titleMaxChars: 200, tagMaxChars: 32, unitMaxChars: 24, maxValue: 1_000_000_000_000,
} as const;

// data/repositories.ts
export interface GoalRepository {
  list(): Promise<Goal[]>;
  create(input: GoalInput & { readonly id?: string }): Promise<Goal>;
  update(id: string, input: GoalInput): Promise<Goal>;
  addProgress(id: string, delta: number): Promise<Goal>;
  setArchived(id: string, archived: boolean): Promise<Goal>;
  remove(id: string): Promise<boolean>;
}
```
- `data/goals.tokens.ts` : `GOAL_REPOSITORY` (`providedIn: 'root'`, fabrique `new TauriGoalRepository(randomUuid)`), **hors barrel** (modèle `app-launchers.tokens.ts`).
- `data/tauri/tauri-goal.repository.ts` : arguments exacts (`{}`, `{ input }`, `{ id, input }`, `{ id, delta }`, `{ id, archived }`, `{ id }`) ; entrée recopiée champ par champ (`deny_unknown_fields`) ; id généré si absent ; chaque réponse passe par `parseGoal` / `parseGoalList`.
- `data/tauri/goal-wire.ts` : `v.strictObject`. **Règle : le front accepte tout ce que `<SANE>` laisse passer** (il peut accepter davantage, jamais moins). Champs : `id` `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$` (exactement la forme de V11) ; `title` 1 à 200 points de code ; `tag` nul ou 1 à 32 ; `unit` nul ou 1 à 24 ; `currentValue` entier 0..10¹² ; `targetValue` entier 1..10¹² ; `dueOn` nul ou `hasLocalDateShape` ; instants par `hasInstantShape` (plus larges que les `CHECK`) ; `completedAt !== null` ⇔ `currentValue >= targetValue`. Échec → `DataError('corrupt_data')`. Aucun refus des caractères bidi ni des espaces : ils sont isolés à l'affichage (§6.3).
- `data/front-sql-guard.spec.ts` : `goals` ajouté à `SQL_ON_TABLE` (test : `'DELETE FROM goals'` détecté, `'const goals = []'` non). **Attention** : le motif est insensible à la casse ; après l'ajout, une phrase de commentaire comme « update goals … » ou « from goals » dans un fichier du front est signalée. Formuler autrement (« met à jour les objectifs ») plutôt que d'assouplir la garde.

### 5.2 Logique pure : `widgets/goals/goal-progress.ts`
```ts
export type GoalState = 'done' | 'overdue' | 'today' | 'soon' | 'later' | 'open';
/** done : currentValue >= targetValue ; sinon selon dueOn : < today → overdue ; = today → today ;
 *  1 à 7 jours → soon ; au-delà → later ; sans échéance → open. */
export function goalState(goal: Goal, today: LocalDateIso): GoalState;
/** floor(100 × current / target), plafonné à 100 ; 100 seulement si atteint. */
export function progressPercent(goal: Pick<Goal, 'currentValue' | 'targetValue'>): number;
export type GoalSort = 'due' | 'progress' | 'created';
/** Toujours : non atteints puis atteints (atteints par completedAt décroissant).
 *  due : avec échéance (dueOn croissant), puis sans (createdAt croissant) ;
 *  progress : current/target décroissant, puis dueOn, puis createdAt ;
 *  created : createdAt décroissant. Égalités : id. */
export function sortGoals(goals: readonly Goal[], sort: GoalSort): Goal[];
/** Non archivés ; étiquette égale sans casse si `tag` non nul ; atteints exclus si !showCompleted. */
export function visibleGoals(goals: readonly Goal[], config: GoalsConfig): Goal[];   // GoalsConfig : §5.5 (même lot)
export function sameTag(a: string, b: string): boolean;               // a.toLowerCase() === b.toLowerCase()
/** Étiquettes distinctes sans casse ; orthographe du plus ancien objectif ; triées par Intl.Collator('fr', { sensitivity: 'base' }). */
export function distinctTags(goals: readonly Goal[]): string[];
/** hbTrim ; '' → null ; si une étiquette de `others` est égale sans casse, son orthographe. `others` =
 *  distinctTags des objectifs SAUF celui qu'on modifie : on peut donc changer la casse d'une étiquette
 *  qu'il est seul à porter ; si d'autres objectifs la portent, leur orthographe l'emporte (GR3). */
export function canonicalTag(raw: string, others: readonly string[]): string | null;
export type CountParse =
  | { readonly kind: 'ok'; readonly value: number }
  | { readonly kind: 'notANumber' }
  | { readonly kind: 'tooLarge' };
/** Retire U+0020, U+00A0, U+202F ; vide ou autre chose que des chiffres ASCII → notANumber ;
 *  plus de 13 chiffres ou > 10¹² → tooLarge ; sinon ok. */
export function parseCount(text: string): CountParse;
export function isolate(text: string): string;                         // '\u2068' + text + '\u2069'
```
Dates par `core/time` uniquement (`daysBetween`, `compareLocalDates`) ; instants comparés en chaîne (format fixe ADR-003 §3.1.1). Aucun `Date`, aucun `localeCompare`.

### 5.3 Store : `core/goals/goal.store.ts` (+ `index.ts`)
`providedIn: 'root'`, importé seulement par le widget (paresseux). Signaux `goals`, `loading`, `error`. `refresh()` au premier usage, au retour visible et au `focus` (`DueRefresher` sans échéance) ; ne rejette jamais (`error`). Actions `create`, `update`, `addProgress`, `setArchived`, `remove` : appel du dépôt, puis **remplacement local par la ligne renvoyée** (insertion, remplacement, retrait), puis `CalendarChanges.notify('goals')` ; un échec rejette sans toucher `error` ; `not_found` déclenche aussi un `refresh()`. Aucune écriture optimiste (GT4). Fake : `core/testing/fake-goal.repository.ts` (sémantique du §4.2, `ManualClock`).

### 5.4 Source calendrier
- `widgets/goals/goal-calendar.ts` (pur) : `goalEvents(goals, days: { firstOn; lastOn }, today): CalendarEvent[]`. Retenus : `archivedAt === null`, non atteint, `dueOn !== null`. Id `goals:<id>:`, `sourceType: 'goals'`, `occurrenceKey: null`, titre = titre de l'objectif. `dueOn >= today` → `all-day` sur `dueOn` si dans `[firstOn, lastOn]`, `tone: 'attention'` ; `dueOn < today` → `all-day` sur `today` si dans la plage, `tone: 'danger'`, `status: 'overdue'`, `originalOn: dueOn`.
- `widgets/goals/goals.calendar-source.ts` : `GoalsCalendarSource` (`providedIn: 'root'`), `GOAL_REPOSITORY.list()` puis `goalEvents(…, rangeLocalDates(range), Today.date())` ; un rejet rejette la source.

### 5.5 Configuration : `widgets/goals/goals.config.ts`
N'importe que `valibot` (elle sera importée par la définition, donc par le bundle initial, en G3). Livrée en G2 parce que `visibleGoals` en dépend ; aucune définition de widget en G2.
```ts
export const GOALS_CONFIG_VERSION = 1;
const tag = v.pipe(v.string(), v.check((t) => { const n = [...t].length; return n >= 1 && n <= 32; }));
export const goalsConfigSchema = v.object({
  tag: v.nullable(tag),                                   // null = toutes les étiquettes
  showCompleted: v.boolean(),
  sort: v.picklist(['due', 'progress', 'created']),
});
export type GoalsConfig = v.InferOutput<typeof goalsConfigSchema>;
export const goalsDefaults = (): GoalsConfig => ({ tag: null, showCompleted: true, sort: 'due' });
```
`v.object` (ADR-001 §3.4) : clé inconnue retirée ; valeur invalide → placeholder de l'hôte avec réinitialisation.

---

## 6. Widget `goals` (G3)

### 6.1 Définition
```ts
// widgets/goals/goals.definition.ts
export const goalsWidget = defineWidget<GoalsConfig>({
  type: 'goals', titleKey: 'widgets.goals.title', descriptionKey: 'widgets.goals.description',
  icon: 'pi pi-bullseye',
  loadComponent: () => import('./goals.component').then((m) => m.GoalsComponent),
  loadCalendarSource: () => import('./goals.calendar-source').then((m) => m.GoalsCalendarSource),
  size: { min: { w: 3, h: 2 }, default: { w: 4, h: 4 }, max: { w: 8, h: 8 } },
  config: { version: GOALS_CONFIG_VERSION, schema: goalsConfigSchema, defaults: goalsDefaults, migrations: {} },
  permissions: [],
});
```
Enregistrement dans `widgets/widgets.providers.ts` (ordre alphabétique). Pas de `maxInstances`, pas de `removeConfirmKey` (GD4 : rien n'est supprimé avec le widget).

### 6.2 Fichiers
```
G2  créer    widgets/goals/goals.config.ts (+ .spec.ts)                    §5.5
G3  créer    widgets/goals/goals.definition.ts (+ .spec.ts)
G3  créer    widgets/goals/goals.component.ts (+ .html, + .spec.ts)          liste, états, ±1, archivés
G3  créer    widgets/goals/goal-detail.component.ts (+ .html, + .spec.ts)    fiche (§6.4)
G3  créer    widgets/goals/goals-display-panel.component.ts (+ .html, + .spec.ts)  affichage (§6.5)
G3  créer    widgets/goals/goal-form.ts (+ .spec.ts)                          formulaire pur, dueShortcut
G3  modifier widgets/widgets.providers.ts, core/i18n/fr.json
G3  modifier widgets/calendar/calendar-label.ts (KNOWN_SOURCES += 'goals'),
             widgets/calendar/calendar-sources-panel.component.ts (NAMED_SOURCES += 'goals') (+ specs)
G3  modifier apps/web/scripts/check-initial-bundle.mjs                        FORBIDDEN += les six goal_*
```

### 6.3 Liste (`GoalsComponent`, `app-goals-widget`)
Standalone, OnPush, signaux. Injecte `injectWidgetContext<GoalsConfig>()`, `GoalStore`, `Today`, `TimeDisplay`, `TranslocoService`. Calculés : `visible` (`visibleGoals` puis `sortGoals`), `archived`, `tags` (`distinctTags` des non archivés), `view`.
- **Barre** (`text-xs text-fg-muted`) : résumé `summary { count }` (+ `pi pi-tag` + étiquette filtrée, `<bdi>`) ; bouton `btn btn-invisible btn-icon btn-compact` `pi pi-sliders-h` « Affichage » (`aria-expanded`, ouvre §6.5).
- **Ligne** (`box-row`, liste `<ul>` défilante, `aria-label` `listLabel`) :
  - ligne 1 : titre tronqué en `<bdi>` (`title` = titre isolé) ; si étiquette et pas de filtre : pastille `rounded-pill border border-default px-2 text-xs text-fg-muted` en `<bdi>` ; boutons `btn btn-invisible btn-icon btn-compact` « − » (`pi pi-minus`, désactivé à 0) et « + » (`pi pi-plus`, désactivé à 10¹²), noms `decrement` / `increment { title }` (titre passé par `isolate()`), désactivés aussi pendant leur appel ; bouton [i] `pi pi-info-circle` « Détails de <titre> » ;
  - ligne 2 : barre `role="progressbar"` (`aria-valuemin="0"`, `aria-valuemax` = cible, `aria-valuenow` = `min(actuelle, cible)`, `aria-valuetext` = `valueText` ou `valueTextNoUnit`, `aria-labelledby` = id du titre) : piste `h-1.5 rounded-pill bg-canvas-inset border border-muted`, remplissage `h-full rounded-pill` en `bg-accent-emphasis` (atteint : `bg-success-emphasis`) et `[style.width.%]="progressPercent"` (permis, V18) ;
  - ligne 3 (`text-xs text-fg-muted tabular-nums`) : `progress { current, target, unit, percent }` si l'unité est non nulle, sinon `progressNoUnit { current, target, percent }` (nombres par `Intl.NumberFormat('fr')`, unité passée par `isolate()` : un `<bdi>` ne peut pas entrer dans un message traduit), puis l'état : atteint → `pi pi-check-circle text-success` + `doneOn { date }` ; `overdue` → `pi pi-exclamation-circle` + `text-danger` `overdueOne/Many { count }` ; `today` → `text-attention` `dueToday` ; `soon` → `text-attention` `dueIn_one/_other { count }` ; `later` → `dueOn { date }` (`TimeDisplay.formatLocalDate`, `day-month` ou `short` comme `todo-due.ts`) ; `open` → rien. La couleur n'est jamais seule : icône ou texte.
  - Densité (requêtes de conteneur) : sous **20rem**, pastille et « − » masqués ; sous **11rem**, ligne 3 réduite au pourcentage.
- **États** (`view`) : `loading` (`loading`, `role="status"`) ; `unavailable` (`flash flash-danger` `common.desktopOnly`) ; `error` (`flash flash-danger` `loadError` + bouton `retry`) ; `empty` (aucun objectif non archivé : `empty-state` `pi pi-bullseye`, `empty`, bouton primaire `create`) ; `filtered-empty` (`emptyTag { tag }` + bouton `showDisplay`) ; `all-done-hidden` (`allDoneHidden`) ; sinon `list`.
- **Pied** : bouton défaut compact `new` (fiche vide, étiquette = celle du filtre) ; section repliée `archivedSection { count }` : titre en `<bdi>`, `restore`, `delete` (confirmation en ligne `confirmDelete { title }`, titre isolé).
- Zone `role="status"` : `saved`, `archivedDone`, `restored`, `deleted` ; erreur d'action → `flash flash-danger` `actionError` (`forbidden` → `limit` ; `unavailable` → `common.desktopOnly`).

### 6.4 Fiche (`GoalDetailComponent`, panneau dans la carte)
Remplace le corps (DESIGN §3) ; premier élément : bouton `back` (`pi pi-arrow-left`). Échap = Annuler ; le focus revient au bouton d'origine ([i] ou `new`).
- Champs empilés, libellés visibles : `form.title` ; `form.tag` (texte, `<datalist>` des étiquettes existantes, S1) ; `form.current` et `form.target` (`<input type="text" inputmode="numeric">`, `parseCount`) + bouton `form.reached` (recopie la cible dans l'actuelle) ; `form.unit` (placeholder `form.unitExample` « niveaux ») ; `form.due` (`<input type="date">`, min 1900-01-01, max 2199-12-31) + boutons compacts `form.inWeek`, `form.inMonth`, `form.inThreeMonths` (`dueShortcut(Today.date(), …)`) et `form.noDue`.
- `goal-form.ts` (pur) :
  - `newGoalForm(tag: string | null)`, `goalToForm(goal)` ;
  - `formToInput(state, otherTags): { input } | { errors }`, où `otherTags` = `distinctTags` des objectifs **sauf** celui de la fiche (§5.2). Erreurs par champ : titre `required` / `tooLong` / `invalidChar` ; étiquette et unité `tooLong` / `invalidChar` (vide → `null`) ; valeurs `notANumber` / `tooLarge` (depuis `parseCount`), cible `tooSmall` (0) ; échéance `invalid`. Caractère refusé : même ensemble que `has_hidden_char` (§4.1). Étiquette passée par `canonicalTag` ;
  - `dueShortcut(today: LocalDateIso, span: 'week' | 'month' | 'quarter'): LocalDateIso` : `addDays(today, 7)`, `addMonths(today, 1)`, `addMonths(today, 3)` (jour borné à la fin du mois, V11).
- Actions : `save` (primaire, désactivé pendant l'appel) ; `cancel` ; pour un objectif existant `archive` / `restore` et `delete` (confirmation en ligne). Création sans doublon (GT6). Erreur Rust `invalid_input` → message sous le champ désigné par `field` (`commandErrorDetails`) ; `aria-invalid` + `aria-describedby`.

### 6.5 Panneau Affichage (`GoalsDisplayPanelComponent`)
Même mécanique que §6.4 (retour, Échap, focus rendu au bouton « Affichage »). `<select class="field">` `display.tag` : `display.allTags`, puis `tags`. L'option sélectionnée est celle pour laquelle `sameTag(config.tag, option)` est vrai (« skyblock » en config sélectionne « SkyBlock ») ; seulement si aucune ne correspond, l'étiquette de config est ajoutée avec `display.unusedTag { tag }`. Interrupteur `switch` `display.showCompleted`. Radios `display.sort` (`sortDue`, `sortProgress`, `sortCreated`). Chaque changement → `ctx.updateConfig` aussitôt ; `saving` / `saved` en 12 px `text-fg-muted` ; échec → `saveError`, contrôles rétablis.

### 6.6 i18n (`widgets.goals`, extraits ; textes complets à écrire en G3)
`title` « Objectifs » ; `description` « Objectifs suivis à la main : progression, échéance, étiquette » ; `empty` « Aucun objectif. » ; `create` « Créer un objectif » ; `new` « Nouvel objectif » ; `summary_one/_other` « {{ count }} objectif / objectifs » ; `listLabel` « Objectifs » ; `progress` « {{ current }} / {{ target }} {{ unit }} · {{ percent }} % » ; `progressNoUnit` « {{ current }} / {{ target }} · {{ percent }} % » ; `valueText` « {{ current }} sur {{ target }} {{ unit }}, {{ percent }} % » ; `valueTextNoUnit` « {{ current }} sur {{ target }}, {{ percent }} % » ; `increment` « Ajouter 1 à {{ title }} » ; `decrement` « Retirer 1 à {{ title }} » ; `details` « Détails de {{ title }} » ; `doneOn` « Atteint le {{ date }} » ; `dueToday` « Échéance aujourd'hui » ; `dueIn_one/_other` « Échéance demain / dans {{ count }} jours » ; `dueOn` « Échéance : {{ date }} » ; `overdueOne` « En retard d'un jour » ; `overdueMany` « En retard de {{ count }} jours » ; `emptyTag` « Aucun objectif avec l'étiquette {{ tag }}. » ; `allDoneHidden` « Tous les objectifs affichés sont atteints. » ; `showDisplay` « Modifier l'affichage » ; `archivedSection` « Archivés ({{ count }}) » ; `limit` « 200 objectifs au plus. » ; `loadError` « Impossible de lire les objectifs. » ; `form.*`, `display.*`, `errors.*` (§6.4, §6.5). Tout texte utilisateur interpolé (`title`, `unit`, `tag`) passe par `isolate()`. Pluriels par `Intl.PluralRules` (précédent `habit-label.ts`). Calendrier : `widgets.calendar.source.goals` « Objectif », `sourceName.goals` « Objectifs », `description` « Rappels, tâches, habitudes et objectifs, en agenda ou par mois ».

---

## 7. Cas limites
| # | Cas | Comportement |
|---|---|---|
| GL1 | 23/30 puis sept fois +1 | 30/30 : `completedAt` posé, coche, ligne déplacée parmi les atteints |
| GL2 | 30/30 puis −1 ; cible portée de 30 à 40 | `completedAt` effacé dans les deux cas ; à nouveau ouvert |
| GL3 | 30/30, titre modifié | `completedAt` conservé (`COALESCE`) |
| GL4 | −1 à 0 ; +1 à 10¹² | « − » désactivé à 0, « + » désactivé à 10¹² ; appel forgé → ligne inchangée, aucune écriture |
| GL5 | Clics rapides sur « + » dans deux widgets | Chaque pas compté (SQL atomique) ; chaque widget relit la ligne renvoyée, l'autre au `focus` |
| GL6 | Fiche ouverte dans A, +1 dans B, puis « Enregistrer » dans A | La valeur de la fiche l'emporte (dernier écrit gagne, GT5) |
| GL7 | Double clic sur « Enregistrer » à la création | Id unique (GT6) : `conflict` → `update`, aucun doublon |
| GL8 | 201e objectif | `limit_reached` → « 200 objectifs au plus. », rien n'est écrit |
| GL9 | « skyblock » saisi alors qu'un autre objectif porte « SkyBlock » | Enregistré « SkyBlock » ; filtre « SkyBlock » insensible à la casse |
| GL9b | Seul objectif portant « Skyblock », corrigé en « SkyBlock » | Enregistré « SkyBlock » (l'objectif édité est exclu de `otherTags`) |
| GL10 | Échéance passée à la création | Permise ; aussitôt « En retard », reportée sur aujourd'hui dans le Calendrier |
| GL11 | Minuit passé fenêtre ouverte ; fuseau changé | `Today` change : états et calendrier recalculés ; dates murales inchangées, `completedAt` réaffiché dans le nouveau fuseau |
| GL12 | Changement d'heure (2026-10-25, 2027-03-28) | Sans effet : dates murales, instants UTC |
| GL13 | Restauration armée | Écritures → `unavailable` (`ensure_writable`) ; lecture permise |
| GL14 | Archive avec une ligne `goals` hors `CHECK` (date `2026-02-30`, `current` négatif, titre de 300 caractères, NUL, id sans tirets, type faux) | Archive **refusée** à la restauration (`IntegrityFailed`, §4.4). Si une telle ligne apparaissait quand même : absente de `goal_list` (GT3), nombre journalisé, liste lisible |
| GL15 | Titre ou étiquette avec U+202E | Refusé à l'écriture (`invalid_input`) ; s'il apparaît quand même, affiché isolé (`<bdi>`, `isolate()`) |
| GL16 | Config avec une étiquette qu'aucun objectif ne porte (après suppression) | `filtered-empty`, config intacte, choix « Toutes » possible ; une différence de casse seule ne compte pas comme absente (§6.5) |
| GL17 | Config invalide (étiquette de 33 caractères, `sort` inconnu) ; clé inconnue | Placeholder de l'hôte avec réinitialisation ; clé retirée |
| GL18 | Suppression du widget ; d'un tableau ; import de configuration | Objectifs conservés (GD4, GD6) |
| GL19 | Hors Tauri (`npm run web:start`) | `unavailable` → `common.desktopOnly`, aucune exception non gérée |
| GL20 | « 1 000 000 000 » saisi avec espaces fines | Accepté (`parseCount`) ; affiché « 1 000 000 000 » |
| GL21 | Échéance « Dans 1 mois » un 31 janvier | Fin février (2027-02-28 ; 2028-02-29 en année bissextile) |
| GL22 | Hors-ligne, synchronisation, conflits multi-postes | Sans objet (local, mono-poste) |

---

## 8. Sécurité
- Surface JS ajoutée : six commandes d'app, aucune permission de plugin, aucun chemin, URL ni SQL venu du front. Entrées bornées avant le disque (UUID, points de code, entiers, date stricte, `delta` borné sans débordement).
- Texte utilisateur **uniquement par interpolation** (`[attr.title]`, `aria-*` compris), isolé (`<bdi>`, `isolate()`) ; aucun `innerHTML` ni `bypassSecurityTrust*` (gardes existantes). Caractères de contrôle et bidi refusés à l'écriture, isolés à l'affichage.
- Archive forgée : refusée à la restauration (§4.4) ; lecture tolérante en défense en profondeur ; SQL confiné par une garde permanente (§4.3).
- Résiduel (`docs/SECURITY-NOTES.md`) : un XSS peut modifier ou supprimer des objectifs (pas de sauvegarde avant suppression, comme tâches et habitudes). Aucune donnée secrète ; objectifs absents de l'export JSON (GD6).
- Journaux : nombre de lignes écartées seulement, jamais de contenu.

---

## 9. Tests à écrire (résumé par lot ; détail en §10)
- Rust : `src/data/tests/goals_tests.rs`, `src/data/tests/validate_tests.rs` (`plain_text`, `has_hidden_char`), `src/backup/validate_tests.rs` (étape 5b), `src/capability_tests.rs` (permissions, garde SQL).
- Front : `goal-wire.spec.ts`, `tauri-goal.repository.spec.ts`, `goal.store.spec.ts`, `goal-progress.spec.ts`, `goal-calendar.spec.ts`, `goals.calendar-source.spec.ts`, `goals.config.spec.ts` (G2) ; `goal-form.spec.ts`, composants (G3).

---

## 10. Lots (depuis `F:/Marius/Projects/homebase`, lettre de lecteur en **majuscule**)

Ordre G1 → G2 → G3 ; revue `reviewer` après chaque lot. Un lot bloqué s'arrête et rapporte.

### G1 : Rust (V11, `data/goals.rs`, commandes, capacités, restauration)
Fichiers : créer `migrations/V11__goals.sql`, `src/data/goals.rs`, `src/data/tests/goals_tests.rs` ; modifier `src/db.rs`, `migrations/checksums.json`, `src/data/{mod,validate}.rs`, `src/data/tests/validate_tests.rs`, `build.rs`, `src/lib.rs`, `capabilities/default.json`, `src/capability_tests.rs`, `src/backup/validate.rs` (étape 5b, §4.4), `src/backup/sqlite.rs` (l. 70 → 11), `src/backup/validate_tests.rs` (l. 629 `supported: 11` ; l. 634-641 archive **11** + fausse migration **12**, `archive: 12` ; nouveau test `expected_schema_of_version_11_matches_a_real_database` : `goals` présente, absente de V10 ; tests de l'étape 5b), `apps/web/src/app/data/migrations.spec.ts` (table `goals` dans la liste).
- **CA-G1-1** Texte de V11 identique au §3 ; `npm run test` (dont `test:data`) et `npm run rust:test` verts.
- **CA-G1-2** `CHECK` : une insertion refusée par valeur fautive (titre vide, 201 points de code, NUL ; étiquette et unité vides ou trop longues ; `current` −1 et 10¹² + 1 ; `target` 0 ; `due_on` `2026-02-30` ; instants mal formés ; id en majuscules, id `000000000000000000000000000000000000` (36 zéros), id `0000000-00000-0000-0000-000000000000` (tiret déplacé) ; `completed_at` incohérent dans les deux sens). L'id `00000000-0000-0000-0000-000000000000` est accepté.
- **CA-G1-3** Lecture tolérante : pour **chaque** `CHECK` de V11 (dont les deux ids fautifs de CA-G1-2), une ligne forgée par `ignore_check_constraints` est absente de `list`, les lignes saines (dont l'id `00000000-0000-0000-0000-000000000000`) restent ; une ligne de **type faux** forgée selon §4.5 est absente aussi (S4 : si le forgeage échoue, vecteur retiré et écart rapporté). Le compte journalisé vaut le nombre de lignes forgées (`NOT COALESCE`).
- **CA-G1-4** Restauration : une archive en version 11 avec un objectif sain est acceptée ; la même avec une ligne forgée par `CHECK` (mêmes vecteurs que CA-G1-3, liste partagée entre les deux fichiers de tests) et avec la ligne de type faux → `IntegrityFailed`.
- **CA-G1-5** Fonctions métier (`FixedClock`) : chaque ligne du tableau §4.2 ; GL1 à GL4, GL8 (le 201e refusé, `conflict` avant la limite), GL13 ; `delta` 0, `i64::MIN`, `i64::MAX`, 10¹² + 1 → `invalid_input { field: "delta" }` sans panique ; −10¹² et 10¹² acceptés ; textes stockés coupés ; `completedAt` posé à la création si actuelle ≥ cible ; ordre de `list`.
- **CA-G1-6** DTO : camelCase exact ; champ inconnu refusé ; clé `tag`, `unit` ou `dueOn` absente refusée ; `{ "currentValue": 1.5 }` refusé.
- **CA-G1-7** `plain_text` / `has_hidden_char` : coupe `hb_trim` ; 200 « é » acceptés, 201 refusés ; **en position intérieure** (`"a\u{…}b"`) : U+202E, U+2066, U+200B, U+FEFF, `\n`, U+0085 refusés, U+202F, U+2010, U+206A acceptés ; aux bords, U+FEFF, `\n`, U+0085 et U+202F sont retirés par la coupe (texte accepté).
- **CA-G1-8** `default.json` ne gagne que les six `allow-goal-*` ; commandes dans les deux `invoke_handler` ; garde `goal_sql_stays_in_data_goals` verte et son auto-test (§4.3) ; `npm run rust:fmt:check`, `npm run rust:lint` verts ; aucun `unwrap()` ni `Timestamp::now` hors tests.

### G2 : front (données, store, logique pure, configuration, source calendrier)
Fichiers : `data/{models,repositories,index}.ts`, `data/goals.tokens.ts`, `data/tauri/{tauri-goal.repository,goal-wire}.ts` (+ specs), `data/front-sql-guard.spec.ts`, `core/goals/{goal.store,index}.ts` (+ spec), `core/testing/fake-goal.repository.ts`, `widgets/goals/{goals.config,goal-progress,goal-calendar,goals.calendar-source}.ts` (+ specs). Aucune définition de widget dans ce lot.
**Attention** (§5.1) : `SQL_ON_TABLE` est insensible à la casse ; après l'ajout de `goals`, ne pas écrire « update goals », « from goals »… en commentaire.
- **CA-G2-1** `goal-wire.spec.ts` : DTO valide accepté ; id `00000000-0000-0000-0000-000000000000` accepté (passe `<SANE>`), id de 36 zéros et id à tiret déplacé refusés (refusés aussi par `<SANE>`) ; titre de 200 caractères astraux accepté, 201 refusé ; titre `"   "` accepté (le front est plus large que `<SANE>`) ; clé inconnue, `currentValue` 1.5, `targetValue` 0, `completedAt` incohérent → `corrupt_data` ; bidi accepté.
- **CA-G2-2** `tauri-goal.repository.spec.ts` : noms et arguments exacts, entrée recopiée sans champ en trop, `unavailable` hors Tauri, `limit_reached` → `forbidden`.
- **CA-G2-3** `goal.store.spec.ts` : relecture au premier usage et au `focus` ; chaque action remplace la ligne et appelle `notify('goals')` ; un échec ne touche ni la liste ni `error` ; `not_found` relit.
- **CA-G2-4** `goal-progress.spec.ts` : `progressPercent` (23/30 → 76, 299/300 → 99, 32/30 → 100) ; `goalState` aux bornes (veille, jour J, J+1, J+7, J+8, atteint en retard → `done`) ; les trois tris et leurs égalités ; `visibleGoals` (archivés, casse, `showCompleted`) ; `canonicalTag` (GL9, GL9b, `''` → `null`) ; `distinctTags` ; `parseCount` : `"1 000 000"` et `"1\u202F000"` → `ok`, `""`, `"-1"`, `"1e3"`, `"1,5"` → `notANumber`, `"1000000000001"` et `"99999999999999999999"` → `tooLarge`, `"1000000000000"` → `ok`.
- **CA-G2-5** `goal-calendar.spec.ts` : échéance dans la plage (`attention`) ; hors plage absente ; retard reporté sur aujourd'hui (`danger`, `overdue`, `originalOn`), absent si aujourd'hui hors plage ; atteint, archivé, sans échéance absents ; id `goals:<id>:`.
- **CA-G2-6** `goals.config.spec.ts` : défaut valide ; étiquette de 32 acceptée, 33 et vide refusées ; `sort` inconnu refusé ; clé inconnue retirée ; `rg -n "^import" apps/web/src/app/widgets/goals/goals.config.ts` ne montre que `valibot`.
- **CA-G2-7** Commandes de G1 vertes ; `npm run web:build` réussit ; aucun `any`, aucun `Date`.

### G3 : widget
Fichiers G3 du §6.2.
- **CA-G3-1** Mesurer le total initial **avant** toute modification de G3 (`npm run web:build`), puis après ; les deux au rapport.
- **CA-G3-2** `npm run web:check-bundle` vert avec les six `goal_*` dans `FORBIDDEN`, c'est-à-dire total initial ≤ 484,82 kB (référence 482,83 kB + 2 kB, V15). Dépassement : **s'arrêter et rapporter** ; ne pas lancer `web:bundle-baseline` (décision de Marius).
- **CA-G3-3** `goal-form.spec.ts` : aller-retour `goalToForm` → `formToInput` ; chaque erreur du §6.4 ; GL9 et GL9b ; `dueShortcut` : 2026-12-29 `week` → 2027-01-05, 2027-01-31 `month` → 2027-02-28, 2028-01-31 `month` → 2028-02-29, 2026-11-30 `quarter` → 2027-02-28.
- **CA-G3-4** Composants (fake, `ManualClock`, `provideAppI18n()`) : états `loading`, `unavailable`, `error` + Réessayer, `empty`, `filtered-empty`, `all-done-hidden`, `list` ; ±1 (bouton désactivé pendant l'appel, « − » à 0, « + » à 10¹²) ; barre (`aria-valuenow` borné, `aria-valuetext`, variante sans unité sans double espace) ; retard, échéance proche, atteint ; fiche (création, double clic GT6, erreur sous le champ, raccourcis d'échéance, Échap et focus rendu) ; archivés (restaurer, supprimer avec confirmation) ; panneau Affichage (`updateConfig`, échec rétabli, config « skyblock » sélectionne « SkyBlock » sans `unusedTag`) ; titre `<img src=x onerror=alert(1)>` rendu en texte ; titre et étiquette dans des `<bdi>`, textes interpolés isolés ; aucun texte en dur.
- **CA-G3-5** Calendrier : `sourceLabel` d'un événement `goals` = « Objectif » ; panneau des sources : « Objectifs ».
- **CA-G3-6** `rg -n "@tauri-apps|innerHTML|bypassSecurityTrust|href=" apps/web/src/app/widgets/goals --glob '!*.spec.ts'` vide ; `git diff --stat -- apps/desktop` vide pour G3 ; classes sémantiques seulement (`check-design-tokens`).

Commandes de chaque lot : `npm run format:check`, `npm run lint`, `npm run test`, `npm run rust:fmt:check`, `npm run rust:lint`, `npm run rust:test`, `npm run web:build`, `npm run web:check-bundle`. Rapport : fichiers, résultats, S1, S2, S4 confirmées ou non, écarts.

---

## 11. Vérifications manuelles (Marius, `npm run dev`, puis exe de release pour M-GO-8)
- **M-GO-1** Ajouter « Objectifs » : état vide ; créer « Atteindre le niveau 30 en Farming », étiquette « SkyBlock », 23 / 30 « niveaux », « Dans 1 mois » : ligne « 23 / 30 niveaux · 76 % », barre, « Échéance : … ».
- **M-GO-2** Sept fois « + » : coche, « Atteint le … », ligne en bas ; une fois « − » : de nouveau ouvert.
- **M-GO-3** Nouvel objectif, taper « sky » dans Étiquette : « SkyBlock » proposé (S1) ; enregistrer « skyblock » : affiché « SkyBlock ».
- **M-GO-4** Deuxième widget sur un tableau Hypixel, Affichage › étiquette « SkyBlock », tri « Progression », masquer les atteints : seuls les objectifs SkyBlock ouverts, aucun autre ; « + » dans l'un, revenir sur l'autre : valeur à jour.
- **M-GO-5** Calendrier : l'échéance apparaît (Agenda et Mois), nom « Objectif : … » ; échéance mise à hier : reportée sur aujourd'hui « en retard » ; « Sources affichées » liste « Objectifs ».
- **M-GO-6** Archiver : disparaît du widget et du calendrier, visible dans « Archivés (1) » ; restaurer ; supprimer (confirmation) ; supprimer le widget puis le rajouter : objectifs intacts.
- **M-GO-7** Objectif « 1 000 000 000 coins » saisi avec espaces : accepté et affiché groupé ; sauvegarde puis restauration : objectifs présents ; export JSON de configuration : aucun objectif.
- **M-GO-8** Tailles 3 × 2, 4 × 4, 8 × 8 ; thèmes clair et sombre, carte teintée ; clavier seul (Tab, Entrée, Échap) ; Narrateur : « 23 sur 30 niveaux, 76 % » sur la barre ; exe de release : barre remplie.

---

## 12. Risques
- **GR1** Ligne forgée hors `CHECK` : l'archive est refusée à la restauration (§4.4, décision de l'orchestrateur) ; si une ligne passait quand même (défaut futur), elle serait écartée de la lecture, invisible et non supprimable depuis l'interface, et compterait dans la limite de 200. Résiduel faible.
- **GR2** Dernier écrit gagne entre une fiche ouverte et un « + » ailleurs (GL6) : accepté (mono-utilisateur, un seul tableau visible à la fois).
- **GR3** Comparaison sans casse par `toLowerCase` : « SKYBLOCK » et « skyblock » fusionnent, pas « Ecole » et « École » (voulu : pas de pliage des accents). Changer la casse d'une étiquette portée par **plusieurs** objectifs est impossible en v1 (l'orthographe des autres l'emporte) : il faudrait un renommage global, hors périmètre.
- **GR4** Bundle : marge ≈ 1,3 kB seulement (V15, S2) ; arrêt et décision de Marius si elle est dépassée.
- **GR5** Pas d'historique (GD5) : une erreur de saisie efface la valeur précédente ; la sauvegarde quotidienne reste le filet.

---

## 13. Amendements
*Appliqués le 2026-12-29* (PLAN, ADR-001 à ADR-004, DESIGN, SECURITY-NOTES, ROADMAP, puis `docs/specs/calendar-occurrences.md` §3.7 en fin de G3).
- **`docs/ROADMAP.md`, phase 3** : *appliqué le 2026-12-29* (spec cochée, lots G1 à G3 et vérifications M-GO-1 à M-GO-8). *Reste, en fin de lots : à la ligne « Sauvegardes : contraintes CHECK non revérifiées… », ajouter « `goals` : contrôle explicite à la restauration (étape 5b) et lecture tolérante (spec goals-widget GT3) ».* **Sans objet** (spec backup-restore-checks, 2026-12-29) : cette ligne de la ROADMAP et l'étape 5b n'existent plus.
- **`docs/PLAN.md` §5 « Objectifs »** : « *Amendement (spec goals-widget)* : valeur actuelle / cible entières avec unité libre, atteint à la cible ; échéance facultative (date murale) affichée dans le Calendrier ; une étiquette libre, filtre par widget ; objectifs globaux, archivables ; sans historique ; table `goals` (V11) en commandes Rust ; sauvegarde seulement (`docs/specs/goals-widget.md`). »
- **ADR-001 §3.2** (`loadCalendarSource`) : « *Amendement (spec goals-widget)* : source `goals`. »
- **ADR-002**, O3 avancement : « `goals` (V11) : commandes Rust typées seulement, longueurs en points de code, archive refusée si une ligne sort des `CHECK`, lecture tolérante en défense ».
- **ADR-003 §1** : ligne Objectifs : « échéance = date murale ; `completed_at` instant ».
- **ADR-004** : §1.1, retirer « objectifs viendront plus tard » ; §3.2.3, ligne « Objectifs » (`goals.calendar-source.ts`, ouverts avec échéance, `all-day`, ton `attention`, retard reporté sur aujourd'hui en `danger`) ; D10 : ton `attention` = échéance d'objectif.
- **`docs/DESIGN.md` §3** : « **Ligne d'objectif** *(amendement, spec goals-widget)* : titre en `<bdi>`, pastille d'étiquette pilule 12 px, boutons −/+ invisibles compacts, barre de progression (piste `bg-canvas-inset` + `border-muted`, remplissage `bg-accent-emphasis`, atteint `bg-success-emphasis`, `role="progressbar"` avec `aria-valuetext`), ligne de métadonnées 12 px (valeur, pourcentage, échéance ; retard = icône + `text-danger`, proche = `text-attention`) ; fiche avec « Enregistrer » explicite. »
- **`docs/SECURITY-NOTES.md`** : six commandes `goal_*` (entrées bornées, texte sans contrôle ni bidi, affichage isolé) ; archive refusée si une ligne `goals` sort des `CHECK` ; résiduel XSS : modification et suppression d'objectifs sans sauvegarde préalable.
- **`docs/specs/calendar-occurrences.md` §3.7** : `source.goals` « Objectif », `sourceName.goals` « Objectifs », nouvelle `description`.

---

## 14. Amendements après revue (2026-12-29)
Revue indépendante, verdict « OK avec réserves », rien de critique ; tout est appliqué :
1. **Forme de l'id** (§3, §4.2, §5.1, CA-G1-2, CA-G1-3, CA-G2-1) : `CHECK` de V11 et `<SANE>` exigent la forme `8-4-4-4-12` (tirets aux positions 9, 14, 19, 24, exactement quatre) ; règle « le front accepte tout ce que `<SANE>` laisse passer ».
2. **`goals.config.ts` en G2** (§5.5, §6.2, CA-G2-6) : `visibleGoals` en dépend ; aucune définition en G2.
3. **Type faux** (§4.5, S4, CA-G1-3) : forgé par `writable_schema` (STRICT retiré puis rétabli), à défaut vecteur retiré.
4. **Bundle** (V15, S2, CA-G3-1, CA-G3-2, GR4) : comparaison à la référence, plafond 484,82 kB, mesure avant G3, arrêt si dépassé.
5. `NOT COALESCE((<SANE>), 0)` pour compter les lignes écartées (§4.2, §4.4).
6. `progressNoUnit` / `valueTextNoUnit` ; unité et titre interpolés par `isolate()` (§6.3, §6.6).
7. `parseCount` renvoie `ok` / `notANumber` / `tooLarge` (§5.2, CA-G2-4).
8. `dueShortcut` pur avec vecteurs de fin de mois (§6.4, CA-G3-3, GL21).
9. `canonicalTag` sur les étiquettes des **autres** objectifs ; leur orthographe l'emporte (§5.2, GL9b, GR3).
10. Panneau Affichage : sélection par `sameTag` (§6.5, GL16).
11. « + » désactivé à 10¹² (§6.3, GL4).
12. `delta` validé par `(-MAX..=MAX).contains(&delta)` (§4.2, CA-G1-5).
13. Vecteurs de caractères en position intérieure (CA-G1-7).
14. Garde permanente `goal_sql_stays_in_data_goals` au lieu d'un `rg` ponctuel (§4.3, CA-G1-8).
15. `UPDATE … RETURNING` **non adopté** : aucun précédent dans `src/` (V3) ; relecture par `must_fetch`.
16. S3 confirmée (V18).
17. **Restauration** : étape 5b étendue à `goals` (§4.4, CA-G1-4, GT3, GR1), décision de l'orchestrateur ; lecture tolérante conservée en défense.
18. ROADMAP : lignes G1 à G3 et M-GO appliquées (§13).
19. Avertissement sur la garde `SQL_ON_TABLE` insensible à la casse (§5.1, G2).
20. **Lecture et `parseCount`** (décision de l'orchestrateur après la revue de G2) : `parseCount` retire les zéros de tête avant de compter les chiffres, donc `"000000000000001"` est `ok` ; épinglé par un test.
21. **Lecture UTF-8** (revue de G1) : `goal_list` lit les textes en octets (`CAST(… AS BLOB)`) et écarte, ligne par ligne, celles dont un texte n'est pas de l'UTF-8 valide (comptées avec les lignes hors `CHECK`) ; les autres tables n'ont pas cette tolérance (SECURITY-NOTES, ROADMAP).
22. **Décisions après la revue de G3** (orchestrateur, 2026-12-29) :
    - **Abandon de saisie** (§6.4) : Échap, « Annuler » et « Retour » dans la fiche ferment aussitôt si rien n'a changé ; sinon ils demandent confirmation (`discardQuestion`, « Continuer la modification »), comme la fiche des habitudes.
    - **Section Archivés** (§6.3) : elle suit le filtre d'étiquette du widget (comparaison `sameTag`) ; sans filtre, elle montre tous les objectifs archivés. Un tableau « SkyBlock » ne liste, ne restaure ni ne supprime que des objectifs SkyBlock.
    - **Restauration** : un objectif archivé se restaure seulement depuis la section Archivés ; la fiche n'a pas de bouton « Restaurer » (les objectifs archivés n'ont pas de fiche).
