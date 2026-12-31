# Spec : cartes, apparences, en-tête et nom (refonte, lot 3)

- **Statut** : relue par un second `architect` contre le code le 2026-12-31 (OK avec corrections), corrections intégrées. **Validée par Marius le 2026-12-31** (§2.1). Le code attend la fusion de la corbeille, du lot 6 et du lot 2.
- **Source** : `docs/specs/redesign.md`, « Lot 3 », « Lot 4 », « Lot 6 », « Règles communes »
- **Amende, une fois acceptée** : `DESIGN.md` (§10), ADR-001 et `PLAN.md` §3 (contrat Widget), `backup-restore.md` §4.12 (format 4), `trash.md` §5.1 (`trash_list`), `dashboards-sidebar.md` (en-tête de carte)
- **Sous-lots** : 3A-1, 3A-2, 3B-1, 3B-2, 3C-1, 3C-2, 3D, 3E, 3F (§12)
- **Ordre de fusion** : corbeille (C2 à C5), lot 6 (`tint-contrast.md`), lot 2 (`reliable-reminders.md`, migration V16), lot 3 (ce lot, **V17**). Le lot 6 peut être fusionné avant C4. Aucun code de ce lot avant la fusion des trois autres.

Chemins relatifs à `apps/web/src/app/` ou, pour le Rust, à `apps/desktop/src-tauri/`, sauf mention. « Vérifié » = lu dans le code le 2026-12-31. Aucun test ni build n'a été lancé pour écrire ou relire cette spec ; les largeurs de texte du §8 sont estimées.

## 1. Périmètre

**Dans ce lot** : apparence et nom par widget ; en-tête de 36 px ; compteur ; entrées « Réglages », « Renommer » et « Apparence » du menu ; titres répétés de Rappels et d'Habitudes ; widget Heure ; retrait de Bonjour du catalogue ; recherche par nom personnalisé ; gabarits aux tailles minimales.

**Hors de ce lot**
- Mode « Modifier la disposition », barre de tableau, bouton « Ajouter un widget » : lot 4.
- Pied de liste de Tâches : lot 5. Grands décomptes : lot 9. Fusion en Lanceur : lot 10 ; Raccourcis et Applications en reçoivent déjà l'apparence.
- Marges des cartes de Réglages et de Ressources : lot 11. Elles gardent 48 et 16 px (W-T9).

**Aucune donnée à reprendre** : ni conversion, ni lecture des anciens exports.

## 2. Décisions

### 2.1 Décisions de Marius (2026-12-31)

- **W-Q1 Compteur dans l'en-tête** : les quatre widgets qui attendent une action.

  | Widget | Compteur, le premier qui s'applique |
  |---|---|
  | Tâches | « 1 en retard » (danger), sinon « 2 restantes » |
  | Rappels | « 1 à voir » (rappels sonnés ou manqués, pas encore acquittés) |
  | Habitudes | « 2 à faire » (prévues aujourd'hui, non cochées ; les habitudes « N fois par semaine » n'ont pas de jour fixe et ne comptent pas) |
  | Objectifs | « 1 en retard » (danger) |

  Rien ne s'affiche à zéro. Notes, Flux RSS et Calendrier n'en ont pas.
- **W-Q2 Menu d'une carte sans titre** : clic droit ou Maj+F10, **sur toute la surface de la carte**. Aucun bouton n'apparaît au survol. Une phrase le rappelle en bas de la fenêtre d'ajout. Seule exception, pour garder copier et coller : un champ de texte ou un texte sélectionné ouvre le menu de Windows (§7.3).
- **W-Q3 Icônes** : Heure, horloge (`pi-clock`) ; Pomodoro, sablier (`pi-hourglass`) ; Habitudes, courbe (`pi-chart-line`). **Aucune icône n'est partagée par deux widgets.** Vérifié le 2026-12-31 dans les 15 définitions : le seul doublon actuel est `pi-check-square` (Tâches et Habitudes), supprimé par ce choix. Un test le garantit (CA-24).

**À signaler, sans question** : dans la base et le fichier d'export, les apparences s'écrivent `full`, `no_title` et `no_frame`, au lieu de `complet`, `sans_titre` et `sans_cadre` comme dans `redesign.md` (W-T3). L'écran reste en français.

### 2.2 Techniques

- **W-T1 Deux colonnes, pas la configuration.** `title` et `appearance` vont dans `widget_instances`. Dans la configuration de chaque widget, il faudrait quatorze schémas, et rien ne marcherait pour un type inconnu ou une configuration invalide.
- **W-T2 `NULL` = valeur du type.** Un défaut modifié plus tard s'applique alors aux widgets jamais réglés, et un nom vide suit la langue.
- **W-T3 Valeurs stockées en anglais** (convention de `CLAUDE.md`), en base et dans l'export : `full` = Complet, `no_title` = Sans titre, `no_frame` = Sans cadre.
- **W-T4 Le composant du widget n'est jamais recréé** par un changement d'apparence ou de nom : une saisie en cours survit. Le corps reste à la même place dans le gabarit ; seuls les classes et l'en-tête changent.
- **W-T5 Un seul mécanisme, l'en-tête affiché de force**, couvre ce qu'une carte sans en-tête ne peut pas faire : renommer, déplacer avant le lot 4, montrer une erreur de l'hôte.
- **W-T6 « Déplacer » dans le menu, jusqu'au lot 4.** Vérifié : gridster ne démarre un déplacement que depuis `.widget-drag-handle`. Sur une carte sans en-tête, « Déplacer » affiche l'en-tête et met le focus sur la poignée. Pas de poignée flottante : elle cacherait des boutons et disparaîtrait au lot 4.
- **W-T7 Ni compteur ni réglages dans la définition.** Les définitions sont dans le bundle initial (vérifié). Le widget, chargé à la demande, les donne à l'hôte à l'exécution (§6).
- **W-T8 Le menu est dans la couche supérieure** (`popover="manual"`), comme la liste de Recherche. Vérifié : gridster positionne par `transform`, donc un `position: fixed` dans la carte serait calculé depuis la carte, et la grille coupe ce qui dépasse (`overflow: clip`).
- **W-T9 Les nouvelles marges ne visent que `.widget-card`.** `.box-header` et `.box-body` servent aussi à Réglages et à Ressources (vérifié).
- **W-T10 Aucune taille minimale ne change** (§8).

## 3. Données

### 3.1 Migration `V17__widget_cards.sql`

```sql
ALTER TABLE widget_instances ADD COLUMN title TEXT NULL
  CHECK (title IS NULL OR (length(trim(title)) >= 1 AND length(title) <= 40
         AND length(CAST(title AS BLOB)) <= 160 AND instr(title, char(0)) = 0));
ALTER TABLE widget_instances ADD COLUMN appearance TEXT NULL
  CHECK (appearance IS NULL OR (length(appearance) BETWEEN 1 AND 32
         AND appearance NOT GLOB '*[^a-z_]*' AND instr(appearance, char(0)) = 0));
DROP VIEW live_widgets;
CREATE VIEW live_widgets AS
  SELECT id, dashboard_id, widget_type, grid_x, grid_y, grid_w, grid_h, config, config_version,
         created_at, updated_at, title, appearance
    FROM widget_instances
   WHERE trash_group_id IS NULL
     AND dashboard_id IN (SELECT id FROM live_dashboards);
```

