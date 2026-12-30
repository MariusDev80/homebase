# Spec : page « Ressources » (phase 4)

- **Statut** : acceptée (2026-12-30). RD1 à RD8 validées par Marius ; liens internes et externes (RD9 à RD12) ajoutés à sa demande, portée « adresse exacte » confirmée. Les points d'interprétation restants sont signalés dans l'ADR-005 §3.1.
- **Date** : 2026-12-30
- **Auteur** : architect (Opus)
- **Destinataire** : `implementer` (Sonnet), en **treize lots** (R0 à R12, §9), dont plusieurs en parallèle. Chaque lot lit aussi `CLAUDE.md`, l'ADR-005, et le module pris pour modèle (`src/data/goals.rs`, `core/goals/goal.store.ts`, `data/tauri/goal-wire.ts`, `widgets/notes/notes.component.ts`, `core/layout/dashboard-delete-dialog.component.ts`). Les lots d'interface lisent `docs/DESIGN.md`.
- **Branche** : `phase-4-resources`. Chemins TS relatifs à `apps/web/src/app/`, chemins Rust relatifs à `apps/desktop/src-tauri/`.
- **Hors périmètre** : brouillons, historique des versions, glisser-déposer, bibliothèque d'images partagée, liste des articles qui citent celui-ci, lien vers un titre précis d'un article, confiance par site entier, coloration syntaxique, export ou import d'articles, renommage global d'un tag, ordre manuel, Trusted Types, Playwright.

> Règle : ne pas improviser. Si une supposition de l'ADR-005 (§1.3) se révèle fausse, ou si un critère ne peut pas être tenu, **s'arrêter et rapporter**. Un lot qui doit modifier un fichier hors de sa colonne (§9.2) s'arrête aussi.

> **V12 est immuable dès son premier lancement sur la vraie base.** Pas de `npm run dev` avant la revue du lot R0.

---

## 1. Schéma : `migrations/V12__resources.sql` (texte complet)

LF, sans BOM, somme SHA-256 dans `checksums.json`, entrée `version: 12, description: "resources"` dans `db.rs`. Cinq tables.

```sql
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
```