- Le corps est celui de V15 ; les deux colonnes vont **à la fin**. Vérifié : `trash_schema_tests.rs` compare les colonnes de chaque vue à celles de sa table, dans l'ordre.
- `appearance` : le `CHECK` ne vérifie que la forme, la liste fermée est en Rust. Même raison que `trash_groups.origin` : ajouter une valeur ne doit pas reconstruire la table.
- Seule `live_widgets` est recréée. `live_notes` et `live_todo_lists` la lisent par son nom. **Vérifié** (revue de C1, SQLite 3.54.1) : V17 passe avec les vues dépendantes en place. Un test de migration le fixe (CA-1).
- **Vérifié** : `data/migrations.spec.ts` exige des versions sans trou. V17 suit donc V16 (`reliable-reminders.md` §3.1).
- Ajouter la ligne de `checksums.json` et l'entrée de `src/db.rs`.

### 3.2 Sauvegardes, corbeille, changement d'identifiant
- La sauvegarde complète copie la base : rien à faire. `validate.rs` compare le schéma, vues comprises, à celui des migrations du binaire.
- Le changement d'identifiant de C3 est un `UPDATE` : les deux colonnes suivent sans code.
- Annuler ou restaurer rend le nom et l'apparence, puisque rien n'est réécrit.

## 4. Contrat Rust (3A-1)

### 4.1 Validation (`src/data/validate.rs`)
```rust
pub const MAX_WIDGET_TITLE_CHARS: usize = 40; // code points
pub const WIDGET_APPEARANCES: [&str; 3] = ["full", "no_title", "no_frame"];
/// None, or blank after hb_trim: None. Else plain_text(…, 40, "title").
pub fn widget_title(raw: Option<&str>) -> Result<Option<&str>, DataError>;
pub fn widget_appearance(raw: Option<&str>) -> Result<Option<&str>, DataError>;
```
`plain_text` existe et refuse déjà les caractères invisibles ou de contrôle.

### 4.2 Lecture
- `WidgetDto` gagne `title: Option<String>` et `appearance: Option<String>`. Les trois `SELECT` et `Row` passent de 11 à 13 colonnes.
- **Lecture tolérante** : une apparence hors liste, possible dans une base restaurée, est rendue `None`. Elle ne doit pas empêcher un tableau de s'ouvrir.
- Même tolérance pour un nom que `widget_title` refuserait : rendu `None`. Le `CHECK` de la base laisse passer U+202E ; affiché, puis exporté, ce nom rendrait le fichier impossible à réimporter.
- `WidgetNewDto` ne change pas : un widget naît sans nom ni apparence propres.
- `trash_list` : `TrashWidgetDto` gagne `title: Option<String>` (nom personnalisé), avec la même tolérance. `label`, qui reconnaît une note, reste. Dans le `SELECT` de `WidgetRow`, `w.title` va **à la fin**.

### 4.3 Commandes

| Commande | Effet |
|---|---|
| `widget_update_card { id, title, appearance }` | Remplace **les deux** valeurs (`null` = valeur du type). Met à jour `updated_at`. Rend le `WidgetDto`. `not_found` si absent ou en corbeille ; `invalid_input` si une valeur est refusée |
| `widget_search { query, limit }` | Widgets visibles dont le nom personnalisé contient `query` ; `valid_search` et `like_contains` existants. Rend `{ id, title, widgetType, dashboardName }[]`, dans l'ordre des tableaux puis de la grille |

- `widget_update_card` : `ensure_writable`, puis `UPDATE widget_instances SET … WHERE id = ?1 AND EXISTS (SELECT 1 FROM live_widgets WHERE id = ?1)`, puis relecture, comme `update_widget_config`.
- `widget_search` lit `live_widgets` et `live_dashboards`.
- Chaque commande : `#[tauri::command]`, `build.rs`, les deux listes de `lib.rs`, `capabilities/default.json`, fichier `permissions/autogenerated/`, `capability_tests.rs`, `COVERED_COMMANDS` et les cas « en corbeille » de `trash_visibility_tests.rs`.

### 4.4 Import (`src/backup/config_transfer.rs`)
- `PlanWidget` gagne `title: Option<String>` et `appearance: Option<String>`, facultatifs (`#[serde(default)]`) : le front d'avant 3A-2 ne les envoie pas, et son import doit continuer à marcher.
- `validate_plan` applique §4.1 et refuse un nom vide ou non rogné : `InvalidName` pour le nom, nouveau `InvalidAppearance` pour l'apparence.
- L'écriture des widgets, telle que laissée par C3, pose les deux colonnes à l'insertion **et** dans le `DO UPDATE`.

## 5. Front : données, export, recherche

### 5.1 Modèles (3A-2)
```ts
export type WidgetAppearance = 'full' | 'no_title' | 'no_frame';
// WidgetInstanceRecord et WidgetWire :
title: string | null;
appearance: WidgetAppearance | null;
// WidgetInstanceRepository :
updateCard(id: string, card: { title: string | null; appearance: WidgetAppearance | null }): Promise<WidgetInstanceRecord>;
search(query: string, limit: number): Promise<WidgetSearchHit[]>;
```
Le type front d'un widget en corbeille gagne aussi `title: string | null`.

`DashboardStore.updateCard(id, patch)` :
- écritures en file, une à la fois par widget ; la seconde complète l'état laissé par la première. Renommer puis changer l'apparence sans attendre ne perd rien ;
- affichage immédiat ; en cas d'échec, retour à la dernière valeur enregistrée, puis rejet ;
- **ne remplace que `title`, `appearance` et `updatedAt`** dans l'état local ;
- la fin de la file est enregistrée dans `PendingWrites`, comme `layoutDrained` : changement de tableau, sauvegarde, import et mise en corbeille l'attendent ;
- la dernière valeur enregistrée est gardée par widget, comme `persistedGrids`, et vidée par `clearCurrent()`. Une réponse arrivée après un changement de tableau ne modifie plus l'état local ;
- le nom est envoyé rogné (`hbTrim`), et `null` s'il est vide.

`saveConfig` remplace aujourd'hui tout l'enregistrement sauf la grille (vérifié). Une réponse en retard effacerait un nom tout juste modifié : il doit aussi garder `title` et `appearance` locaux.

`core/widgets/widget-name.ts` (3B-1) : `widgetDisplayName(record, titleKey, translate)` = nom personnalisé, sinon nom traduit du type, sinon `widgetType`. À utiliser partout où un widget est nommé : hôte, `sidebar.component.ts` (l. 127), `dashboard.component.ts` (l. 122, widgets sans place), bandeau et liste de la corbeille.

### 5.2 Export et import (`core/backup/`, 3A-2)
- `CONFIG_FORMAT_VERSION = 4` ; chaque widget gagne `title` et `appearance`, toujours présents, `null` compris.
- `SUPPORTED_FORMAT_VERSIONS = [4]`. Toute autre version donne `unsupported_version` et rien d'autre. La version est contrôlée avant le schéma strict, avec `SUPPORTED_FORMAT_VERSIONS.includes`, et non plus seulement « supérieure à » : sinon un fichier de format 3 donnerait des « champ manquant ». Retirer les branches 1 à 3, `resetsThemes`, `resetsIcons`, `themesReset`, `iconsReset` et leurs tests. `icon` et `theme` deviennent obligatoires.
- Lecture : nom rogné, 1 à 40 points de code, sans caractère de `HIDDEN_CHARS`, sinon `invalid_name` sur `….title` ; chaîne vide refusée, l'absence de nom s'écrit `null`. Apparence hors liste : `invalid_value`.
- `invalid_appearance`, le nouveau code de Rust : à ajouter à `backup.types.ts` et à `fr.json` (« apparence de widget invalide. »).
- `config-transfer.service.ts` recopie les champs un par un (vérifié, l. 64-70) : y ajouter les deux. Un test aller-retour le garantit.

### 5.3 Recherche (3E)
- `SearchKind` gagne `widget`, groupe « Widgets », après les tâches et avant les ressources, 5 résultats, icône `pi pi-window-maximize`.
- Ligne : nom personnalisé, puis « {type} · {tableau} ». Choisir appelle `WidgetFocus.focusInstance(id)`, qui sait déjà changer de tableau (vérifié).
- Seuls les noms personnalisés sont cherchés. Limite connue, la même que pour les notes : la casse n'est ignorée que sur les lettres sans accent.
- Le repli de `search.component.ts` sur erreur (`failed: ['shortcut', 'note', 'todo']`) gagne `widget`.

## 6. Contrat Widget (3B-1)

### 6.1 Définition
Un champ facultatif : `defaultAppearance?: WidgetAppearance`, absent = `full`. `validateDefinition` vérifie la liste.

| Défaut | Types |
|---|---|
| Complet | `todo`, `notes`, `reminders`, `habits`, `goals`, `rss`, `calendar`, type inconnu |
| Sans titre | `shortcuts`, `apps`, `timers`, `pomodoro`, `service-status` |
| Sans cadre | `clock`, `weather`, `search` |

### 6.2 Lien entre le corps et la carte
Nouveau fichier `core/widgets/widget-card.ts` :
```ts
export interface WidgetCounter {
  readonly count: number;            // > 0, sinon null
  readonly text: string;             // « 2 restantes », déjà traduit
  readonly tone: 'neutral' | 'danger';
}
export interface WidgetCardPart {
  readonly counter?: Signal<WidgetCounter | null>;
  readonly settings?: { open(): void; readonly enabled: Signal<boolean> };
}
/** To call in the constructor of the widget component. */
export function connectWidgetCard(part: WidgetCardPart): { focusCard(): void };
```
- `connectWidgetCard` injecte le jeton `WIDGET_CARD`, que l'hôte fournit à côté de `WIDGET_CONTEXT`. Le lien est retiré à la destruction du composant.
- `WIDGET_CARD` a une valeur par défaut sans effet (`providedIn: 'root'`) : une vingtaine de specs fabriquent leur `WIDGET_CONTEXT` à la main (vérifié) et ne doivent pas casser.
- **Importer `core/widgets/widget-card` directement, sans le réexporter dans `core/widgets/index.ts`.** Ce point d'entrée est importé au démarrage, et le dépôt a déjà constaté qu'esbuild met dans le bundle initial ce qu'il réexporte (`eslint.config.js`, `timeBarrel`).
- `focusCard()` : focus sur « ⋯ » si l'en-tête est affiché, sinon sur la carte.
- Aucun widget n'en importe un autre : tout passe par ce lien.

Les lots 5 et 9 ajouteront des entrées propres au widget dans ce lien. Rien n'est prévu ici pour elles.

## 7. Interface

### 7.1 Structure

| | Complet | Sans titre | Sans cadre |
|---|---|---|---|
| Classes de la carte | `widget-card box` | `widget-card box` | `widget-card card-plain` |
| En-tête | visible, 36 px | absent | absent |
| `<h2>` du nom | visible | `sr-only` | `sr-only` |
| Marge du corps | 12 px | 12 px | 4 px |
| Teinte du tableau | corps et en-tête | corps | aucune |
| `tabindex` de la carte | -1 | 0 | 0 |

L'apparence **affichée** devient « Complet » dans trois cas : renommage, déplacement (W-T6), ou erreur de l'hôte (type inconnu, configuration invalide, chargement impossible, action en échec). La valeur enregistrée ne change pas. Sans cela, une erreur dans une carte sans titre ne dirait pas quel widget est touché. Après une action en échec, l'en-tête reste jusqu'à la prochaine action de l'hôte réussie ou annulée. Un panneau de réglages, lui, s'ouvre sans cadre dans une carte sans cadre.

**CSS** (`core/theme/components.css`)
- `.widget-card > .box-header` : `min-height: 36px`, marge interne 4 × 12 px. `.widget-card > .box-body` : 12 px ; 4 px dans `.card-plain`. Boutons de 28 px.
- `.card-plain` : `--hb-bg: var(--hb-page-bg)` ; ni fond, ni bordure, ni `.box`. Les couleurs de texte sont alors celles de la page sans autre code (`tint-contrast.md` §5.3).
- `.card-plain` reprend `display: flex; flex-direction: column; min-height: 0; overflow: hidden`, la hauteur pleine et `position: relative` (pour le `<h2>` en `sr-only`).
- Raison de la redéfinition de `--hb-bg` : trois panneaux du Calendrier sont opaques (`absolute inset-0 … bg-canvas` : `calendar-day-panel`, `calendar-event-detail`, `calendar-sources-panel`). Recherche faite dans tout `widgets/` : ce sont les seuls ; la liste de Recherche, flottante, garde sa bordure.
- **Piège** : `.card-theme .box-subheader` (en-têtes de jour de l'Agenda, `calendar-day-list.component.html` l. 17) teinte aussi hors d'une `.box`. Le sélecteur devient `.card-theme .box .box-subheader`, sinon un Agenda sans cadre garderait des bandes teintées. `test-dashboard-grid-css.mjs` fige l'ancien sélecteur (l. 74) et la visibilité de la poignée (l. 32-39). Adapter les deux contrôles et leurs messages, et refuser un `.box-subheader` teinté hors `.box`. Garder les 14 créneaux du lot 6.
- Anneau de focus rentré (`-2px`) aussi dans `.card-plain` et sur `.widget-card`.
- Surbrillance, déplacement et redimensionnement visent `.widget-card` au lieu de `.box` (`components.css` et `core/dashboard/dashboard.component.css`). Sans cadre, `outline` d'accent, puisqu'il n'y a pas de bordure.
- La mini-carte de `dashboard-theme-dialog.component.ts` prend aussi `widget-card`, pour montrer le vrai en-tête.

### 7.2 En-tête
De gauche à droite : icône ou poignée, nom tronqué (`title` = nom complet, contenu isolé par `<bdi>`), compteur, « ⋯ ».

**Compteur** (affichage : 3B-1 ; sources : 3C-1)
- 12 px, `tabular-nums`, `text-fg-muted`. Ton danger : icône `pi pi-exclamation-circle text-danger` et texte `text-danger`. Les en-têtes teintés ont leurs propres couleurs de sens, à 4,5:1 (lot 6).
- Sous 200 px de large, seul le nombre se voit ; le texte complet reste en `sr-only`. `@container` est posé **sur l'en-tête**, seuil `174px` = 200 moins les bordures et la marge interne. Sur la carte entière, il changerait les requêtes de conteneur des widgets.
- Aucune annonce automatique (`aria-live`) : le compteur change à chaque case cochée.
- Le widget rend `null` tant que ses données ne sont pas lues ou sont illisibles : jamais un « 0 » trompeur.
- Sources, toutes déjà en mémoire dans le widget, sans nouvelle lecture en base :
  - Tâches : tâches non terminées dont `dueOn` est avant aujourd'hui (même règle que l'étiquette `overdue`), sinon `remaining()` ;
  - Rappels : `store.unseen().length`, que le lot 2 conserve pour cet usage (`reliable-reminders.md` §6.1) et qui réunit ses signaux `missed` et `rung` ;
  - Habitudes : non archivée, `schedule.kind === 'days'`, `isExpected` aujourd'hui, `startOn` atteint, jour non coché ;
  - Objectifs : état `overdue` parmi les objectifs affichés par le filtre du widget.
- Le compteur de Tâches suit la liste affichée : une modification faite ailleurs ne se voit qu'à sa relecture, comme la liste aujourd'hui (à traiter au lot 7).