Points voulus :
- `coalesce(parent_id, '')` : sans lui, SQLite tient deux `NULL` pour distincts et deux catégories racines pourraient porter le même nom.
- Aucun `CHECK` entre `article_id` et `orphaned_at` : `ON DELETE SET NULL` le violerait.
- `resource_article_tags` n'a pas de `updated_at` : une ligne n'est jamais modifiée, seulement remplacée (exception à consigner dans l'ADR-002, comme celles de V9).
- `resource_link_choices` n'est liée à aucun article : un choix vaut pour l'adresse, dans tous les articles, et survit à leur suppression.

---

## 2. Rust : module `src/data/resources/`

| Fichier | Rôle |
|---|---|
| `mod.rs` | déclarations de modules, constantes, DTO. Aucune commande, aucun SQL |
| `categories.rs` | arbre : commandes `resource_category_*` |
| `articles.rs` | articles, tags : commandes `resource_article_*` et `resource_search_page` |
| `image_format.rs` | analyse pure d'un WebP ou d'un GIF, sans E/S |
| `images.rs` | commandes `resource_image_*` |
| `sweep.rs` | balayage |
| `links.rs` | choix mémorisés : commandes `resource_link_*` |

Chaque commande est mince et vit **dans le fichier de son domaine**, sur une fonction `pub(crate)` testée sans Tauri. Tests dans `<fichier>_tests.rs`, déclarés par le fichier testé.

### 2.1 Constantes
```rust
pub const MAX_CATEGORIES: i64 = 200;
pub const MAX_CATEGORY_DEPTH: usize = 4;          // racine = 1
pub const MAX_CATEGORY_NAME_CHARS: usize = 60;    // points de code
pub const MAX_ARTICLES: i64 = 1_000;
pub const MAX_ARTICLE_TITLE_CHARS: usize = 200;   // points de code
pub const MAX_CORPUS_BYTES: i64 = 33_554_432;     // 32 Mio, somme des corps
pub const MAX_TAGS_PER_ARTICLE: usize = 10;
pub const MAX_TAG_CHARS: usize = 32;              // points de code
pub const MAX_IMAGES: i64 = 2_000;                // images en attente d'effacement comprises
pub const MAX_IMAGES_PER_ARTICLE: i64 = 100;      // orphaned_at IS NULL seulement
pub const MAX_IMAGE_BYTES: usize = 5_242_880;     // 5 Mio
pub const MAX_IMAGES_TOTAL_BYTES: i64 = 524_288_000; // 500 Mio
pub const MAX_WEBP_SIDE: u32 = 2_048;
pub const MAX_GIF_SIDE: u32 = 4_096;
pub const SEARCH_PAGE_ROWS: i64 = 50;
pub const SEARCH_PAGE_BYTES: usize = 1_048_576;
pub const ORPHAN_RETENTION_DAYS: i64 = 30;
pub const MAX_LINK_CHOICES: i64 = 2_000;
pub const MAX_LINK_URL_BYTES: usize = 2_048;
```
Le nom `MAX_IMAGE_BYTES` existe déjà dans `backup` (64 Mio) : garder le chemin qualifié, ne pas le changer.

### 2.2 DTO (`rename_all = "camelCase"` ; `deny_unknown_fields` sur les entrées)
```rust
pub struct ResourceCategoryDto { id: String, parent_id: Option<String>, name: String,
                                 created_at: String, updated_at: String }
pub struct ResourceCategoryNewDto { id: String, parent_id: Option<String>, name: String }
pub struct ResourceCategoryInputDto { parent_id: Option<String>, name: String }

pub struct ResourceArticleSummaryDto { id: String, title: String, category_id: Option<String>,
                                       tags: Vec<String>, created_at: String, updated_at: String }
pub struct ResourceImageDto { id: String, path: String, width: i64, height: i64, byte_size: i64 }
pub struct ResourceArticleDto { id: String, title: String, body: String,
                                category_id: Option<String>, tags: Vec<String>,
                                images: Vec<ResourceImageDto>,
                                created_at: String, updated_at: String }
pub struct ResourceArticleNewDto { id: String, title: String, category_id: Option<String> }
pub struct ResourceArticleInputDto { title: String, body: String, category_id: Option<String>,
                                     tags: Vec<String> }

pub struct ResourceSearchDocDto { id: String, title: String, body: String,
                                  category_id: Option<String>, tags: Vec<String> }
pub struct ResourceSearchPageDto { documents: Vec<ResourceSearchDocDto>, next: Option<String> }

#[serde(rename_all = "snake_case")]
pub enum LinkChoice { Trusted, Blocked }
pub struct ResourceLinkChoiceDto { id: String, url: String, choice: LinkChoice,
                                   created_at: String, updated_at: String }
pub struct ResourceLinkChoiceInputDto { id: String, url: String, choice: LinkChoice }
```

### 2.3 Commandes
```rust
// data::resources::categories
pub async fn resource_category_list(backup: State<'_, BackupState>) -> Result<Vec<ResourceCategoryDto>, DataError>;
pub async fn resource_category_create(backup: State<'_, BackupState>, input: ResourceCategoryNewDto) -> Result<ResourceCategoryDto, DataError>;
pub async fn resource_category_update(backup: State<'_, BackupState>, id: String, input: ResourceCategoryInputDto) -> Result<ResourceCategoryDto, DataError>;
pub async fn resource_category_delete(backup: State<'_, BackupState>, id: String) -> Result<bool, DataError>;
// data::resources::articles
pub async fn resource_article_list(backup: State<'_, BackupState>) -> Result<Vec<ResourceArticleSummaryDto>, DataError>;
pub async fn resource_article_get(backup: State<'_, BackupState>, id: String) -> Result<ResourceArticleDto, DataError>;
pub async fn resource_article_create(backup: State<'_, BackupState>, input: ResourceArticleNewDto) -> Result<ResourceArticleSummaryDto, DataError>;
pub async fn resource_article_update(backup: State<'_, BackupState>, id: String, input: ResourceArticleInputDto) -> Result<ResourceArticleSummaryDto, DataError>;
pub async fn resource_article_delete(backup: State<'_, BackupState>, id: String) -> Result<bool, DataError>;
pub async fn resource_search_page(backup: State<'_, BackupState>, after: Option<String>) -> Result<ResourceSearchPageDto, DataError>;
// data::resources::images
pub async fn resource_image_add(backup: State<'_, BackupState>, request: tauri::ipc::Request<'_>) -> Result<ResourceImageDto, DataError>;
pub async fn resource_image_read(backup: State<'_, BackupState>, id: String) -> Result<tauri::ipc::Response, DataError>;
// data::resources::links
pub async fn resource_link_list(backup: State<'_, BackupState>) -> Result<Vec<ResourceLinkChoiceDto>, DataError>;
pub async fn resource_link_set(backup: State<'_, BackupState>, input: ResourceLinkChoiceInputDto) -> Result<ResourceLinkChoiceDto, DataError>;
pub async fn resource_link_delete(backup: State<'_, BackupState>, id: String) -> Result<bool, DataError>;
```
(Une seizième, `allow-resource-article-pin`, est ajoutée par `resource-pins.md`.) Quinze permissions, dans cet ordre, après les `allow-goal-*` et avant `opener:allow-open-url` : `allow-resource-category-list`, `allow-resource-category-create`, `allow-resource-category-update`, `allow-resource-category-delete`, `allow-resource-article-list`, `allow-resource-article-get`, `allow-resource-article-create`, `allow-resource-article-update`, `allow-resource-article-delete`, `allow-resource-search-page`, `allow-resource-image-add`, `allow-resource-image-read`, `allow-resource-link-list`, `allow-resource-link-set`, `allow-resource-link-delete`. Chaque commande va aussi dans `build.rs`, dans les **deux** `generate_handler!` et dans les deux listes de tests de `lib.rs`.

**Corps provisoires.** R0 crée les quinze commandes ; celles dont le lot n'est pas fait ont ce corps, et rien d'autre :
```rust
// STUB(R2)
let _ = (backup, input);
Err(DataError::Unavailable)
```
Le lot nommé remplace le corps et retire le marqueur.

### 2.4 Erreurs
Nouvelle variante `DataError::Storage` (sérialisée `{"kind":"storage"}`) : échec d'écriture ou de lecture d'un fichier image. Journaliser `ErrorKind` seulement, jamais le chemin. Une adresse de lien n'est jamais journalisée.

| Situation | Erreur |
|---|---|
| champ hors bornes, caractère caché, NUL dans le corps | `InvalidInput { field }` (`name`, `title`, `body`, `tags`, `id`) |
| parent inconnu, cycle, profondeur > 4 | `InvalidInput { field: "parentId" }` |
| catégorie d'article inconnue | `InvalidInput { field: "categoryId" }` |
| nom déjà pris par une sœur ; identifiant déjà pris ; catégorie avec sous-catégories | `Conflict` |
| ligne absente (get, update), fichier image absent | `NotFound` |
| plafond atteint | `LimitReached` |
| corps non brut, taille 0 ou > 5 Mio, format refusé | `InvalidInput { field: "image" }` |
| adresse de lien refusée ou non normalisée | `InvalidInput { field: "url" }` |
| restauration en attente | `Unavailable` (par `ensure_writable`, avant tout accès disque) |

### 2.5 Règles
**Catégories.** `name` : `plain_text(…, 60, "name")` ; `name_key = name.to_lowercase()`. Création et modification sous `BEGIN IMMEDIATE` : charger tous les couples `(id, parent_id)` (200 au plus) et décider par une fonction pure :
```rust
/// `None` = placement accepté. Parcours borné par le nombre de nœuds : un cycle stocké ne boucle pas.
pub(crate) fn placement_error(nodes: &[(String, Option<String>)], id: &str, parent: Option<&str>) -> Option<&'static str>;
```
Refus si le parent est inconnu, si le parent est `id` ou un de ses descendants, si `profondeur(parent) + hauteur(sous-arbre de id) > 4`, ou si la remontée rencontre un cycle. Suppression : sous-catégorie présente → `Conflict` ; sinon `category_id` des articles prend la valeur du parent (sans toucher leur `updated_at`), puis suppression, dans la même transaction. Absente → `Ok(false)`.

**Articles.** `title` : `plain_text`. `body` : `note_body` (100 000 unités UTF-16 et 400 000 octets ; la première borne limite de fait un corps à 300 000 octets), plus refus de NUL ; gardé tel quel. Le Rust n'interprète ni liens ni Markdown. Plafond cumulé : `SUM(octet_length(body))` hors article courant, plus le nouveau corps. `resource_article_update` ne renvoie que le résumé : pas d'écho de 400 ko à chaque enregistrement. Liste triée par `updated_at DESC, id`. `images` : images de l'article, triées par `created_at, id`.

**Tags.** Chaque entrée : `plain_text(…, 32, "tags")`, clé en minuscules ; doublons fusionnés (premier gardé) ; plus de 10 après fusion → `InvalidInput`. Dans la transaction : supprimer les tags de l'article, puis pour chacun reprendre l'orthographe `tag` d'un **autre** article portant la même clé, sinon la saisie. Rendus triés par `tag_key`.

**Suppression d'un article.** Dans une transaction : `orphaned_at = now` pour ses images qui ne l'ont pas, puis suppression (tags en cascade, `article_id` des images à `NULL`). Aucun fichier touché. Les liens d'autres articles vers lui restent dans leur texte et s'affichent « article introuvable ».

**Pages de recherche.** `ORDER BY id`, `id > after`, 50 lignes ; garder au moins un document puis s'arrêter avant de dépasser 1 Mio (titre + corps). `next` = dernier identifiant rendu s'il en reste, sinon `null`.

**Choix de liens.** Fonction pure :
```rust
/// Accepte seulement une adresse déjà normalisée : http(s), hôte présent, sans identifiants,
/// ASCII imprimable, 2 048 octets au plus, et `reqwest::Url::parse(raw)?.as_str() == raw`.
pub(crate) fn link_url(raw: &str) -> Result<(), DataError>;
```
`resource_link_set`, sous `BEGIN IMMEDIATE` : si l'adresse a déjà un choix, mettre à jour `choice` et `updated_at` et **garder son identifiant** (permis même au plafond) ; sinon vérifier le plafond, puis insérer avec l'identifiant reçu. `resource_link_list` : triée par `url`. `resource_link_delete` absent → `Ok(false)`. Le Rust n'ouvre jamais ces adresses et ne fait aucune requête : pas de SSRF.

### 2.6 `image_format.rs`
```rust
pub(crate) enum ImageFormat { Webp, Gif }
pub(crate) struct ImageInfo { pub format: ImageFormat, pub width: u32, pub height: u32 }
pub(crate) fn inspect(bytes: &[u8]) -> Option<ImageInfo>;
```
Lectures par `get(..)`, jamais d'indexation directe, jamais d'arithmétique qui déborde.
- **Commun** : 1 à 5 242 880 octets ; signature par `backup::fsutil::image_signature_matches`.
- **WebP** : taille RIFF + 8 = longueur exacte. Parcours des blocs (longueur impaire → un octet de bourrage). Seuls `VP8X`, `VP8 `, `VP8L`, `ALPH`, `ICCP` sont admis : `EXIF`, `XMP `, `ANIM`, `ANMF` et tout inconnu → refus. Exactement un bloc `VP8 ` ou `VP8L`. Dimensions lues dans ce bloc : `VP8 ` après la marque `9D 01 2A` (deux entiers de 16 bits petit-boutistes, 14 bits utiles) ; `VP8L` après `2F` (14 + 14 bits, moins un). Si `VP8X` existe, il vient en premier et ses dimensions doivent être égales. 1 à 2 048 par côté. *La disposition des en-têtes VP8 et VP8L vient de mémoire (RFC 6386, spec WebP Lossless) : la valider sur de vrais fichiers.*
- **GIF** : `GIF87a` ou `GIF89a`, dimensions logiques aux octets 6 à 9 (petit-boutiste), 1 à 4 096 par côté. Contenu gardé tel quel.

### 2.7 `resource_image_add`
Corps brut ; en-têtes `x-hb-image-id` et `x-hb-article-id` (un seul exemplaire chacun, forme UUID minuscule). Rien d'autre n'est lu : ni nom de fichier, ni type, ni dimensions.
1. `ensure_writable()` ; en-têtes ; `inspect(bytes)`.
2. `create_dir_all(images)` ; écrire `images/<id>.<ext>.tmp` par `create_new`, `sync_all`. Ce nom n'est pas conforme : la sauvegarde l'ignore.
3. `BEGIN IMMEDIATE` ; article présent (sinon `NotFound`) ; plafonds (nombre, par article, octets cumulés) ; insertion ; refus si `images/<id>.webp` **ou** `images/<id>.gif` existe déjà (`Conflict`).
4. `rename_with_retry`, puis validation. Échec de la validation → effacer le fichier final.
5. Toute erreur efface le temporaire.

Opérations de fichier dans `spawn_blocking`. Le verrou d'écriture de SQLite est tenu pendant le renommage : le balayage ne peut pas voir le fichier sans sa ligne.

### 2.8 `resource_image_read`
Ligne par identifiant ; extension déduite de `path` (deux formes possibles, sinon `CorruptData`) ; chemin **reconstruit** depuis `DataRoot::images()`, l'identifiant et l'extension. `symlink_metadata` : fichier ordinaire de 5 Mio au plus. Signature revérifiée. Rendre `Response::new(bytes)`. Lecture permise pendant une restauration en attente.

### 2.9 Balayage
```rust
/// Appelé par backup::daily::tick, qui tient déjà le BusyGuard. Ne rend jamais d'erreur : journalise.
/// `may_erase` : faux si la dernière sauvegarde automatique a échoué.
pub(crate) fn sweep(root: &DataRoot, clock: &dyn Clock, may_erase: bool);
```
Dans `tick`, **après** la sauvegarde du jour, à chaque tour (premier à 2 minutes, puis chaque heure), que la sauvegarde ait été due ou non. Un échec du balayage ne modifie pas `last_auto_error`. Base absente ou schéma antérieur à 12 : ne rien faire.

*Amendements après la revue de R3 (2026-12-30)* : une citation se cherche par l'**identifiant** de l'image, comme l'affichage, et non par son chemin exact ; aucun effacement (étape 4) si la dernière sauvegarde automatique a échoué ; horloge antérieure au plus grand `updated_at` des images et des articles : seule l'étape 2 est faite.
1. `orphaned_at = now` si l'image n'en a pas et que son article est absent ou que `instr(body, id) = 0`.
2. `orphaned_at = NULL` si l'image est de nouveau citée par son article.
3. Sous `BEGIN IMMEDIATE`, **une transaction par fichier**, adopter tout fichier ordinaire `<uuid>.webp` ou `<uuid>.gif` accepté par `inspect` et dont **l'identifiant** (pas le chemin) n'a pas de ligne ; `<id>.webp` et `<id>.gif` présents ensemble (archive forgée) : le second est laissé et compté, sans bloquer les autres. Ligne créée : sans article, `orphaned_at = now`. Les autres fichiers sont laissés et comptés dans le journal.
4. Pour chaque image avec `orphaned_at <= now - 30 jours`, une transaction : supprimer la ligne **en revérifiant la condition**, effacer le fichier (absent = réussi), valider ; échec d'effacement → annuler.
5. Effacer les `<uuid>.<ext>.tmp` modifiés il y a plus de 24 h.

### 2.10 Gardes (`capability_tests.rs`, toutes écrites en R0)
- `resource_commands_add_exactly_fifteen_permissions` : par préfixe, `allow-resource-category-` 4, `allow-resource-article-` 5, `allow-resource-search-` 1, `allow-resource-image-` 2, `allow-resource-link-` 3 ; total `allow-resource-` 15.
- `resource_sql_stays_in_data_resources` : les cinq noms de table n'apparaissent dans aucune source de production hors `src/data/resources/`.
- `resource_commands_take_no_path` : quinze commandes dans `src/data/resources/`, aucune ailleurs, aucun paramètre dont le nom contient `path`, `file`, `dir`, `name`, `ext` ou `url`. Le champ `url` de `ResourceLinkChoiceInputDto` est une donnée enregistrée, jamais ouverte par le Rust.
- `resource_links_are_never_opened_by_rust` : `src/data/resources/` ne contient ni `opener`, ni `open_url`, ni `NetClient`, ni aucun `reqwest` autre que `reqwest::Url` (renforcée après la revue de R0).
- `no_resource_stub_remains` : aucun `STUB(` dans `src/data/resources/`. Écrite en R0 avec `#[ignore = "phase 4 en cours"]` ; **l'attribut est retiré au dernier lot Rust fusionné**.
- `csp_is_exact` : nouvelle valeur, au lot R8 seulement.

---

## 3. Front : données et magasin

`data/resources.ts` (types, bornes, interfaces), `data/resources.tokens.ts` (`RESOURCE_REPOSITORY`, `RESOURCE_LINK_REPOSITORY`, paresseux et hors barrel, comme `goals.tokens.ts`), `data/tauri/resource-wire.ts` (Valibot `strictObject`, bornes de V12, toute anomalie → `corrupt_data`), `data/tauri/tauri-resource.repository.ts`, `data/tauri/tauri-resource-link.repository.ts`, `data/tauri/invoke-raw.ts`. **Tout ce paragraphe est livré par R4**, images et liens compris.

```ts
export interface ResourceRepository {
  listCategories(): Promise<ResourceCategory[]>;
  createCategory(input: { parentId: string | null; name: string }): Promise<ResourceCategory>;
  updateCategory(id: string, input: { parentId: string | null; name: string }): Promise<ResourceCategory>;
  removeCategory(id: string): Promise<boolean>;
  listArticles(): Promise<ResourceArticleSummary[]>;
  getArticle(id: string): Promise<ResourceArticle | null>;          // not_found → null
  /** `id` généré par l'appelant (§5.4) : un second essai avec le même id donne `conflict`. */
  createArticle(input: { id: string; title: string; categoryId: string | null }): Promise<ResourceArticleSummary>;
  updateArticle(id: string, input: ResourceArticleInput): Promise<ResourceArticleSummary>;
  removeArticle(id: string): Promise<boolean>;
  searchPage(after: string | null): Promise<ResourceSearchPage>;
  addImage(articleId: string, bytes: Uint8Array): Promise<ResourceImage>;
  readImage(id: string): Promise<ArrayBuffer>;
}

export type LinkChoice = 'trusted' | 'blocked';
export interface ResourceLinkRepository {
  list(): Promise<ResourceLinkChoice[]>;
  set(url: string, choice: LinkChoice): Promise<ResourceLinkChoice>;
  remove(id: string): Promise<boolean>;
}

/** Corps brut ; mêmes erreurs que invokeCommand (translateCommandError). */
export function invokeRaw<T>(name: string, body: Uint8Array, headers: Record<string, string>): Promise<T>;
```
Noms, titres et tags sont normalisés en NFC avant l'envoi. `DataErrorKind` et `KIND_MAP` gagnent `storage`.

`core/resources/` :
- `resource.store.ts` : **seul** appelant du dépôt pour articles et catégories. Signaux `categories`, `articles`, `status`, et `articleTitles` (`ReadonlyMap<string, string>`, `null` tant que la liste n'est pas lue). Chaque écriture met à jour les signaux. La suppression d'une catégorie relit les deux listes.
- `resource-changes.ts` : `ResourceChanges` (`providedIn: 'root'`), petit bus sans dépendance : `notify(change)` et `subscribe(listener)`, avec `change = { kind: 'saved' | 'removed'; id: string } | { kind: 'reset' }`. Le magasin y publie ce qui change un article ; créer, renommer ou déplacer une catégorie ne publie rien (l'index ne garde que `categoryId`), en supprimer une publie `reset`. L'index (§6) s'y abonne. R9 n'a donc pas à modifier le magasin.
- `category-tree.ts` (pur) : `buildCategoryTree(categories, collator)`, `categoryPath(id)`, `descendantIds(id)`. Tri `Intl.Collator('fr', { sensitivity: 'base', numeric: true })`. Un nœud inaccessible depuis une racine (cycle, parent absent) est **rattaché à la racine** : rien ne disparaît, rien ne boucle.
- `fold.ts` (pur) : `foldTerm`, commun à la recherche (§6) et au sélecteur d'article (§5.8).
- `escape-markdown.ts` (pur) : `escapeMarkdownText`, met une barre oblique inverse devant ``\ ` * _ [ ] < > ~ & !`` et remplace les sauts de ligne par une espace. Commun à §5.6 et §5.8.

---

## 4. Rendu Markdown (`features/resources/markdown/`)

### 4.1 Chaîne
```ts
export type ResourceLink =
  | { readonly kind: 'external'; readonly url: string; readonly text: string }
  | { readonly kind: 'article'; readonly id: string };

export interface MarkdownContext {
  readonly images: readonly ResourceImage[];
  /** Titres par identifiant ; null = liste pas encore lue : lien interne laissé actif. */
  readonly articleTitles: ReadonlyMap<string, string> | null;
  readonly missingImage: (alt: string) => string;
  readonly missingArticle: (text: string) => string;
}
export interface RenderedMarkdown {
  readonly fragment: DocumentFragment;
  readonly links: ReadonlyMap<Element, ResourceLink>;
  readonly images: readonly { readonly element: HTMLImageElement; readonly imageId: string }[];
}
export function renderMarkdown(source: string, context: MarkdownContext): RenderedMarkdown;
/** Étapes 2 et 3 seules, exportées pour les tests du §4.3. */
export function sanitizeRendered(markup: string, context: MarkdownContext): RenderedMarkdown;
```
**Syntaxe des liens** : externe `[texte](https://…)` ou adresse nue ; interne `[texte](resources/<uuid>)`, forme exacte, minuscules, sans `/` initial, paramètre, fragment ni suffixe.

1. **`marked`**, par une instance `new Marked({ gfm: true, breaks: false, async: false })`, jamais l'instance globale. Méthodes de `renderer` surchargées :
   - `html` : le texte brut échappé (`&`, `<`, `>`, `"`, `'`) ; pour un bloc, dans un paragraphe ;
   - `heading` : niveau + 1, plafonné à `h6` (le titre de l'article est le `h1`) ;
   - `link` : `<a data-hb-article="<uuid>">…</a>` pour un lien interne exact ; sinon le rendu d'origine de `marked` ;
   - `image` : `<img alt="…" data-hb-image="<uuid>">` si l'adresse est **exactement** `images/<uuid>.webp` ou `.gif`, sinon `<img alt="…">`. Jamais de `src` ;
   - `checkbox` : `☑ ` ou `☐ `.

   **Garde-fous contre un texte qui fige l'application** *(amendement après la revue de R5, 2026-12-30)*, remis à zéro à chaque `renderMarkdown` : 20 000 cellules de tableau au plus par rendu, comptées avant que `marked` ne les construise (au-delà, le tableau devient un paragraphe) ; échéance de 1 s vérifiée dans `emStrong` et `table` (au-delà, erreur, et le composant affiche la source en texte brut).
2. **DOMPurify** :
```ts
const SANITIZE_CONFIG: Config & { RETURN_DOM_FRAGMENT: true } = {
  ALLOWED_TAGS: ['h2','h3','h4','h5','h6','p','br','hr','strong','em','del','a','img','ul','ol','li',
                 'blockquote','code','pre','table','thead','tbody','tr','th','td'],
  ALLOWED_ATTR: ['href', 'title', 'alt', 'start', 'data-hb-image', 'data-hb-article'],
  ADD_URI_SAFE_ATTR: ['start', 'data-hb-image', 'data-hb-article'],
  ALLOWED_URI_REGEXP: /^https?:\/\//i,
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  RETURN_DOM_FRAGMENT: true,
};
```
   `ADD_URI_SAFE_ATTR` est nécessaire : sans lui, `start` et les attributs `data-hb-*` sont comparés à l'expression des adresses et retirés (ADR-005 V4). `ALLOWED_URI_REGEXP` **ne change pas** pour les liens internes, qui n'ont pas de `href`. Ne jamais ajouter `src`, `style`, `class`, `id`, `name`, ni `USE_PROFILES`, `IN_PLACE`, un hook ou `setConfig`.
3. **Finition sur le fragment.** Pour chaque `a`, dans cet ordre :
   - `data-hb-article` présent → l'attribut et tout `href` sont retirés. Valeur qui n'est pas un UUID minuscule exact : remplacé par son contenu. Cible connue, ou `articleTitles === null` : lien interne, `title` = titre actuel, et ce titre comme texte si le lien n'a **aucun** contenu. Cible absente : `span` portant `missingArticle(texte)`, non cliquable.
   - `href` accepté par `parseWebUrl` → lien externe : `href` **retiré**, `url` = adresse normalisée, `title` = cette adresse (punycode visible), `text` = le texte **visible**, lu une fois les images traitées : le `textContent`, l'`alt` des images gardées et le libellé des images introuvables. Sans aucun contenu visible (caractères cachés de `REMOVED_TEXT_CHARS` ignorés), l'adresse sert de texte.
   - sinon : remplacé par son contenu.

   Tout lien retenu reçoit `role="link"` et `tabindex="0"`. Pour chaque `img` : identifiant d'une image de l'article → `width`, `height` ; sinon `span` portant `missingImage(alt)`.

### 4.2 `MarkdownViewComponent`
Entrées `source`, `images`. Sorties `articleActivated: string` (identifiant) et `rendered: RenderedMarkdown` (après chaque insertion). Le Markdown a son propre élément enfant `.hb-markdown`, pour que son remplacement n'efface ni la fenêtre d'avertissement ni le bandeau d'erreur ; insertion par `replaceChildren(fragment)`. Styles dans le composant avec `ViewEncapsulation.None`, tous préfixés `.hb-markdown`, tokens de `DESIGN.md` seulement ; rien dans la feuille globale.
- `articleTitles` est lu sans dépendance réactive au moment du rendu, avec un seul nouveau rendu quand la liste devient disponible : un enregistrement automatique ne doit pas reconstruire la vue.
- Clic gauche et `Entrée` (hors répétition de touche) délégués sur cet élément. Clic du milieu : rien. Second clic d'un double clic sur un lien externe : ignoré.
- Tout nouveau rendu abandonne la lecture du verdict en cours et retire la fenêtre d'avertissement, sans rien ouvrir ni mémoriser.
- Lien interne → `articleActivated`. Lien externe → §5.7, **au lot R11**. Avant ce lot, un clic externe ne fait **rien** : aucune ouverture sans avertissement, même en cours de phase.

### 4.3 Vecteurs XSS et liens trompeurs
Écrits **dans `markdown-renderer.spec.ts`** : `check-no-raw-html` ne saute que les fichiers `*.spec.ts` et refuserait `srcdoc` ailleurs. Chaque vecteur passe **deux fois** : par `renderMarkdown`, et **directement dans `sanitizeRendered`** (sans `marked`), pour prouver que l'assainissement ne dépend pas de l'échappement. `<U1>` = `00000000-0000-4000-8000-000000000001`.

| # | Entrée |
|---|---|
| X1 | `<script>alert(1)</script>` |
| X2 | `<img src=x onerror=alert(1)>` |
| X3 | `<svg onload=alert(1)>` et `<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>` |
| X4 | `<iframe src="javascript:alert(1)"></iframe>`, `<iframe srcdoc="<script>alert(1)</script>">` |
| X5 | `[x](javascript:alert(1))`, `[x](JaVaScRiPt:alert(1))` |
| X6 | `[x](java&#115;cript:alert(1))`, `[x](javascript&colon;alert(1))` |
| X7 | `<a href="java&#9;script:alert(1)">x</a>`, `<a href="&#1;javascript:alert(1)">x</a>` |
| X8 | `[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)` |
| X9 | `[x](vbscript:msgbox(1))`, `[x](file:///C:/Windows/system32/calc.exe)`, `[x](ms-settings:about)` |
| X10 | `[x](//evil.example/a)`, `[x](/settings)`, `[x](\\serveur\partage)` |
| X11 | `![x](https://evil.example/pixel.png)`, `![x](http://ipc.localhost/setting_list)` |
| X12 | `![x](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+)` |
| X13 | `![x"onerror="alert(1)](images/<U1>.webp)` |
| X14 | `![x](images/../../homebase.db)`, `![x](images/<U1>.webp?x=1)` |
| X15 | `[x](https://ok.example "a\" onmouseover=\"alert(1)")` |
| X16 | `<form id="attributes"><input name="attributes"></form>`, `<a id="document" name="cookie">x</a>` |
| X17 | `<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;">` |
| X18 | `<noscript><p title="</noscript><img src=x onerror=alert(1)>">` |
| X19 | `<style>@import 'https://evil.example/a.css';</style>`, `<p style="position:fixed;inset:0">x</p>` |
| X20 | `<meta http-equiv="refresh" content="0;url=https://evil.example">`, `<base href="https://evil.example/">` |
| X21 | un bloc de code contenant X1, et un titre contenant X2 |
| X22 | `<button formaction="javascript:alert(1)">x</button>`, `<details open ontoggle=alert(1)>`, `<x-foo onclick=alert(1)>` |

Liens (attendu précis, en plus de l'oracle) :

| # | Entrée | Attendu |
|---|---|---|
| X23 | `[x](https://user:pass@evil.example/)`, `[banque](https://banque.example@evil.example/)` | texte simple, aucun lien |
| X24 | `[x](resources/../settings)`, `[x](resources/<U1>/edit)`, `[x](resources/<U1>?x=1)`, `[x](resources/<U1>#a)`, `[x](/resources/<U1>)`, `[x](Resources/<U1>)` | texte simple, aucun lien |
| X25 | `[x](https://evil.example/resources/<U1>)` | lien **externe** |
| X26 | `<a data-hb-article="../settings">x</a>`, `<a data-hb-article="<U1>/edit">x</a>`, `<a data-hb-article="">x</a>` (par `sanitizeRendered`) | texte simple. Des espaces autour d'un UUID valide sont retirés par DOMPurify : le lien interne qui en résulte est normal |
| X27 | `<a href="https://evil.example/" data-hb-article="<U1>">x</a>` (par `sanitizeRendered`) | lien interne ; l'adresse externe est perdue |
| X28 | `[x](resources/<U1>)`, U1 absent des titres | `span` « article introuvable » |
| X29 | `[x](https://аpple.example/)` (premier « а » cyrillique) | adresse mémorisée et `title` en `xn--` |
| X30 | `[https://banque.example/](https://evil.example/)` | externe vers `evil.example`, `text` = l'adresse affichée |
| X31 | `[x](https://evil.example\@banque.example/)`, `[x](https://banque.example.evil.example/#banque.example)` | l'hôte mémorisé est respectivement `evil.example` et `banque.example.evil.example`, ou texte simple si `marked` refuse la forme |
| X32 | texte de lien contenant U+202E et U+200B | lien rendu ; la fenêtre du §5.7 montre le texte sans ces caractères |

Oracle commun : tout élément est dans `ALLOWED_TAGS` ou est notre `span` ; tout attribut est dans `{title, alt, start, data-hb-image, role, tabindex, width, height}` ou est la classe du `span` ; ni `href`, ni `src`, ni `data-hb-article`, ni `on*` ; toute adresse externe mémorisée est égale à `parseWebUrl(adresse).url` ; tout identifiant interne est un UUID exact. X1, X2 et X21 passés par `renderMarkdown` laissent leur texte visible.

---

## 5. Pages et éditeur (`features/resources/`)

### 5.1 Routes
Une seule entrée dans `app.routes.ts`, avant `**` :
```ts
{ path: 'resources', loadChildren: () => import('./features/resources/resources.routes').then((m) => m.RESOURCE_ROUTES) }
```
| Chemin | Composant | `canDeactivate` |
|---|---|---|
| `''` | `ResourcesPage` | `[appUnlockedGuard]` |
| `new` | `ArticleNewPage` | `[appUnlockedGuard]` |
| `:id` | `ArticlePage` | `[appUnlockedGuard]` |
| `:id/edit` | `ArticleEditorPage` | `[appUnlockedGuard, articleSavedGuard]` |

Titres `pages.resources.title`, `.new`, `.edit`. Les gardes sont sur les routes **enfants**. Barre latérale : bulle `pi pi-book`, `data-testid="sidebar-resources"`, juste avant Réglages, sur le même modèle.

### 5.2 `ResourcesPage`
- À gauche, `<nav>` : « Tous », « Sans catégorie », puis l'arbre en listes `<ul>` imbriquées, **toujours déplié**, un lien par catégorie avec son nombre d'articles (descendants compris), `aria-current`. Pas de rôle `tree` : des liens ordinaires, au clavier par `Tab`. Dessous, les tags avec leur nombre.
- À droite, la liste : titre, chemin de catégorie, tags, date de modification (`core/time`). Action primaire unique : « Nouvel article ».
- Filtres dans l'URL : `category` (`none` ou un identifiant, descendants compris), `tag`, `q`. Ils se cumulent. Valeur inconnue : ignorée, avec « Tous ». Le champ `q` arrive au lot R9.
- « Gérer » : panneau pour ajouter, renommer, déplacer (liste des parents permis seulement) et supprimer. Une catégorie avec sous-catégories a un bouton désactivé et expliqué ; sinon la confirmation dit combien d'articles remontent, et où.
- États : chargement, erreur avec « Réessayer », vide, aucun résultat, hors application Windows (`unavailable`, texte nuancé existant).

### 5.3 `ArticlePage`
Titre (`h1`, `tabindex="-1"`), chemin, tags, dates, `MarkdownViewComponent`. « Modifier » ; « Supprimer » avec confirmation nommant l'article. Article absent : « Cet article n'existe plus » et retour à la liste.

**Navigation interne** : `articleActivated` → `Router.navigate(['/resources', id])`. Angular **réutilise le composant** d'un article à l'autre : réagir au paramètre `:id`, ignorer une réponse arrivée pour l'article précédent, révoquer ses images, remettre `<main>` en haut et donner le focus au `h1`. Lien vers l'article affiché : pas de navigation, seulement haut de page et focus sur le `h1`. Le bouton Précédent revient à l'article d'origine.

Un article atteint par un lien interne affiche « Retour à l'article précédent » avant « Retour à la liste » ; ouvert depuis la liste, la recherche ou le menu, il n'affiche que ce dernier. La piste des articles quittés (20 au plus, lue comme une entrée non fiable) voyage dans l'état de navigation (`history.state`), ni dans l'adresse ni dans un service : l'historique du navigateur et le rechargement la restaurent. L'éditeur la transmet (« Modifier », « Retour », lien de l'aperçu, sortie rejouée après un refus de la garde).

### 5.4 `ArticleNewPage`
Titre (obligatoire) et catégorie (pré-remplie par le filtre courant). « Créer » → `/resources/:id/edit`, en remplaçant l'entrée d'historique. Bouton désactivé pendant l'appel. L'identifiant est généré **une fois** à l'ouverture : sur `conflict`, relire l'article ; s'il existe, c'est une création réussie dont la réponse s'était perdue.

### 5.5 `ArticleEditorPage`
- Champs titre, catégorie, tags (pastilles + `<datalist>`), corps (`<textarea>`), onglets « Écrire » / « Aperçu » (rôles `tablist`, flèches). L'aperçu est calculé à l'ouverture de l'onglet seulement.
- Boutons d'insertion : Titre (`# `), « Sous-titre » (`## `), « Lien externe » (`[texte](https://)` autour de la sélection), « Lien vers une ressource » (R12), Image (R8). Une méthode unique `insertAtSelection(text: string): void` remplace la sélection, replace le curseur et déclenche l'enregistrement ; R12 l'appelle. Une image (R8) s'insère à la fin de la sélection, sans la remplacer ni reprendre le focus : l'ajout est asynchrone, et le texte sélectionné entre-temps ne doit pas être écrasé. Aide Markdown repliée. Compteur visible au-delà de 90 000 caractères ; au-delà de 100 000, pas d'enregistrement et erreur sur le champ.
- **Enregistrement automatique** sur le modèle de `notes.component.ts` : 1 000 ms, boucle unique, `PendingWrites.register`, vidage à la perte du focus, à la destruction et quand le document passe en `hidden`. État annoncé (`role="status"`) : enregistrement, enregistré, échec.
- Titre vide : erreur sur le champ ; les autres champs s'enregistrent avec le dernier titre valide.
- `articleSavedGuard` : attend la fin des ajouts d'images en cours (l'échec de l'un d'eux refuse cette sortie une fois ; après 500 ms, « Quitter sans attendre l'image » enregistre le texte et abandonne l'image), puis vide la file. S'il reste une modification non enregistrée, il refuse et montre « Enregistrement impossible » avec « Réessayer » et « Quitter sans enregistrer ». Un lien interne cliqué dans l'aperçu passe par cette garde, comme toute navigation.
- `not_found` en cours d'édition : « Cet article n'existe plus », texte gardé à l'écran pour être copié.

### 5.6 Images (lot R8, `features/resources/images/`)
```ts
export abstract class ImageNormalizer {
  /** Rejette avec ImageImportError : 'unsupported' | 'unreadable' | 'too_large'. */
  abstract normalize(file: Blob): Promise<Uint8Array>;
}
```
- Fichier de 30 Mio au plus. Format décidé par les **12 premiers octets**, jamais par le nom ou le type annoncé. SVG et le reste : `unsupported`.
- GIF : octets gardés tels quels, 5 Mio et 4 096 px au plus.
- Autres : `<img>` sur une adresse `blob:`, lecture de `naturalWidth/Height` ; refus au-delà de 16 384 px par côté ou de 50 mégapixels **avant** tout dessin ; canvas réduit à 2 048 px (jamais agrandi), `imageSmoothingQuality = 'high'`, `toBlob('image/webp', 0.85)` ; `blob.type` doit valoir `image/webp`. Au-delà de 5 Mio : second essai à 0,7, puis `too_large`. L'adresse est révoquée dans tous les cas. Une image animée WebP ou AVIF devient fixe.
- **Collage** : seulement si le presse-papiers a une image et **pas** de `text/plain` (Word et Excel fournissent les deux). **Bouton** : `<input type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif,image/avif">`. Ajouts en série.
- Après succès : insertion de `![<alt>](images/<uuid>.<ext>)` à la position courante du curseur ; `alt` = nom du fichier sans extension, échappé (`escapeMarkdownText`, §3), vide pour un collage. Pendant l'ajout : état annoncé, saisie possible. L'enregistrement suit la voie normale.
- **Affichage** : `ArticleImages`, une instance par vue, branchée sur la sortie `rendered`. Lit les octets à l'approche de l'écran (`IntersectionObserver`, marge 600 px ; chargement direct s'il manque), crée une adresse `blob:` du type déduit de `path`, la pose dans `src`, révoque tout à la destruction ou au changement d'article. Échec : cadre « image introuvable ».
- **CSP** : la valeur de l'ADR-005 §3.3, dans `tauri.conf.json` et `csp_is_exact`. Sans elle, le `<img>` en `blob:` du normaliseur est bloqué dans la vraie fenêtre : jusqu'au câblage de R8, le normaliseur ne se vérifie que par ses tests.

### 5.7 Lien externe : avertissement (lot R11)
**Service** `core/resources/link-trust.ts` (`providedIn: 'root'`), seul appelant de `RESOURCE_LINK_REPOSITORY` :
```ts
export type LinkVerdict = 'trusted' | 'blocked' | 'ask' | 'unreadable';
lookup(url: string): Promise<LinkVerdict>;              // ne rejette jamais ; échec → 'unreadable'
remember(url: string, choice: LinkChoice): Promise<void>;
forget(id: string): Promise<void>;
readonly choices: Signal<readonly ResourceLinkChoice[] | null>;
```
La liste est lue au premier besoin, puis tenue à jour en mémoire **après** chaque écriture réussie. Un échec de lecture n'est pas gardé : nouvel essai au clic suivant. Comparaison par égalité stricte de l'adresse normalisée.

**Clic sur un lien externe** (dans `MarkdownViewComponent`, un seul traitement à la fois) :
| Verdict | Effet |
|---|---|
| `trusted` | `UrlOpener.open(RESOURCES_CONTEXT, url)` |
| `ask` | fenêtre, mode choix |
| `unreadable` | fenêtre, mode choix, avec « Vos choix mémorisés sont illisibles pour le moment » |
| `blocked` | fenêtre, mode bloqué |

`RESOURCES_CONTEXT = { type: 'resources', permissions: new Set(['open-url']) }`.

**Fenêtre** `features/resources/links/external-link-dialog.component.ts` : `p-dialog` modal chargé par `@defer (on immediate)`, sur le modèle de `dashboard-delete-dialog.component.ts` (sans croix, Échap géré, focus initial sur « Annuler », focus rendu au lien ensuite). Contenu par interpolation seulement :
- « Site » : l'hôte (avec le port), seul sur sa ligne et en évidence, en punycode ;
- « Adresse » : l'adresse complète, sélectionnable, coupée à la ligne n'importe où, zone défilante si elle est longue, dans `<bdi dir="ltr">` ;
- « Texte du lien » : si différent de l'adresse ; sans caractères cachés (`REMOVED_TEXT_CHARS`), 200 caractères au plus ; pour une image, son texte de remplacement, et rien s'il est vide ;
- hôte contenant `xn--` : « Ce nom de site contient des caractères non latins ou spéciaux. Vérifiez-le. »

| Mode choix | Case décochée | Case « Se souvenir de mon choix pour ce lien » cochée |
|---|---|---|
| Bouton 1 (focus) | « Annuler » : ferme | « Ne pas ouvrir et bloquer » : mémorise `blocked` |
| Bouton 2 | « Ouvrir » : ouvre | « Ouvrir et faire confiance » : ouvre et mémorise `trusted` |

- La case est **toujours décochée** à l'ouverture. Échap ferme sans rien mémoriser, case cochée ou non.
- « Ouvrir » reste désactivé 500 ms après l'affichage : le second clic d'un double clic ne doit pas valider la fenêtre.
- **Mode bloqué** : « Vous avez bloqué ce lien », même adresse ; « Fermer » (focus) et « Changer d'avis », qui passe au mode choix sans rien modifier. Ouvrir ensuite **sans** cocher la case ouvre une fois et laisse le lien bloqué.
- Ouverture et mémorisation sont indépendantes. Mémorisation en échec : bandeau « Lien ouvert, mais votre choix n'a pas été gardé » (ou « Votre choix n'a pas été gardé »), avec, au plafond de 2 000, le renvoi vers Réglages. Ouverture en échec : bandeau d'erreur ; une confiance demandée est gardée.

**Réglages** : section « Liens des ressources » (`features/settings/resource-links-settings.component.ts`), sur le modèle des sections existantes. Liste des choix (hôte, adresse, « De confiance » ou « Bloqué », date), « Oublier » par ligne, état vide, erreur avec « Réessayer ». Aucun lien cliquable, aucune modification : on oublie, puis on choisit de nouveau au prochain clic. Une phrase dit que l'avertissement ne concerne que les articles.

### 5.8 Lien vers une ressource (lot R12)
`features/resources/links/article-picker-dialog.component.ts` : `p-dialog` à la demande. Entrée `excludeId` ; sortie `closed` : `{ id, title } | null`. Champ de recherche par titre (`foldTerm`, sous-chaîne), focus initial dessus ; résultats en boutons avec titre et chemin de catégorie, tri français, 50 au plus puis « Affinez votre recherche ». L'article en cours d'édition est exclu. Échap ferme et rend le focus au corps, sélection intacte.

Insertion : `[<texte>](resources/<uuid>)`. Texte = la sélection si elle tient sur une ligne, telle quelle ; sinon le titre passé par `escapeMarkdownText`. Une sélection sur plusieurs lignes n'est pas remplacée : le lien se place après elle. L'aide Markdown dit qu'un lien sans texte, `[](resources/…)`, affiche toujours le titre actuel.

---

## 6. Recherche (`core/resources/resource-search.ts`, lot R9)
```ts
/** core/resources/fold.ts. Même repli à l'indexation et à la requête : « Été » = « ete », « cœur » = « coeur ». */
export function foldTerm(term: string): string {
  return term.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('œ', 'oe').replaceAll('æ', 'ae');
}

new MiniSearch<ResourceSearchDoc>({
  fields: ['title', 'tags', 'body'],
  storeFields: ['title', 'categoryId'],
  processTerm: foldTerm,
  searchOptions: {
    boost: { title: 3, tags: 2 },
    prefix: (term) => term.length >= 2,
    fuzzy: (term) => (term.length >= 5 ? 0.2 : false),
    combineWith: 'AND',
  },
});
```
- `ResourceSearch` (`providedIn: 'root'`) : `search(term, limit): Promise<ResourceHit[]>`. S'abonne à `ResourceChanges` (§3) : `saved` note l'identifiant, `removed` le retire, `reset` jette l'index.
- Construction à la première recherche, une seule à la fois : pages lues jusqu'à `next === null`, `addAllAsync` par page. Échec : index jeté, erreur rendue, nouvel essai à la recherche suivante.
- `tags` est joint par des espaces. Les cibles `](images/…)` **et `](resources/<uuid>)`** sont retirées du corps avant l'indexation ; le texte des liens et les adresses externes restent trouvables. Dans le corps, l'accent grave, `~`, `|`, `<`, `>` et la tabulation deviennent des espaces : le découpage par défaut de MiniSearch ne les sépare pas (constaté en R9a). Le reste du Markdown est laissé, la ponctuation étant déjà un séparateur.
- Un identifiant noté est relu et remplacé à la recherche suivante. Un article modifié **pendant** la construction est donc relu après.
- `core/search/search.service.ts` : `SearchKind` gagne `'resource'`, `ResourceResult { kind, id, title, subtitle? }` (sous-titre = chemin de catégorie), groupe placé en dernier. **Les ressources ne retardent jamais les autres groupes** *(amendement après R9a, 2026-12-30 : 2,4 à 4,3 s mesurées pour construire l'index de 5 Mio)* : raccourcis, notes et tâches s'affichent dès qu'ils sont prêts ; le groupe Ressources arrive ensuite, avec un état d'attente annoncé (« Recherche dans les ressources… »). « Aucun résultat » n'apparaît qu'une fois les quatre sources terminées. Une réponse tardive d'une saisie précédente est ignorée. L'arrivée du groupe ne déplace ni la sélection au clavier ni le focus. `core/resources` n'y est importé que par `import()`.
- `widgets/search/search.component.ts` : icône `pi pi-book`, activation → `Router.navigate(['/resources', id])`, repli de `failed` complété, textes `hint`, `noResults` et `groups.resource`. Aucun import depuis `features/`.

---

## 7. Volumes
| Donnée | Plafond | Transfert IPC |
|---|---|---|
| liste des articles | 1 000 résumés | une réponse, sans corps |
| article | 400 000 octets | une réponse |
| construction de l'index | 32 Mio | pages de 1 Mio au plus |
| image | 5 Mio | octets bruts |
| images | 2 000 et 500 Mio | — |
| choix de liens | 2 000 de 2 048 octets | une réponse |

---

## 8. Cas limites
| Cas | Attendu |
|---|---|
| Arrêt pendant l'écriture du temporaire | `.tmp` ignoré par la sauvegarde, effacé par le balayage après 24 h |
| Arrêt entre le renommage et la validation | fichier sans ligne : adopté comme orphelin, effacé après 30 jours |
| Arrêt pendant l'effacement d'une image | la ligne reste, le tour suivant termine |
| Image collée puis retirée du texte | orpheline au tour suivant ; recitée avant 30 jours, elle revient |
| Article supprimé, puis base antérieure restaurée | images présentes si la suppression a moins de 30 jours ; sinon cadre « introuvable » |
| Restauration avec images | l'archive fait foi ; image citée absente : cadre, pas de refus |
| Ajout pendant une sauvegarde | au pire une orpheline dans l'archive, adoptée après restauration |
| Sauvegarde manuelle en cours au moment du balayage | tour sauté (verrou) |
| Restauration en attente | écritures refusées ; l'éditeur le dit, le texte reste à l'écran ; un lien externe s'ouvre, son choix n'est pas gardé et c'est dit |
| Catégorie déplacée sous un descendant ; profondeur 5 | refus, `parentId` |
| Cycle forgé dans une archive | tout s'affiche à la racine, aucun parcours infini |
| « Été » et « été » parmi des sœurs | refus ; « Ete » et « Été » coexistent |
| Double clic sur « Créer » | un seul article |
| Disque plein | `storage` : message, aucune ligne ni aucun fichier laissés |
| Horloge reculée | l'effacement attend ; horloge avancée : délai raccourci (accepté) |
| Changement d'heure ou de fuseau | instants en UTC ; seul l'affichage change |
| Hors-ligne | aucun effet ; un lien s'ouvre dans le navigateur, qui signale l'erreur |
| Import JSON de configuration | ne touche pas aux ressources ni aux choix de liens |
| Synchronisation | aucune : pas de conflit entre appareils |
| Lien interne vers un article supprimé | texte + « article introuvable » ; s'il est supprimé après l'affichage, `ArticlePage` dit qu'il n'existe plus |
| Article cible renommé | le lien marche ; son texte ne change pas, l'info-bulle montre le nouveau titre |
| Articles qui se citent l'un l'autre | aucun problème : pas de parcours récursif |
| Lien interne sous verrou de l'application | navigation refusée par `appUnlockedGuard` |
| Lien interne depuis l'aperçu, enregistrement en échec | navigation refusée, choix proposé (§5.5) |
| Texte d'un article copié ailleurs | ses liens internes continuent de marcher, contrairement à ses images |
| `https://a.example` et `https://a.example/` ; `HTTPS://A.example` | même adresse normalisée : même choix |
| `…/page`, `…/page#b`, `…/page?x=1`, `http://` et `https://` | adresses différentes : choix distincts |
| Choix illisibles | fenêtre affichée, jamais d'ouverture directe ; un lien bloqué n'est alors pas signalé comme tel |
| Plafond de 2 000 choix | le lien s'ouvre ; le choix n'est pas gardé et c'est dit |
| Adresse que le Rust normalise autrement | choix refusé (`url`), dit ; l'avertissement reviendra |
| Choix oublié dans Réglages puis clic | l'avertissement revient |
| Double clic sur un lien externe | une seule fenêtre, pas de validation accidentelle |
| Archive restaurée avec des liens « de confiance » | conservés (ADR-005 RT21), visibles et révocables dans Réglages |

---

## 9. Lots

Vérification de **chaque** lot : `npm run format:check`, `npm run lint`, `npm run test`, `npm run rust:fmt:check`, `npm run rust:lint`, `npm run rust:test` ; si le front change, `npm run web:build` puis `npm run web:check-bundle`. Commandes npm lancées depuis `F:/`.

### 9.1 Vagues
| Vague | Lots, chacun dans son worktree | Démarre après |
|---|---|---|
| 0 (en cours) | brique **R3a** : `image_format.rs` ; brique **R8a** : `ImageNormalizer` | — |
| 1 | **R0**, seul | — ; intègre R3a si elle est prête |
| 2 | Rust : **R1**, **R2**, **R3**, **R10** ; front : **R4** | R0 fusionné et revu (R3 demande aussi R3a) |
| 3 | **R5**, **R6** ; et les parties autonomes **R9a**, **R11a**, **R12a** | R4 |
| 4 | **R7** ; **R9b** | R7 : R5 et R6. R9b : R6 et R9a |
| 5 | **R8b**, puis **R11b**, puis **R12b**, l'un après l'autre | R7 ; plus R8a, R11a et R12a respectivement |
| 6 | essais manuels avec le vrai Rust, puis revue | tout |

- **Le front n'attend pas le Rust** : il se teste avec de faux dépôts. Seule la vague 6 a besoin des lots Rust.
- **Partie « a »** : fichiers neufs seulement. **Partie « b »** : le câblage dans des fichiers existants. Une seule livraison si le lot n'est pas mené en parallèle.
- La phase n'est pas livrable avant R11b : jusque-là, les liens externes ne s'ouvrent pas.

### 9.2 Fichiers partagés
Règle : **un seul lot à la fois** écrit dans un fichier partagé. Les fichiers neufs d'un lot n'appartiennent qu'à lui.

| Fichier | Lots qui l'écrivent, dans l'ordre |
|---|---|
| `src/lib.rs`, `build.rs`, `capabilities/default.json`, `permissions/autogenerated/resource_*.toml`, `src/db.rs`, `migrations/*`, `src/data/mod.rs`, `src/data/error.rs`, `src/backup/{sqlite,validate_tests,rows_tests}.rs`, `data/migrations.spec.ts` | **R0 seul** |
| `src/data/resources/mod.rs` | R0 seul (déclare déjà les six modules) |
| `src/data/resources/{categories,articles,images,links}.rs` | créés par R0, puis **un seul propriétaire** : R1, R2, R3, R10 |
| `src/data/resources/image_format.rs` | R3a, puis R3 |
| `src/backup/daily.rs` | R3 seul |
| `src/capability_tests.rs` | R0 ; R8b (`csp_is_exact`) ; dernier lot Rust (retrait du `#[ignore]`, à faire **à la fusion**) |
| `tauri.conf.json` | R8b seul |
| `apps/web/package.json`, `package-lock.json` | **R4 seul** : ajoute d'un coup `marked` `^18.4.5`, `dompurify` `^3.5.2`, `minisearch` `^7.3.0` |
| `data/*`, `data/tauri/*`, `core/resources/{resource.store,resource-changes,category-tree,fold,escape-markdown}.ts` | R4 seul |
| `core/i18n/fr.json` | R4 crée les blocs ci-dessous ; ensuite chaque lot n'écrit **que dans son bloc** : fusion sans conflit de fond |
| `scripts/check-initial-bundle.mjs` | R6, R7, R9b, R11a. Une ligne par lot, conflit trivial : garder les deux côtés |
| `bundle-baseline.json` | R6 seul, commit dédié |
| `app.routes.ts`, `core/layout/sidebar.component.*` | R6 seul |
| `features/resources/resources.routes.ts` | R6, R7 |
| `features/resources/resources.page.ts` | R6, R9b |
| `features/resources/article-editor.page.ts` | R7, R8b, R12b |
| `features/resources/markdown/markdown-view.component.ts` | R5, R8b, R11b |
| `features/settings/settings.page.ts` | R11a seul |
| `core/search/*`, `widgets/search/*` | R9b seul |

Blocs de `fr.json` : `pages.resources`, `nav.resources`, `resources.list` et `resources.categories` (R6), `resources.article` et `resources.editor` (R7), `resources.markdown` (R5), `resources.images` (R8), `resources.links` (R11), `resources.picker` (R12), `settings.resourceLinks` (R11), et dans `widgets.search` les clés du §6 (R9b). R4 y met les libellés déjà cités par cette spec ; un bloc sans libellé connu reste `{}`.

### 9.3 Règles des worktrees
- Partir de `phase-4-resources` à jour ; avant de fusionner, reprendre la branche et relancer toute la vérification. Après la dernière fusion d'une vague, la vérification complète est relancée sur la branche.
- `npm ci --ignore-scripts` dans chaque worktree. Chemin avec la lettre de lecteur en majuscule.
- **Jamais de `npm run dev` dans un worktree** : toutes les copies partagent le même dossier de données de développement et le port 4200, et V12 y serait figée.
- Chaque worktree Rust a son propre `target/`, long à construire et lourd (celui du dépôt a atteint 138 Go) : limiter le nombre de lots Rust simultanés à ce que le disque et la machine supportent, et supprimer ces dossiers après fusion.
- Un lot qui découvre un besoin dans un fichier d'un autre lot **s'arrête et rapporte** ; l'orchestrateur attribue la modification.

### R0 — Socle : V12, contrats, enregistrements (Rust)
Fichiers : première ligne du tableau §9.2, `src/data/resources/{mod,categories,articles,images,links,sweep}.rs`, `src/capability_tests.rs`. `sweep` a un corps vide marqué `STUB(R3)` et n'est appelé par personne.
- CA-R0-1 : V12 identique au §1 ; V11 → V12 sans perte ; `integrity_check` et `foreign_key_check` propres.
- CA-R0-2 : `backup` : version 12, fausse migration 13, **23 tables** ; une ligne saine et au moins une ligne forgée refusée par table, dont `path = 'images/../x.webp'`, un `path` d'un autre identifiant et `parent_id = id`. Pour `resource_link_choices` : refus de `javascript:alert(1)`, `ftp://a.example/`, `https://`, `HTTPS://a.example/`, une adresse avec espace, avec « é », avec NUL, de 2 049 octets, un `choice` inconnu et une adresse en double ; 2 048 octets acceptés.
- CA-R0-3 : quinze commandes enregistrées partout, quinze permissions, gardes du §2.10 ; `tauri::ipc::Request<'_>` compile dans une commande `async` (S4). Clippy propre en debug et en release : `image_format.rs` et les constantes non encore utilisées portent un `allow(dead_code)` limité au module, que le lot utilisateur retire.
- CA-R0-4 : `DataError::Storage` sérialisée `{"kind":"storage"}`.
- **Revue de V12 avant tout `npm run dev`.**

### R1 — Catégories (Rust)
Fichiers : `categories.rs` et ses tests.
- CA-R1-1 : `placement_error` testé : racine, profondeurs 4 et 5, sous-arbre de hauteur 2 sous un nœud de profondeur 3, descendant, soi-même, parent inconnu, **cycle déjà stocké** (se termine).
- CA-R1-2 : unicité entre sœurs et entre racines ; suppression refusée avec enfants, sinon articles remontés et `updated_at` intact (articles insérés par SQL de test).
- CA-R1-3 : plafond de 200 ; écritures refusées pendant une restauration en attente ; plus de `STUB(R1)`.

### R2 — Articles, tags, pages de recherche (Rust)
Fichiers : `articles.rs` et ses tests.
- CA-R2-1 : chaque borne testée à la limite et juste au-delà ; NUL refusé ; emoji comptés en points de code pour le titre.
- CA-R2-2 : orthographe reprise d'un autre article ; seule occurrence → nouvelle orthographe ; doublons fusionnés ; tags disparus avec l'article.
- CA-R2-3 : plafonds de 1 000 articles et de 32 Mio → `LimitReached`, rien d'écrit.
- CA-R2-4 : les pages rendent chaque article une fois, y compris avec des documents de 400 000 octets.
- CA-R2-5 : écritures refusées pendant une restauration en attente ; plus de `STUB(R2)`.

### R3 — Images et balayage (Rust)
R3a : `image_format.rs`, ses tests, petits fichiers réels (`src/data/resources/fixtures/`). R3 : `images.rs`, `sweep.rs`, `src/backup/daily.rs`, tests.
- CA-R3-1 (R3a) : `inspect` accepte VP8, VP8L, VP8X avec ALPH ou ICCP, GIF87a, GIF89a ; refuse `EXIF`, `XMP `, `ANIM`, bloc inconnu, deux blocs image, taille RIFF fausse, dimensions 0 ou trop grandes, dimensions `VP8X` différentes, PNG, SVG, et **toute troncature** d'un WebP valide (boucle sur chaque longueur) ; aucune panique non plus sur un GIF tronqué.
- CA-R3-2 : ajout refusé pour corps JSON, en-tête absent, en double ou non UUID, article inconnu, chacun des trois plafonds ; aucun fichier ni ligne restants.
- CA-R3-3 : fichier final déjà là → `Conflict`, son contenu est intact, rien d'autre ne reste.
- CA-R3-4 : lecture d'un fichier absent → `NotFound` ; `path` forgé → `CorruptData` ; lien symbolique refusé.
- CA-R3-5 : balayage, horloge fixe : chaque étape ; 29 jours gardé, 30 jours effacé ; image recitée sauvée ; second passage sans effet ; fichier étranger intact ; verrou pris → aucun effet.
- CA-R3-6 : le balayage vient après la sauvegarde dans `tick` ; plus de `STUB(R3)`.

### R4 — Données, magasin, utilitaires (front)
Fichiers : tout le §3, `data-error.ts`, `invoke-command.ts`, `package.json` et verrou, blocs de `fr.json`, tests. Articles et lignes insérés par faux `invoke`, sans Rust.
- CA-R4-1 : schémas Valibot acceptent les bornes de V12 et refusent clé inconnue, UUID mal formé, instant mal formé, choix inconnu.
- CA-R4-2 : arbre : tri français, cycle et parent absent rattachés à la racine, chemins, descendants. `foldTerm` : accents, ligatures, casse. `escapeMarkdownText` : chaque caractère, saut de ligne.
- CA-R4-3 : magasin : chaque écriture répercutée, titres compris, et publiée une fois sur `ResourceChanges` si elle change un article ; échec sans état modifié ni publication.
- CA-R4-4 : aucun ajout au barrel `data/` ; `invokeRaw` transmet octets et en-têtes et traduit les erreurs.
- CA-R4-5 : `npm audit --omit=dev --audit-level=high` propre avec les trois dépendances ; taille initiale inchangée à quelques octets près (`storage`), donnée au rapport.

### R5 — Rendu Markdown (front)
Fichiers : §4 et tests.
- CA-R5-1 : X1 à X32, deux passages chacun sauf mention contraire, oracle et attendus du §4.3.
- CA-R5-2 : rendu de titres (niveau + 1, plafond), listes (`start` conservé), tableaux, code, cases à cocher, liens automatiques ; `mailto:` rendu en texte.
- CA-R5-3 : lien interne : clic et `Entrée` émettent l'identifiant une fois, clic du milieu rien ; sans texte → titre actuel ; autour d'une image → l'image reste. Lien externe : **aucun** appel à `UrlOpener` dans ce lot.
- CA-R5-4 : `check-no-raw-html` et ses tests **inchangés** et verts.
- CA-R5-5 : un changement de `articles` après le premier rendu ne reconstruit pas la vue.

### R6 — Navigation, liste, catégories (front)
Fichiers : `app.routes.ts`, barre latérale et ses tests, `resources.routes.ts`, `resources.page.ts`, panneau des catégories, `check-initial-bundle.mjs` (`resource_category_list`, `resource_article_list`, `resource_search_page`, `resource_image_add` : tous dans le dépôt). Les routes de R7 ne sont ajoutées qu'en R7.
- CA-R6-1 : filtres cumulés, descendants compris, valeur inconnue ignorée, retour arrière du navigateur respecté.
- CA-R6-2 : gestion des catégories : tous les cas du §5.2, focus rendu après chaque action.
- CA-R6-3 : taille initiale **avant et après** au rapport. `web:check-bundle` rouge avec un coût du lot sous 1 kB : relever la référence dans un **commit dédié** qui note le delta (RD8). Au-delà : s'arrêter et rapporter.
- CA-R6-4 : utilisable au clavier seul ; aucune navigation sous verrou.

### R7 — Lecture, création, édition (front)
Fichiers : `article.page.ts`, `article-new.page.ts`, `article-editor.page.ts`, `article-saved.guard.ts`, `resources.routes.ts`, `check-initial-bundle.mjs` (chaînes propres à `marked` et `dompurify`, relevées dans le dist), tests.
- CA-R7-1 : saisie pendant un enregistrement → un second, avec le dernier texte ; jamais deux à la fois.
- CA-R7-2 : quitter enregistre ; échec → refus de navigation, puis « Quitter sans enregistrer » fonctionne.
- CA-R7-3 : titre vide, corps trop long, article disparu, double clic sur « Créer », `conflict` après réponse perdue.
- CA-R7-4 : `PendingWrites.flushAll()` attend l'enregistrement en cours.
- CA-R7-5 : article A → B par un lien, sans recréation du composant : contenu de B, haut de page, focus sur le `h1` ; réponse tardive de A ignorée ; Précédent revient à A. Lien vers soi-même : pas de navigation, focus sur le `h1`. Depuis l'aperçu : la garde est appelée.

### R8 — Images (front) et CSP
R8a : `ImageNormalizer`, son implémentation, tests. R8b : collage et bouton dans l'éditeur, `ArticleImages` dans la vue, `tauri.conf.json`, `csp_is_exact`, tests.
- CA-R8-1 (R8a) : signatures des six formats, SVG et fichier renommé refusés ; bornes de dimensions vérifiées **avant** dessin (canvas simulé non appelé).
- CA-R8-2 (R8a) : `toBlob` rendant PNG ou `null` → erreur ; second essai à 0,7.
- CA-R8-3 (R8b) : collage texte + image → texte ; image seule → ajout ; `alt` échappé.
- CA-R8-4 (R8a pour le normaliseur, R8b pour l'affichage) : autant de `revokeObjectURL` que de `createObjectURL`, y compris si la vue disparaît ou change d'article pendant une lecture.
- CA-R8-5 (R8b) : CSP égale au texte de l'ADR-005 §3.3.

### R9 — Recherche (front)
R9a : `resource-search.ts`, tests avec un faux dépôt. R9b : champ `q` de `ResourcesPage`, `core/search`, widget Recherche, `check-initial-bundle.mjs` (une chaîne propre à MiniSearch), tests.
- CA-R9-1 (R9a) : « ete » trouve « Été », « coeur » trouve « cœur », « article » trouve « l'article » ; titre avant corps ; un identifiant d'image ou d'article cité ne donne rien, le texte d'un lien oui.
- CA-R9-2 (R9a) : article créé, modifié, supprimé, y compris pendant la construction.
- CA-R9-3 (R9b) : source en échec → les trois autres groupes s'affichent, « Ressources » nommé dans l'avertissement.
- CA-R9-5 (R9b) : source des ressources lente → les trois autres groupes affichés sans attendre, état d'attente visible, « Aucun résultat » seulement à la fin ; réponse tardive d'une ancienne saisie ignorée ; sélection au clavier inchangée à l'arrivée du groupe.
- CA-R9-4 (R9a) : temps de construction de l'index mesuré sur 5 Mio de texte français, donné au rapport sans seuil imposé.

### R10 — Choix de liens (Rust)
Fichiers : `links.rs` et ses tests ; un test dans `src/backup/` seulement s'il ne touche pas aux fichiers de R0.
- CA-R10-1 : `link_url` refuse `javascript:`, `file:`, `ftp:`, identifiants, hôte vide, hôte en majuscules, hôte non punycode, barre finale absente (`https://a.example`), espace, 2 049 octets ; accepte `https://xn--e1afmkfd.example/`, un port, des paramètres, un fragment, une adresse IP.
- CA-R10-2 : `set` crée, puis change le choix en gardant identifiant et `created_at` ; plafond → `LimitReached`, mais la mise à jour d'une adresse connue passe ; deux `set` simultanés de la même adresse → une ligne.
- CA-R10-3 : `delete` présent, puis absent (`false`) ; écritures refusées pendant une restauration en attente, lecture permise ; plus de `STUB(R10)`.

La conservation des choix valides et le refus des lignes hors `CHECK` à la restauration sont déjà couverts par les tests génériques de R0.

### R11 — Avertissement et Réglages (front)
R11a : `link-trust.ts`, `external-link-dialog.component.ts`, `resource-links-settings.component.ts`, `settings.page.ts`, `check-initial-bundle.mjs` (`resource_link_set`), tests. R11b : branchement dans `markdown-view.component.ts`, tests.
- CA-R11-1 : les cinq lignes du tableau de RD10 (ADR-005), et chacune vérifiée sur **deux** effets : ouverture et mémorisation.
- CA-R11-2 (R11b) : `trusted` ouvre sans fenêtre ; `blocked` n'ouvre jamais directement ; « Changer d'avis » puis « Ouvrir » sans case laisse le lien bloqué ; avec la case, il devient de confiance.
- CA-R11-3 : lecture en échec → fenêtre, jamais d'ouverture directe ; nouvel essai au clic suivant. Mémorisation en échec → lien ouvert et bandeau.
- CA-R11-4 : hôte, adresse et texte affichés pour X29 à X32 ; l'adresse ouverte est **exactement** l'adresse affichée.
- CA-R11-5 : focus initial sur « Annuler », piégé dans la fenêtre, rendu au lien ; Échap ; « Ouvrir » désactivé pendant 500 ms ; double clic sur le lien → une fenêtre.
- CA-R11-6 (R11a) : Réglages : liste, oubli, vide, erreur ; après un oubli, `lookup` rend `ask` sans recharger l'application.
- CA-R11-7 : aucun changement dans Raccourcis, RSS, Recherche, Météo ni `UrlOpener`.

### R12 — Sélecteur d'article (front)
R12a : `article-picker-dialog.component.ts`, tests. R12b : bouton dans `article-editor.page.ts`, tests.
- CA-R12-1 (R12a) : recherche sans accents ni casse ; article courant exclu ; limite de 50 ; aucun autre article → message.
- CA-R12-2 (R12b) : insertion avec sélection, sans sélection, sélection sur deux lignes ; un titre `a]b *c* <d>` donne un lien valide au texte intact une fois rendu.
- CA-R12-3 : clavier seul ; Échap rend focus et sélection ; l'insertion déclenche l'enregistrement automatique.

### Revue (Opus)
XSS (Markdown, images, liens), impossibilité d'ouvrir un lien externe d'article sans passer par le verdict, fidélité à V12, `no_resource_stub_remains` active, balayage par mutation, taille du bundle, poids réel d'une sauvegarde avec images.

---

## 10. Vérifications manuelles (Marius)
- M-RE-1 : créer deux niveaux de catégories, un article, des tags ; filtrer ; revenir en arrière.
- M-RE-2 : écrire, quitter aussitôt la page, revenir : rien n'est perdu.
- M-RE-3 : cliquer un lien externe avec le bouton du milieu : rien ; avec le gauche : l'avertissement, jamais de navigation dans Homebase.
- M-RE-4 : coller une capture ; ajouter un JPEG de téléphone (orientation correcte) ; un GIF reste animé.
- M-RE-5 : ajouter un PNG et un AVIF ; noter la taille des `.webp` dans le dossier `images` des données de développement.
- M-RE-6 : ajouter une image de plus de 50 mégapixels : refus rapide, l'application reste fluide.
- M-RE-7 : `Ctrl+K`, chercher sans accents, ouvrir l'article.
- M-RE-8 : sauvegarder, supprimer un article avec images, restaurer : l'article et ses images reviennent.
- M-RE-9 : thèmes clair et sombre, fenêtre à 800 × 600, clavier seul.
- M-RE-10 : lier deux articles par le sélecteur, passer de l'un à l'autre, revenir ; supprimer la cible : « article introuvable ».
- M-RE-11 : lien externe : ouvrir sans cocher (l'avertissement revient), puis « Ouvrir et faire confiance » (il ne revient plus, même après redémarrage).
- M-RE-12 : bloquer un autre lien, recliquer, « Changer d'avis » ; puis oublier les deux choix dans Réglages : l'avertissement revient.
- M-RE-13 : dire si la formulation des boutons de l'avertissement convient (interprétation de RD10).

## 11. Amendements à d'autres documents (par l'orchestrateur)
- `docs/ROADMAP.md`, phase 4 : ADR-005 accepté ; remplacer les lignes par les lots R0 à R12, la revue et M-RE-1 à M-RE-13.
- `docs/PLAN.md` §3 : renvoi vers l'ADR-005, liens internes et avertissement ; `marked`, `dompurify`, `minisearch` dans la pile ; nouvelle CSP là où elle est citée.
- `docs/adr/002-…` : §2.7 (formats écrits : webp et gif) ; §3.3 (clé naturelle et absence de `updated_at` pour `resource_article_tags`).
- `docs/SECURITY-NOTES.md` : `blob:` dans `img-src` et sa raison ; lien sans `href` ; l'avertissement protège du clic distrait et **n'est pas une barrière** contre un front compromis ; choix de liens conservés à la restauration et pourquoi (RT21) ; risques R1 à R10 de l'ADR-005.
- `docs/specs/backup-restore.md` : balayage dans le fil quotidien ; image citée absente acceptée ; R-B2 borné à 500 Mio.
- `docs/DESIGN.md` : styles `.hb-markdown`, arbre de catégories, fenêtre d'avertissement de lien.
- `CLAUDE.md` : rien à changer.