**Renommer** (3B-2 ; double-clic sur le nom, ou menu)
- Un champ remplace le nom, prérempli avec le nom personnalisé, `maxlength="40"`, texte sélectionné ; le nom du type en texte indicatif.
- Entrée ou perte du focus enregistre ; Échap annule. Entrée pendant une composition (IME) est ignorée.
- Vide, ou identique au nom du type : enregistré `null`.
- Caractère invisible : message sous le champ, rien n'est enregistré, le champ garde le focus. À la perte du focus, l'ancien nom revient.
- Échec d'écriture : ancien nom rétabli, message existant « L'opération a échoué. ».
- Ensuite, le focus va sur « ⋯ », ou sur la carte si elle n'a pas d'en-tête ; pas si le focus était déjà parti ailleurs.
- Le clavier du champ ne remonte pas à la poignée ni aux raccourcis du tableau.

### 7.3 Menu (3B-2)
Le menu de C4 (contraintes au §12.1), ouvert par « ⋯ », par clic droit sur la carte, par Maj+F10 ou par la touche Menu, dans **les trois** apparences.

| Ordre | Entrée | Visible |
|---|---|---|
| 1 | « Réglages » (`pi-cog`) | si le widget a fourni `settings` ; grisée si `enabled()` est faux |
| 2 | « Renommer » (`pi-pencil`) | toujours |
| 3 | Groupe « Apparence » : « Complet », « Sans titre », « Sans cadre » | toujours |
| 4 | « Déplacer » (`pi-arrows-alt`) | carte sans en-tête ; retirée au lot 4 |
| 5 | « Supprimer » (`pi-trash`) | toujours (C4) |

- L'apparence est un groupe de trois `menuitemradio` avec `aria-checked` et une coche. Pas de sous-menu.
- Flèches, Début, Fin, Échap, Tab : comme la barre latérale. Son code ne cherche que `[role="menuitem"]` (vérifié) : ici, inclure `menuitemradio`.
- **Un seul écouteur `contextmenu`** sur la `<section>`, avec `preventDefault()` quand le menu de la carte s'ouvre. Aucun écouteur de Maj+F10. Chromium émet déjà `contextmenu` pour le clic droit, Maj+F10 et la touche Menu : un `keydown` en plus ouvrirait le menu deux fois.
- Position : au pointeur pour la souris. Origine clavier : `event.button !== 2` (à vérifier dans WebView2) ; le menu se place alors sous « ⋯ », ou dans le coin haut gauche de la carte. Toujours entier dans la fenêtre, y compris en 800 × 600 ; il défile s'il est trop haut.
- Le menu est rendu après la `<section>`, donc sans teinte. Classe propre au menu : `position: fixed; inset: auto; margin: 0` (`.menu` est `absolute`, avec une marge). Premier élément mis au focus après `showPopover()`.
- Échap est géré par le menu : un popover `manual` ne se ferme pas seul. Il se ferme aussi au clic extérieur, au défilement du tableau, au changement de page, à un redimensionnement de la fenêtre et si le widget disparaît.
- **Menu natif conservé** dans un champ de texte (`textarea`, élément modifiable, `input` de type texte, recherche, nombre, URL, date ou heure), à la souris comme au clavier. Il l'est aussi pour un clic droit de souris quand du texte est sélectionné dans la carte ; cette règle ne vaut pas pour Maj+F10. Partout ailleurs, y compris sur une case à cocher, un `select`, un bouton ou un lien (tous les liens des widgets sont internes), le menu de la carte s'ouvre. Une carte `inert` n'ouvre rien.
- À la fermeture, le focus revient où il était dans la carte, sinon sur « ⋯ » ou la carte.
- Changer l'apparence : effet immédiat, enregistré aussitôt, annoncé (« Apparence : Sans cadre »).

**Déplacer** : l'en-tête apparaît, focus sur la poignée. Souris et flèches fonctionnent comme aujourd'hui. Fin par Échap, par « Terminer le déplacement » (à la place de « ⋯ »), ou quand le focus passe à un élément **situé hors de la carte** (`relatedTarget` non nul et extérieur). Une perte de focus sans destination ne termine rien : après chaque flèche, l'hôte remet le focus sur la poignée si elle l'a perdu (`afterNextRender`). Raison : un déplacement au clavier retrie `instances` (`compareInstances`, `dashboard.store.ts`), et le `@for` peut alors déplacer la carte dans le DOM, ce qui lui retire le focus. Test : trois flèches de suite, avec un voisin qui change d'ordre.

Le coin de redimensionnement au survol appartient à gridster et marche dans les trois apparences.

### 7.4 Réglages des widgets (3C-1, 3C-2)
Le bouton de réglages quitte le corps ; `settings.open` ouvre **le même panneau**, dans la carte.

`enabled` : `weather`, chargement, erreur et données (faux sans ville) ; `rss`, partout sauf sans source ; `service-status` et `apps`, état normal ; `goals`, liste affichée, même vide à cause du filtre ; `pomodoro`, toujours ; `calendar`, sauf indisponible ; `clock`, toujours.

**Focus à la fermeture.** Chaque widget retient ce qui a ouvert le panneau. Ouvert par le menu : `focusCard()`. Ouvert par un bouton du corps : ce bouton. Si ce bouton n'existe plus : `focusCard()`, à la place de la clé `settings` ou `display` supprimée. Le Calendrier distingue ainsi son bouton filtre du menu. « Réglages » alors que le panneau est déjà ouvert : il reste ouvert et reprend le focus.

| Widget | Retiré du corps | Reste |
|---|---|---|
| `weather` | quatre engrenages | « Choisir une ville », « Actualiser », « Réessayer » |
| `rss`, `service-status` | engrenage | « Actualiser », « Choisir » |
| `apps` | engrenage et sa ligne | « Choisir » |
| `goals` | bouton « Affichage » de la ligne d'actions | celui des états vidés par le filtre, et le reste |
| `pomodoro` | bouton « Réglages » | le compte du jour, qui n'est pas un titre répété |
| `calendar` | rien | le bouton filtre, qui indique un filtre actif ; « Réglages » ouvre le même panneau de sources |

Sans entrée « Réglages » : `todo`, `notes`, `reminders`, `habits`, `timers`, `shortcuts` (« Gérer » modifie le contenu), `search` (moteur choisi dans le corps).

### 7.5 Titres répétés (3C-1)
- Rappels et Habitudes : le `<h3>` **devient `sr-only` et garde `id="headingId"` et `tabindex="-1"`**. Il n'est plus visible, mais reste la cible de repli du focus après « OK » ou une suppression (vérifié : `focus()` de `reminders.component.ts` et de `habits.component.ts` ; `reliable-reminders.md` §6.2 et §11, qui s'appuie sur ce point). Le remplacer par l'élément hôte donnerait un focus sans nom. Les `<h4>` de Rappels, dont « Manqués » et « Sonnés », ne changent pas.
- Rappels : « Nouveau rappel » reste sur sa ligne, aligné à droite. L'ordre du lot 2 est conservé : « Manqués », « Sonnés », puis les autres sections.
- Habitudes : l'icône de l'état vide suit celle de la définition.
- Tâches : le nombre du pied de liste reste jusqu'au lot 5. Il est utile quand l'en-tête est absent.

### 7.6 Widget Heure (3D)
- Type `clock`, dossier `widgets/clock/`, tailles 2×2 / 3×2 / 6×4, aucune permission, plusieurs par tableau.
- Configuration v1 : `{ timeZone: string | null }`, `null` = fuseau de l'application. Le schéma ne vérifie que la forme (1 à 64 caractères) : la définition est dans le bundle initial et ne doit pas importer `core/time`.
- Fuseau : passer d'abord le fuseau par `normalizeTimeZone` ; `null` = `UserTimeZone.id()` et message. Vérifié : `toLocalDate` et `formatInstant` lèvent une erreur sur un fuseau inconnu.
- Affichage : `HH:MM` en grand, date dessous ; avec un fuseau choisi, la ville avant la date (« New York · jeu. 31 déc. »). Tout vient d'**un seul** `now()`, donc heure et date changent ensemble. Formats de `TimeDisplay` ; date par `toLocalDate(now, zone)` ; ville par `zoneCity`.
- **Pas de secondes.** `createNowSignal(60000)` existe déjà : une minuterie par minute, calée sur la minute, arrêtée quand la fenêtre est masquée, resynchronisée au retour (vérifié).
- Aucune zone `aria-live`. `<time [attr.datetime]>` pour l'heure.
- Taille : `container-type: size` sur la racine du widget ; l'élément hôte est `block h-full`, sinon la hauteur serait nulle. 48 px à partir de 144 × 80 px ; 32 px à partir de 88 × 56 px ; sinon 24 px. Date en 12 px courte (`weekday-day-month`), en 14 px longue (`weekday-long`) à partir de 200 px sans ville, 280 px avec ville. La date tient sur une ligne et se tronque, avec le texte complet en `title`.
- Nouvelle taille : `--hb-text-3xl: 48px` (`tokens.css`), exposée par `--text-3xl` (`styles.css`, interligne 1,1). Le lot 9 la reprendra.
- Réglages : panneau avec une liste déroulante « Fuseau horaire », premier choix « Celui de l'application (Paris) », puis `UserTimeZone.availableTimeZones()`. Enregistré au choix.
- Fuseau inconnu de la machine : l'heure de l'application s'affiche avec « Fuseau inconnu. Choisissez-en un dans les réglages. ». Sous 144 px de large, le message se réduit à une icône d'attention, avec le texte en `title` et en `sr-only`. Jamais une heure fausse sans le dire.

### 7.7 Bonjour (3D)
- `widgets/dev-widgets.ts` exporte `DEV_WIDGETS = [provideWidget(helloWidget)]` ; `widgets/dev-widgets.prod.ts` exporte `[]`. Remplacement par `fileReplacements` dans la configuration `production` de `angular.json`.
- `check-no-debug-in-bundle.mjs` : `FORBIDDEN` devient une liste de paires { symbole, fichier source }. Les trois symboles actuels gardent `core/calendar/calendar-debug.ts` ; ajouter `widgets.hello.title`, lu dans `widgets/hello/hello.definition.ts`. Le contrôle « symbole périmé » lit le fichier de chaque paire. Ne pas interdire `hello` seul : les clés de `fr.json` le contiennent. `widgets.hello.title`, avec ses points, n'existe que dans la définition (et dans des fichiers de test, hors bundle).
- Un simple `if (ngDevMode)` ne suffirait pas à coup sûr : l'import statique peut garder la définition et son schéma dans le bundle.
- `npm run dev` utilise la configuration de développement (vérifié), Vitest aussi (supposé, §14) : specs et clés `widgets.hello.*` restent.
- Un tableau qui contient déjà un Bonjour affichera « Widget inconnu » en production. Acceptable : aucune donnée réelle.

### 7.8 Textes (`fr.json`, tous ajoutés par 3B-1)
```json
"widgetHost": {
  "menu": {
    "label": "Menu de {{ name }}",
    "hint": "Clic droit ou Maj + F10 : menu du widget.",
    "settings": "Réglages",
    "rename": "Renommer",
    "appearance": "Apparence",
    "move": "Déplacer",
    "moveDone": "Terminer le déplacement"
  },
  "appearance": { "full": "Complet", "no_title": "Sans titre", "no_frame": "Sans cadre", "changed": "Apparence : {{ name }}" },
  "rename": { "label": "Nom du widget", "hidden": "Ce nom contient un caractère invisible." }
},
"dashboard.picker.menuHint": "Sur un widget sans titre, le menu s'ouvre par un clic droit ou Maj + F10.",
"widgets.todo.counter": { "overdue": "{{ count }} en retard", "remainingOne": "1 restante", "remainingMany": "{{ count }} restantes" },
"widgets.reminders.counter": "{{ count }} à voir",
"widgets.habits.counter": "{{ count }} à faire",
"widgets.goals.counter": "{{ count }} en retard",
"widgets.search.groups.widget": "Widgets",
"widgets.search.widgetSubtitle": "{{ type }} · {{ dashboard }}",
"widgets.clock": {
  "title": "Heure", "description": "L'heure et la date, dans le fuseau de votre choix.",
  "settings": "Réglages de l'heure", "timeZone": "Fuseau horaire",
  "appZone": "Celui de l'application ({{ city }})",
  "unknownZone": "Fuseau inconnu. Choisissez-en un dans les réglages.",
  "saveError": "Impossible d'enregistrer le fuseau.", "back": "Retour"
}
```
Les clés pointées sont des raccourcis d'écriture : les ranger dans leur objet. `menu.label` existe depuis C4. Avec un nom personnalisé, le bandeau de la corbeille écrit « Widget « Courses » supprimé », pour éviter l'accord. Seule exception : le texte d'`invalid_appearance` (§5.2), ajouté par 3A-2.

## 8. Tailles minimales

Calcul en 800 × 600, depuis `dashboards-sidebar.md` D4 : une carte de largeur 2 fait 104 px, 3 fait 164 px ; de hauteur 2, 120 px ; 3, 188 px.

| Place du corps | Aujourd'hui | Complet | Sans titre | Sans cadre |
|---|---|---|---|---|
| 2 × 2 | 70 × 38 | 78 × 58 | 78 × 94 | 96 × 112 |
| 3 × 2 | 130 × 38 | 138 × 58 | 138 × 94 | 156 × 112 |
| 3 × 3 | 130 × 106 | 138 × 126 | 138 × 162 | 156 × 180 |

Le corps est plus grand qu'aujourd'hui dans tous les cas : les tailles minimales restent. Avec la barre de 48 px du lot 4, le cas le plus serré (Complet, hauteur 2) garde environ 46 px, moins 3 à 5 px quand la barre du son du lot 2 est visible.

Les largeurs ci-dessus sont celles d'un corps qui ne défile pas ; sinon, retirer environ 15 px.

**Utilisable** veut dire, pour chacun des 15 widgets : aucun défilement horizontal, aucune cible coupée ou de moins de 24 px, focus entièrement visible. Le corps peut défiler verticalement.

| Widget (minimum) | Doit être atteignable à cette taille |
|---|---|
| `todo` (2×2) | ajouter, cocher |
| `notes` (2×2) | écrire |
| `reminders` (3×3) | « Nouveau rappel », « OK » d'un rappel sonné ou manqué |
| `habits` (3×3) | cocher aujourd'hui |
| `goals` (3×2) | valeur, « + » |
| `rss` (2×2) | ouvrir un article |
| `calendar` (3×3) | aujourd'hui, suivant, ouvrir un événement |
| `shortcuts`, `apps` (2×2) | lancer |
| `timers` (3×3) | démarrer, arrêter |
| `pomodoro` (3×3) | démarrer, arrêter |
| `service-status` (2×2) | nom et état d'un service |
| `clock` (2×2) | l'heure entière, sans défiler |
| `weather` (2×2) | température ; vue compacte existante |
| `search` (3×2) | saisir, lire les résultats |

**Corrections attendues**, à confirmer par la mesure :
- `todo` : la liste garde une hauteur minimale (`min-h-16`) et c'est le corps qui défile ; les boutons du pied passent à la ligne. Aujourd'hui, la ligne d'ajout et le pied prennent toute la hauteur : aucune tâche visible.
- `search` : sur une carte étroite, le choix du moteur passe sous le champ ; la liste de résultats fait au moins 280 px de large, bornée à la fenêtre. Aujourd'hui, le `select` ne laisse que 15 à 33 px au champ, et la liste prend la largeur du champ.
- `reminders`, `pomodoro` : les boutons trop larges passent à la ligne, ou se réduisent à l'icône avec un `aria-label`. Sont concernés « Nouveau rappel », les deux « Tout marquer comme vu » du lot 2 et « Démarrer : Travail ».
- `shortcuts` : le domaine se tronque.

Mesure et corrections : sous-lot 3F, dans le vrai WebView2. Ne relever aucune taille minimale sans demander à Marius.

## 9. Clavier, accessibilité, cas limites

- La carte est un `role="group"` nommé par `aria-labelledby` vers son `<h2>`, présent dans les trois apparences. Sans en-tête, `aria-describedby` vers `widgetHost.menu.hint`.
- Ordre de tabulation : poignée, « ⋯ », corps. Sans en-tête : la carte, puis le corps.
- `WidgetFocus` (recherche) met déjà le focus sur la carte : l'anneau et la surbrillance doivent se voir sans cadre.

| Cas | Comportement |
|---|---|
| Nom de 40 émojis | Rust, base et import comptent des points de code ; `maxlength` compte plus strictement. Accepté |
| Deux widgets du même nom | Permis ; la recherche les distingue par le tableau |
| Widget supprimé pendant le renommage | Rust répond `not_found` ; l'hôte a disparu, aucun message |
| Nom modifié pendant un enregistrement de configuration | Les deux sont gardés (§5.1) |
| Changement de tableau, sauvegarde ou import pendant l'écriture | L'opération attend la fin de l'écriture (`PendingWrites`) ; l'état du nouveau tableau n'est pas touché |
| Restauration en attente de redémarrage | Écriture refusée (`unavailable`), ancienne valeur rétablie |
| Nom ou apparence invalide dans une base restaurée | Lu comme `null` : valeur du type (§4.2) |
| Type inconnu | Nom et apparence modifiables, conservés et exportés ; affiché en Complet |
| Changement d'heure | Instants UTC formatés par `Intl` : 01:59 puis 03:00 au printemps ; l'heure de 02:00 à 02:59 deux fois à l'automne |
| Fuseau à la demi-heure ou au quart d'heure | Le changement de minute coïncide ; rien à faire |
| Horloge Windows modifiée | Corrigée au retour du focus, sinon en une minute au plus |
| Fenêtre masquée des heures, ou veille | Heure juste dès le retour |
| Hors ligne, synchronisation | Sans objet : application locale, un seul utilisateur |

**Sécurité** : aucune capacité large, deux permissions `allow-widget-update-card` et `allow-widget-search`. Le nom est du texte brut, rendu par interpolation, borné et filtré en Rust à l'écriture comme à l'import ; un fichier importé et une base restaurée sont des données non fiables. SQL à paramètres liés, `LIKE` échappé. Pas de réseau, pas de secret.

## 10. Amendements de `docs/DESIGN.md`

À appliquer par le coordinateur **avant** 3A-1, et **après** ceux de `tint-contrast.md` §7 et de `reliable-reminders.md` §13 (« Barre du son », conservé tel quel).

- **§2.2, Échelle** : remplacer « 24–32 px (rare : grandes valeurs dans les widgets) » par :
  > 24, 32 et 48 px (grandes valeurs dans les widgets : heure, décompte, température ; la taille suit la carte par `@container`)

  et « 16 px (titre de carte) » par « 14 px en 600 (nom d'un widget), 16 px (titre de carte d'une page) ».
- **§2.3, première puce** : remplacer « Padding de carte : 16 px (12 px en densité compacte). » par :
  > Marge interne d'une carte de widget : 12 px ; 4 px sans cadre. Cartes des pages (Réglages, Ressources) : 16 px.
- **§3, Ajout de widget** : remplacer par :
  > - **Ajout de widget** : jusqu'au lot 4 de la refonte, `+` sur `--hb-success-emphasis` (`.sidebar-bubble-add`), puis V sur `--hb-accent-emphasis` (`.sidebar-bubble-done`). À partir du lot 4, « Ajouter un widget » est un bouton ordinaire de la barre du tableau : le vert est réservé aux validations.
- **§3, Carte « Box »** : remplacer la puce « en-tête » par :
  > - en-tête : fond `--hb-bg-subtle`, bordure basse. Sur un widget : 36 px, padding 4 × 12 px, icône, nom de 14 px en 600, compteur discret, menu « ⋯ ». Sur une page : 48 px, padding 8 × 16 px ;

  et, dans la puce « corps », « padding 16 px » par « padding 12 px sur un widget, 16 px sur une page ». Ajouter à la suite de la carte Box :
  > - **Apparences d'un widget** : *Complet* (en-tête, cadre, contenu), *Sans titre* (cadre et contenu), *Sans cadre* (contenu posé sur la page, `.card-plain`, sans teinte, couleurs de la page). Le nom reste lu par un lecteur d'écran. Sans en-tête, le menu s'ouvre par clic droit ou Maj+F10. Renommer, déplacer et les erreurs de l'hôte affichent temporairement l'en-tête et le cadre. Toutes les cartes ont le même poids visuel.
  > - **Compteur d'en-tête** : 12 px, `--hb-fg-muted` ; un retard porte l'icône `pi-exclamation-circle` et `--hb-danger`. Sous 200 px de large, le nombre seul, avec le texte complet en `sr-only`. Jamais annoncé automatiquement.
- **§3, Panneau dans une carte** : remplacer « le focus revient au bouton qui l'a ouvert » par :
  > le focus revient au bouton qui l'a ouvert, ou au bouton « ⋯ » (à la carte si elle n'a pas d'en-tête) quand le menu l'a ouvert. Les réglages d'un widget s'ouvrent toujours par son menu, jamais par un engrenage dans le corps
- **§3, Décompte** : remplacer « grande valeur en 24 px (32 px pour le pomodoro) » par :
  > grande valeur en 24, 32 ou 48 px selon la carte (`@container`) ; minuteurs et Pomodoro passent à cette règle au lot 9
- **§4, puce de l'hôte** : remplacer par :
  > - L'hôte de widget (`core/widgets/widget-host`) dessine **seul** le cadre, l'en-tête et le menu, selon l'apparence. Le composant du widget ne rend que le corps : ni cadre, ni ombre, ni répétition visible de son propre nom. Il fournit à l'hôte son compteur et l'ouverture de ses réglages.
- **§4, puce de la grille** : remplacer « Le déplacement est toujours actif : la poignée … survol de la carte. » par :
  > Hors du mode « Modifier la disposition » (lot 4), aucune carte ne bouge et aucune poignée n'apparaît. En attendant ce mode, la poignée remplace l'icône au survol et au focus de l'en-tête, « Déplacer » l'affiche sur une carte sans en-tête, et le coin bas-droit de redimensionnement apparaît au survol de la carte.
- **§5, classes de composants** : ajouter `widget-card`, `card-plain` ; tailles : ajouter `text-3xl` (48 px).

## 11. Critères d'acceptation

**Données**
- **CA-1** V17 s'applique sur une base V16 remplie : lignes inchangées, `title` et `appearance` à `NULL`, `live_widgets`, `live_notes` et `live_todos` lisibles, `foreign_key_check` et `integrity_check` propres.
- **CA-2** Nom : 40 points de code acceptés, 41 refusés ; espaces rognés ; vide = `NULL` par la commande ; NUL, saut de ligne au milieu et U+202E refusés, par la commande et par l'import.
- **CA-3** Apparence hors liste : refusée à l'écriture et à l'import. Déjà en base, une telle apparence ou un nom contenant U+202E sont lus comme `null` : le tableau s'ouvre avec les valeurs du type, et l'export reste réimportable.
- **CA-4** `widget_update_card` sur un widget en corbeille : `not_found`, rien ne change. `widget_search` ne le trouve pas.
- **CA-5** Export, puis import dans une base vide : noms et apparences identiques, `null` compris. Un fichier de format 3 est refusé avec une seule erreur : « version de format non prise en charge. ».
- **CA-6** Supprimer un widget nommé, « Annuler » : nom et apparence identiques. Même résultat après un import qui réutilise son identifiant.
- **CA-7** Deux modifications lancées sans attendre (nom et apparence, nom et configuration) sont toutes gardées, à l'écran et en base. Un changement de tableau aller-retour ou un export lancé pendant l'écriture voit la nouvelle valeur.

**Carte**
- **CA-8** En-tête de 36 px, marge du corps de 12 px ; cartes de Réglages et de Ressources inchangées.
- **CA-9** Passer par les trois apparences ne recrée pas le composant : un texte non enregistré du widget reste.
- **CA-10** Sans cadre sur un tableau teinté : aucune teinte, y compris les en-têtes de jour de l'Agenda. En sombre, un panneau du Calendrier a la couleur de la page.
- **CA-11** Type inconnu, configuration invalide et échec de chargement montrent l'en-tête et le cadre, quelle que soit l'apparence. Après une action en échec, ils restent jusqu'à la prochaine action réussie ou annulée.
- **CA-12** Renommer par double-clic et par le menu ; par le menu seul sans en-tête. Entrée, Échap, perte du focus ; vide redonne le nom du type.
- **CA-13** Le menu s'ouvre une seule fois par « ⋯ », clic droit, Maj+F10 et touche Menu ; il est entier dans la fenêtre pour une carte dans chaque coin, en 800 × 600. Dans un champ de texte, le menu natif apparaît ; sur une case à cocher ou un `select`, c'est celui de la carte. Un texte resté sélectionné n'empêche pas Maj+F10.
- **CA-14** Une carte sans cadre se déplace à la souris et au clavier avant le lot 4 ; trois flèches de suite gardent le focus sur la poignée, même si l'ordre des cartes change.
- **CA-15** Compteurs conformes à W-Q1 ; nombre seul sous 200 px, texte complet lu ; aucun pendant le chargement ni après une erreur de lecture.
- **CA-16** Les panneaux de réglages du §7.4 s'ouvrent par le menu, dans les états prévus ; le focus revient à ce qui les a ouverts, sinon sur « ⋯ » ou sur la carte. Aucun engrenage ne reste dans un corps.
- **CA-17** Les 15 widgets sont utilisables au sens du §8, à leur taille minimale, dans les trois apparences. Vérifié par 3F, pas par 3C à 3E.
- **CA-18** Chaque carte est annoncée par son nom, visible ou non. Rappels et Habitudes n'affichent leur nom qu'une fois ; après le dernier « OK » (« Manqués » et « Sonnés » compris), le focus est sur le titre masqué, pas sur la page.

**Heure, Bonjour, recherche**
- **CA-19** Heure : avec une horloge factice, change à la minute exacte, passe minuit et les deux changements d'heure ; aucune minuterie quand la fenêtre est masquée ; une seule par widget ; aucune zone `aria-live`.
- **CA-20** Fuseau inconnu : heure de l'application et message, réduit à une icône nommée sur une petite carte. Aucune exception.
- **CA-21** Bonjour est absent du catalogue et du bundle de production, présent en développement. `check-no-debug-in-bundle.mjs` passe sur le bundle de production, et échoue si la définition de Bonjour y revient.
- **CA-22** Chercher un nom personnalisé trouve le widget, même sur un autre tableau, et y met le focus. Un nom contenant `%` ou `_` est trouvé littéralement.
- **CA-23** Vérification complète de `CLAUDE.md`, puis `web:build` et `web:check-bundle` : bundle initial à ±2 kB sans relever la référence. Estimation non mesurée : moins de 1 kB, Heure remplaçant Bonjour.
- **CA-24** Un test de `widgets.providers.spec.ts` échoue si deux widgets enregistrés ont la même icône.

## 12. Sous-lots

| Lot | Contenu | Fichiers principaux | Modèle |
|---|---|---|---|
| **3A-1** | Rust : V17, validation, lecture, commandes, corbeille, import | `migrations/`, `src/db.rs`, `src/data/{widgets,validate,trash}.rs`, `src/backup/{config_transfer,error}.rs`, `src/lib.rs`, `build.rs`, `capabilities/default.json`, `permissions/autogenerated/`, `src/capability_tests.rs` et les tests Rust du §12.3 ; `data/migrations.spec.ts` | S, revue O (texte de V17 figé à la revue) |
| **3A-2** | Front : modèles, export et import au format 4, faux dépôt, `updateCard`, `saveConfig` | `data/{models,repositories}.ts`, le type front de la corbeille, `data/tauri/`, `core/backup/`, `core/dashboard/dashboard.store.ts`, `features/settings/config-transfer-settings.component.ts`, `core/testing/fake-widget-instance.repository.ts`, `fr.json` (clés retirées, `invalid_appearance`) | S |
| **3B-1** | `widget-card.ts`, `widget-name.ts` et ses appels, les trois apparences en lecture, CSS, compteur, défauts, icônes, textes | `core/widgets/` (hôte, contrat, registre), `core/theme/components.css`, `core/dashboard/dashboard.component.{css,ts}`, `core/layout/{sidebar,widget-picker-dialog,dashboard-theme-dialog}.component.ts`, bandeau de C4 et liste de C5 (nom), les 14 `*.definition.ts` existants hors Bonjour, `scripts/test-dashboard-grid-css.mjs`, `fr.json` (**toutes** les clés du §7.8) | S, revue O |
| **3B-2** | Entrées du menu, clic droit, renommage, « Déplacer », retour du focus | `core/widgets/` (hôte, `widget-menu.component.ts`) | S, revue O |
| **3C-1** | Compteurs, titres répétés, réglages d'Objectifs | `widgets/{todo,reminders,habits,goals}/`, sauf définitions | S |
| **3C-2** | Réglages par le menu | `widgets/{weather,rss,service-status,apps,pomodoro,calendar}/`, sauf définitions | S |
| **3D** | Heure, Bonjour | `widgets/clock/`, `widgets/{widgets.providers,dev-widgets,dev-widgets.prod}.ts`, `core/theme/tokens.css`, `src/styles.css`, `angular.json`, `scripts/check-no-debug-in-bundle.mjs` | S |
| **3E** | Recherche par nom | `core/search/`, `widgets/search/`, sauf définition | S |
| **3F** | Tailles minimales : mesurer les 15 widgets en 800 × 600, dans les trois apparences (méthode de `DESIGN.md` §6), et corriger les gabarits | tous les gabarits de `widgets/`, plus `place()` de `widgets/search/search.component.ts` | S pour les corrections ; mesure et revue O dans la copie principale |

- **Ordre** : 3A-1, 3A-2, 3B-1, 3B-2. Ensuite 3C-1, 3C-2, 3D et 3E **en parallèle** : fichiers disjoints, dans des copies de travail séparées. Aucun des quatre ne touche `fr.json` : 3B-1 y a mis toutes les clés.
- 3F après la fusion de 3C-1 à 3E, puis revue O de fin de lot, avec la liste commune de `redesign.md`.
- **Chaque étape fusionnée laisse l'application utilisable.** Après 3A-1, l'ancien front marche sans changement : il ignore les champs en plus, et l'import accepte leur absence. Entre 3B-1 et 3B-2, une carte sans en-tête n'a ni menu ni déplacement : **fusionner les deux ensemble**. Après 3B-2, les engrenages sont encore dans les corps ; 3C les retire en même temps qu'il branche le menu.
- Clés de `fr.json` devenues inutiles après 3C (libellés des boutons retirés) : les agents les signalent, le coordinateur les retire après la fusion.

### 12.1 Contraintes transmises à C4

Texte commun aux deux lots : C4 crée le menu, 3B-2 le complète sans le réécrire.

1. Composant séparé `core/widgets/widget-menu.component.ts`, rendu par l'hôte **après** `</section>` : pas de teinte, et l'`inert` éventuel ne vise que la `<section>`.
2. `popover="manual"`, ouvert et fermé comme `syncPopover` de `widgets/search/search.component.ts` l. 311-320 (essai protégé, car jsdom n'a pas l'API Popover), plus `[class.hidden]` quand il est fermé. Les tests ne dépendent pas de `:popover-open`.
3. Classe propre : `position: fixed; inset: auto; margin: 0`.
4. Entrées reçues en **données** (identifiant, libellé, icône, désactivé, coché, rôle `menuitem` ou `menuitemradio`), et un événement de choix. C4 ne fournit que « Supprimer ». Navigation clavier sur `[role^="menuitem"]`.
5. Ancre en entrée : un rectangle ou un point. Le menu se mesure après ouverture, se borne à la fenêtre et défile s'il est trop haut.
6. Focus sur la première entrée active après `showPopover()`. Échap rend le focus à l'ouvreur. Tab, clic extérieur, redimensionnement, défilement du tableau (pas du menu lui-même), changement de page et destruction de l'hôte le ferment.
7. `contextmenu` dans le menu ouvert : `preventDefault()`.
8. Bouton « ⋯ » : 28 px, `aria-haspopup="menu"`, `aria-expanded`, `data-testid="widget-menu"`, libellé `widgetHost.menu.label` = « Menu de {{ name }} ».
9. Ni clic droit ni Maj+F10 dans C4 : 3B-2 les ajoute par un seul écouteur `contextmenu`.
10. Le nom du widget passe par une seule fonction ou un seul `computed` de l'hôte, que 3B-1 remplacera par `widgetDisplayName`.

### 12.2 Coordination avec les autres lots

Ordre de fusion décidé : corbeille (C2 à C5), lot 6, lot 2, lot 3. Le lot 6 peut être fusionné avant C4.

| Autre lot | Règle |
|---|---|
| C2, C3 | Mêmes fichiers Rust que 3A-1 (`widgets.rs`, `trash.rs`, `config_transfer.rs`, `lib.rs`). Fusionnés avant |
| C4 | Crée le menu dans l'hôte, selon le §12.1 |
| C5 | Fusionné avant, donc sans `title` : sa liste et le bandeau de C4 nomment le widget par son type. 3A-2 ajoute le champ, 3B-1 affiche `title ?? nom du type` |
| Lot 6 | Fusionné avant (`components.css`, `test-dashboard-grid-css.mjs`, `habits.component.html`, `DESIGN.md`) |
| Lot 2 | Fusionné avant, R4 compris : V16, gabarit de Rappels, `ReminderStore`. 3C et 3F partent de ses versions et ne touchent pas à ses replis de focus (clé `rung`) |
| Lot 4 | Retire « Déplacer » et la poignée au survol. « Terminé » enregistre positions et apparences ensemble : prévoir une commande groupée, `widget_update_card` ne traite qu'un widget |

### 12.3 Tests existants à adapter
- 3A-1 : `migrations.spec.ts` (bloc V17), `checksums.json`, versions attendues dans `backup/sqlite.rs`, `rows_tests.rs` (lignes valides et forgées), `trash_visibility_tests.rs`, `capability_tests.rs`, `config_transfer_tests.rs`. `backup/validate_tests.rs`, après le lot 2 : `supported: 16` devient 17, le cas « archive 16 et migration 17 » devient « archive 17 et migration 18 », et un nouveau test « archive V16 acceptée et migrée, `title` et `appearance` à `NULL` ». `trash_schema_tests.rs` doit passer **sans** modification de son contrôle des colonnes.
- 3A-2 : specs de `core/backup/`, `config-transfer-settings.component.spec.ts`, `dashboard.store.spec.ts`, specs de `data/tauri/`, `fr.spec.ts` (clés retirées), toute fabrique de `WidgetInstanceRecord`.
- 3B-1 : `widget-host.component.spec.ts`, `dashboard.component.spec.ts`, `widget-registry.spec.ts`, `widget-picker-dialog.component.spec.ts`, `habits.definition.spec.ts` et `pomodoro.definition.spec.ts` (icônes), `test-dashboard-grid-css.mjs` (sélecteur de `.box-subheader`, visibilité de la poignée), specs du bandeau et de la liste de la corbeille.
- 3B-2 : `widget-host.component.spec.ts`, spec de `widget-menu.component.ts` écrite par C4.
- 3C : specs qui cliquent sur `weather-settings`, `rss-settings`, `ss-settings`, `apps-settings`, `goals-display` ou `pomodoro-settings-open`, ou qui attendent le focus sur les clés `settings` et `display`.
- 3D : `widgets.providers.spec.ts`, avec le test d'unicité des icônes (CA-24). 3E : `search.service.spec.ts`, `search.component.spec.ts`.
- 3F : `search.component.spec.ts` (`place()`) ; les autres corrections sont de la mise en page, que jsdom ne calcule pas.

Commandes, depuis `F:/Marius/Projects/homebase` : `npm run format:check`, `npm run lint`, `npm run test`, `npm run rust:fmt:check`, `npm run rust:lint`, `npm run rust:test`, puis `npm run web:build` et `npm run web:check-bundle`.

## 13. Vérifications manuelles (Marius)

En mode dev, avec des données d'essai, en clair puis en sombre.
- **M-WC-1** Un tableau teinté avec Tâches, Pomodoro, Heure et Météo : les défauts conviennent, rien ne semble cassé sans cadre.
- **M-WC-2** Renommer une liste « Courses » par double-clic, la retrouver par la recherche, exporter, vérifier le nom dans le fichier.
- **M-WC-3** Sans la souris : changer l'apparence d'un widget, ouvrir ses réglages, le déplacer de plusieurs cases d'affilée.
- **M-WC-4** En 800 × 600, un Tâches de 2 × 2 avec une tâche en retard : le nombre rouge se lit, et une tâche peut être cochée.
- **M-WC-5** Avec le Narrateur : les cartes sans titre sont nommées, l'heure n'est pas annoncée à chaque minute.
- **M-WC-6** Un widget Heure à New York, à côté de celui de l'application.
- **M-WC-7** Clic droit sur une carte Recherche : menu de Windows dans le champ, menu du widget sur le choix du moteur et autour.

## 14. À vérifier par l'implémenteur
- Vérifié (`sqlx-core` 0.9.1, version de `Cargo.lock`, `from_row.rs` l. 523) : un tuple a 16 colonnes au plus. `WidgetRow` de `trash.rs` passe de 14 à 15 : si C2 à C5 y ont ajouté des colonnes, recompter.
- Clic droit et Maj+F10 dans WebView2, version installée comprise : un seul `contextmenu`, `event.button` au clavier, et pas de menu natif en plus (3B-2).
- Perte du focus de la poignée quand le `@for` déplace la carte (3B-2).
- Vitest n'utilise pas la configuration `production`, donc garde Bonjour (3D).
- Le bundle initial, mesuré après 3B-2 puis après 3D.

Si un point ne tient pas, s'arrêter et rapporter.
