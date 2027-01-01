# Spec : corbeille et annulation (refonte, lot 1)

- **Statut** : acceptée par Marius le 2026-12-31 (T-Q1 à T-Q4 validées, précisions T-P1 à T-P4) ; relue par l'architecte le 2026-12-31 (« OK avec corrections »), corrections intégrées ; feu vert de Marius le 2026-12-31 ; C1 fait et revu, texte de V15 figé
- **Source** : `docs/specs/redesign.md`, « Lot 1 : corbeille et annulation »
- **Amende, une fois acceptée** : ADR-001 (`removeConfirmKey`), ADR-002 (« Suppression : dure »), `backup-restore.md` §4.12 (import), `dashboards-sidebar.md` D10 et §4.8, `SECURITY-NOTES.md`, `DESIGN.md` §3 et §4
- **Lots** : C1 à C5 (§9)

## 1. Périmètre

**Aucune donnée à reprendre** (Marius, 2026-12-31) : l'application n'est pas utilisée avant la fin de la phase 6. En cas de besoin, la base de développement est remise à zéro. Les protections elles-mêmes restent complètes.

**Dans ce lot** : supprimer un widget ou un tableau, importer une configuration, annuler, restaurer, vider.

**Hors de ce lot**
- Une tâche seule et « Effacer les terminées » : lot 5 de la refonte, sur le même mécanisme (§3.4). La suppression reste définitive et confirmée d'ici là.
- Raccourcis, rappels, habitudes, objectifs, articles, applications, accès réseau : ils appartiennent à l'application, pas à un widget. Supprimer leur widget ne les touche pas, et leur suppression ne change pas.

## 2. Décisions

### 2.1 Validé par Marius le 2026-12-31
- **T-Q1 Bandeau après un import.** La corbeille contient les widgets et tableaux remplacés, pas les réglages, noms, thèmes, positions et configurations écrasés. Restaurer le groupe n'annule donc pas tout l'import. Le bouton du bandeau s'appelle « Récupérer les éléments remplacés ». L'annulation complète reste la sauvegarde de sécurité `pre-import`.
- **T-Q2 Sauvegarde avant une suppression définitive.** Aujourd'hui, supprimer un tableau crée une archive `pre-delete`. Plus d'archive à la mise en corbeille, qui est réversible ; une archive (base seule) avant « Vider » ou « Supprimer définitivement ». Aucune archive à l'effacement automatique après 30 jours.
- **T-Q3 Menu « ⋯ ».** Renommer et Apparence dépendent du lot 3, Modifier la disposition du lot 4. Le lot 1 livre le menu avec « Supprimer » seul ; chaque lot ajoute ses entrées, et « Réglages » arrive au lot 3 avec le reste de l'en-tête. Pas d'entrée grisée en attendant.
- **T-Q4 Aperçu de l'import.** L'aperçu et son bouton « Importer » restent et servent de confirmation, parce que l'import écrase aussi ce que la corbeille ne garde pas (T-Q1). Son texte ne parle plus de données perdues.

- **T-P1 Sauvegarde avant import.** L'archive `pre-import` existante est obligatoire : son échec annule l'import. L'aperçu l'annonce.
- **T-P2 Sauvegardes quotidiennes protégées.** Les archives de sécurité ne doivent ni évincer ni retarder une quotidienne (§5.4).
- **T-P3 Réglages des widgets.** Leurs accès actuels, dans le corps de chaque widget, ne changent pas avant le lot 3.
- **T-P4 Changement d'identifiant.** Tout ce qui appartient à l'élément suit : notes, listes, tâches et, si un jour un widget en possède, images (§5.2).

### 2.2 Décisions techniques
- **T-D1** L'unité de la corbeille est le **groupe** : une action de l'utilisateur = un groupe = une restauration.
- **T-D2** Seul l'élément supprimé est marqué. Ce qu'il contient est masqué parce que son parent l'est : rien n'est réécrit, donc rien ne peut revenir différent. `updated_at` de l'élément ne change pas.
- **T-D3** Le filtre est écrit une seule fois, dans cinq **vues SQL** (§3.2). Aucun écran et aucune requête ne teste `trash_group_id`.
- **T-D4** Les rappels ne sont pas concernés : le planificateur ne lit aucune table filtrée.
- **T-D5** Une seule annulation est proposée à la fois, la dernière. Une nouvelle suppression remplace le bandeau ; la précédente reste dans la corbeille. Ctrl+Z agit seulement tant que le bandeau est affiché.
- **T-D6** Le dernier tableau **visible** ne peut pas être supprimé.
- **T-D7** Les limites (100 tableaux, 200 widgets par tableau, 1 000 widgets) comptent les éléments visibles et sont revérifiées à la restauration. La corbeille elle-même n'a **pas de limite de nombre** (Marius, 2026-12-31) : rien n'est refusé ni effacé pour faire de la place. Seuls l'effacement après 30 jours et l'action de l'utilisateur la vident. La limite de 500 groupes de C2 est retirée avec `trash_full`.

## 3. Données

### 3.1 Migration `V15__trash.sql`
Extrait ; les `CHECK` de date reprennent la forme de V14. Le texte est figé à la fusion sur `main`. S'il change avant, on supprime la base de développement.

```sql
CREATE TABLE trash_groups (
  id          TEXT NOT NULL PRIMARY KEY CHECK (…uuid…),
  origin      TEXT NOT NULL
              CHECK (length(origin) BETWEEN 1 AND 32 AND origin NOT GLOB '*[^a-z_]*'),
  deleted_at  TEXT NOT NULL CHECK (…instant…),
  purge_after TEXT NOT NULL CHECK (…instant… AND purge_after > deleted_at),
  created_at  TEXT NOT NULL CHECK (…instant…),
  updated_at  TEXT NOT NULL CHECK (…instant…)
) STRICT;
CREATE INDEX trash_groups_purge_after_idx ON trash_groups (purge_after);

ALTER TABLE dashboards ADD COLUMN trash_group_id TEXT NULL
  REFERENCES trash_groups (id) ON DELETE CASCADE;
ALTER TABLE widget_instances ADD COLUMN trash_group_id TEXT NULL
  REFERENCES trash_groups (id) ON DELETE CASCADE;
ALTER TABLE widget_instances ADD COLUMN trash_detached INTEGER NOT NULL DEFAULT 0
  CHECK (trash_detached IN (0, 1));
-- + un index partiel (WHERE trash_group_id IS NOT NULL) sur chaque colonne
```

- Supprimer un groupe efface son contenu en cascade (widgets, puis notes, listes et tâches).
- `origin` : le `CHECK` ne vérifie que la forme, la liste fermée (`widget`, `dashboard`, `import`) est côté Rust. Avec une liste dans le `CHECK`, en ajouter une valeur demanderait de reconstruire la table, et `DROP TABLE` viderait la corbeille par cascade (vérifié).
- `trash_detached` : 1 si le tableau d'origine du widget a été effacé (§5.1). Remis à 0 à la restauration.
- `purge_after` vaut `deleted_at` + 30 jours. Cette date est stockée pour pouvoir être repoussée après une restauration (§5.3).

### 3.2 Le filtre unique : cinq vues

| Vue | Visible si |
|---|---|
| `live_dashboards` | le tableau n'a pas de groupe |
| `live_widgets` | ni le widget ni son tableau n'ont de groupe |
| `live_notes` | la note n'a pas de widget, ou son widget est dans `live_widgets` |
| `live_todo_lists` | même règle que les notes |
| `live_todos` | sa liste est dans `live_todo_lists` |

Les colonnes sont listées une par une, sans `trash_group_id` ni `trash_detached`.

**Règle pour `src/data/`**
- **Lecture** : toujours une vue.
- **Modification ou suppression** : la table, avec `AND EXISTS (SELECT 1 FROM live_… WHERE id = ?1)` pour une ligne, ou `id IN (SELECT id FROM live_…)` pour un lot. Un élément en corbeille répond `not_found`.
- **Création dans un parent** : le parent doit être visible. La clé étrangère ne suffit pas : elle accepte un parent en corbeille. Concerne `widget_create`, `note_create`, `todo_list_create`, `todo_create` et le tableau source de `dashboard_create_with_widgets`. Sinon : `constraint`, comme un parent absent. Le contrôle est une lecture de la vue dans la même transaction `BEGIN IMMEDIATE`, pas un `WHERE` dans l'insertion : celle de `todo_create` calcule un `MAX`, qui rend toujours une ligne, donc elle insérerait quand même (vérifié).
- **Seules exceptions** : `data/trash.rs` et l'écriture de l'import, qui manipulent la corbeille.
- `backup/dashboard_delete.rs` est passé sur `live_dashboards` en C1, puis a été retiré en C4 avec `widget_delete`.

**Garde** : un test Rust balaie tout `src/` hors tests, avec les exceptions nommées. Il échoue si, pour l'une des cinq tables :
- un `FROM` ou un `JOIN` vise la table, sauf `DELETE FROM` ;
- un `UPDATE` ou un `DELETE` ne contient pas `live_` dans la même instruction.

La garde est elle-même testée sur un exemple correct et un exemple fautif. Un second test met un tableau en corbeille et appelle **toutes** les commandes du §4.

### 3.3 Essai de la conception
Le 2026-12-31, un prototype jetable (base en mémoire, migrations V1 à V14, puis une V15 aux `CHECK` de date simplifiés) a vérifié le masquage, la restauration, le changement d'identifiant (§5.2) et l'effacement ; `foreign_key_check` et `integrity_check` sont propres. Recherche des tâches en retard parmi 20 000 : 21 ms par la vue, contre 3 ms sur la table. Acceptable ; à remesurer en C1.

Lecture du code : à la restauration, `validate.rs` compare le schéma à celui des migrations du binaire, vues comprises. Des vues créées par V15 sont donc attendues, et une archive qui les modifie est refusée.

### 3.4 Préparé pour le lot 5
Une migration ultérieure ajoutera `trash_group_id` à `todos` et recréera la seule vue `live_todos`. `trash_groups` ne sera pas reconstruite.

Reconstruire une des cinq tables filtrées (`DROP` puis `RENAME`) échoue tant que les vues existent : les supprimer d'abord, puis les recréer (vérifié à la revue de C1).

## 4. Écrans et fonctions concernés

Un élément en corbeille disparaît de chaque ligne ci-dessous. « Filtré par » indique la vue qui s'en charge ; aucun de ces écrans n'ajoute de test.

| Écran ou fonction | Commandes | Filtré par |
|---|---|---|
| Tableau ouvert, grille | `dashboard_get`, `widget_list` | `live_dashboards`, `live_widgets` |
| Barre latérale, dernier tableau ouvert, premier lancement | `dashboard_list`, `dashboard_ensure_default` | `live_dashboards` |
| Nouveau tableau, widgets sans place | `dashboard_create`, `dashboard_create_with_widgets` | `live_dashboards`, `live_widgets` (limites, source) |
| Renommer, changer l'icône ou le thème d'un tableau | `dashboard_update`, `dashboard_update_theme` | `live_dashboards` |
| Ajout, configuration et disposition d'un widget | `widget_create`, `widget_update_config`, `widget_update_layout` | `live_dashboards`, `live_widgets` |
| Recherche : notes | `note_search` | `live_notes` |
| Recherche : tâches | `todo_search` | `live_todos`, `live_todo_lists` |
| Recherche : aller à un résultat | `widget_get` | `live_widgets` |
| Ctrl+K : trouver un widget Recherche | `widget_find_first_of_type` | `live_widgets`, `live_dashboards` |
| Calendrier : tâches datées, en retard, répétées | `todo_due`, `todo_overdue`, `todo_repeating_due` | `live_todos` |
| Widget Tâches et sa fiche | `todo_list_for_widget`, `todo_list_items`, `todo_list_create`, écritures `todo_*` | `live_todo_lists`, `live_todos` |
| Widget Notes | `note_for_widget`, `note_create`, `note_update`, `note_delete` | `live_notes` |
| Export de configuration | `dashboard_list`, `widget_list` | `live_dashboards`, `live_widgets` |
| Aperçu d'un import (nombre d'éléments remplacés) | `dashboard_list`, `widget_list` | `live_dashboards`, `live_widgets` |

**À venir, avec la même règle** : compteurs d'en-tête (lot 3), accueil et tuiles (lot 7), palette Ctrl+K (lot 8).

**La corbeille reste visible ici** : Réglages › Corbeille, et les sauvegardes complètes, qui copient toute la base.

**Vérifié, non concerné**
- Rappels, notifications, sonnerie et minuteurs : tables sans lien avec un widget.
- Habitudes, objectifs, raccourcis, applications, ressources, y compris leurs résultats de recherche et leurs événements du Calendrier : données communes.
- Flux RSS, météo, statut des services : ils n'interrogent le réseau que depuis un widget affiché.

## 5. Comportement côté Rust

### 5.1 Commandes

| Commande | Effet |
|---|---|
| `trash_widget { groupId, id }` | crée le groupe et marque le widget |
| `trash_dashboard { groupId, id }` | idem ; `last_dashboard` si c'est le dernier visible |
| `trash_list {}` | groupes, du plus récent au plus ancien, avec leur contenu |
| `trash_restore { groupId, placements, layout, newDashboard }` | tout ou rien, en une transaction |
| `trash_purge { groupIds }` | effacement définitif des groupes nommés, après l'archive (T-Q2) |

- `groupId` vient du front, comme les autres identifiants créés.
- Un widget `trash_detached` sans `placement` est refusé (`conflict`) : son tableau est arbitraire. `trash_purge` ignore les groupes inconnus si l'un des autres existe. Aucun tableau visible pour un widget à rattacher : rien n'est effacé.
- `trash_widget` écrit `trash_detached = 0` explicitement (revue de C1).
- Un test compare les commandes `dashboard_*`, `widget_*`, `note_*`, `todo_*` et `trash_*` de `lib.rs` à la liste couverte par `trash_visibility_tests.rs`, pour qu'aucune ne soit oubliée (C2, revue de C1).
- `trash_widget` et `trash_dashboard` remplacent `widget_delete` et `dashboard_delete`, qui sont **retirées** avec leurs permissions. `BackupKind::PreDelete` reste, pour l'archive de `trash_purge` et les archives existantes.
- `trash_list` rend, pour chaque widget : identifiant, type, grille, identifiant, nom et visibilité du tableau d'origine (aucun si `trash_detached`), et de quoi le reconnaître (titre ou 80 premiers caractères d'une note, nombre de tâches, nombre de widgets). Texte brut, borné par Rust.
- `placements` : `{ widgetId, dashboardId, grid }[]`, calculé par le front, qui connaît les tailles et `maxInstances`. Rust vérifie que chaque widget appartient au groupe, que le tableau est visible, la forme de la grille et les limites. Un widget sans `placement` revient à sa place.
- `layout` : `{ id, grid }[]`, les positions des autres widgets des tableaux qui reçoivent quelque chose : celle affichée pour un widget placé, sous la grille pour un « sans place ». Elles sont écrites dans la même transaction que la restauration : un échec ne change rien, ni en base ni à l'écran (revue de C5).
- `trash_restore`, dans cet ordre et dans une transaction : retirer les marques et `trash_detached`, appliquer les `placements`, **puis** supprimer le groupe. Dans l'autre sens, la cascade effacerait ce qu'on restaure. Contrôle final : tout élément restauré est visible, sinon tout est annulé (`conflict`). La commande rend les tableaux et widgets restaurés. `newDashboard` a la forme de l'entrée de `dashboard_create`.
- Erreurs : `DataError` gagne `last_dashboard`. `trash_purge` rend un `BackupError`, dont `busy`.
- `trash_purge` prend le verrou des sauvegardes. Si l'archive échoue, rien n'est effacé. Il reçoit des identifiants, pas « tout » : on n'efface que ce qui était affiché.
- Toutes les écritures commencent par `ensure_writable` : rien n'est accepté quand une restauration attend le redémarrage.

**Widget supprimé, puis son tableau supprimé.** Ce sont deux groupes. Effacer celui du tableau emporterait le widget en cascade. L'effacement, manuel ou automatique, rattache donc d'abord ce widget au premier tableau visible et met `trash_detached` à 1, sauf si son propre groupe est effacé dans le même appel. À la restauration, la fenêtre de choix demande le tableau (§6.3).

### 5.2 Import de configuration
Dans la transaction existante (`BEGIN IMMEDIATE`), les `DELETE` deviennent une mise en corbeille. L'archive `pre-import` reste.

**L'ordre compte.** Marquer avant de libérer les identifiants viderait les widgets déplacés d'un tableau à l'autre.
1. Créer un groupe `import`.
2. **Libérer les identifiants déjà en corbeille.** Tout tableau ou widget qui existe mais n'est pas visible, et dont le fichier réutilise l'identifiant, en reçoit un nouveau. Il garde son groupe d'origine. Tableaux d'abord, puis widgets.
3. **Widgets visibles qui changent de type** : nouvel identifiant. Si leur tableau reste, les marquer du groupe d'import ; sinon, ils suivent leur tableau.
4. Écrire les tableaux et les widgets du fichier. Un widget déplacé quitte ainsi son ancien tableau avec ses notes et ses tâches.
5. Marquer les widgets visibles absents du fichier dont le tableau reste, puis les tableaux visibles absents du fichier.
6. Écrire les réglages.
7. Supprimer le groupe s'il est vide.
8. Contrôle final : tous les tableaux et widgets du fichier sont visibles, sinon tout est annulé.

**Comment changer un identifiant** : dans la transaction, `PRAGMA defer_foreign_keys = ON`, puis `UPDATE` de l'identifiant et de la référence dans chaque table enfant. Pas de copie de ligne : elle oublierait les colonnes ajoutées plus tard (titre et apparence au lot 3). Le réglage retombe de lui-même. La validation refuse un enfant oublié **seulement si l'ancien identifiant n'est pas repris** ; or l'import le reprend, et l'enfant se rattacherait sans erreur au nouvel élément (constaté en C3). La protection est donc la garde de T-P4 ci-dessous.

**Ce qui suit un changement d'identifiant (T-P4)**
- Notes et listes sont rattachées au nouvel identifiant du widget, et les widgets à celui du tableau. Les tâches suivent leur liste, dont l'identifiant ne change pas. Le `noteId` de la configuration du widget reste donc valable.
- Images : aujourd'hui, aucune n'appartient à un widget ou à un tableau. Toutes sont liées à un article de Ressources, que l'import ne touche pas.
- **Test de garde** : il lit les clés étrangères du schéma migré et échoue si une table qui vise `widget_instances` ou `dashboards` n'est pas traitée par le changement d'identifiant. Une future table d'images de widget ne pourra pas être oubliée.

- `ImportOutcome` gagne `trashGroupId` (ou `null`) et `trashed` : nombre de tableaux et de widgets marqués du groupe, sans compter les widgets contenus dans un tableau marqué.
- Un widget présent dans le fichier avec le même type garde ses notes et ses tâches, comme aujourd'hui.
- **Une note n'a qu'un propriétaire.** L'export contient le `noteId` du widget. Après un import, le widget importé et celui de la corbeille peuvent donc viser la même note, et s'écraser l'un l'autre une fois restaurés. Le widget Notes traite comme « note introuvable » une note dont `widgetInstanceId` n'est pas le sien (C3, avec un test). La note revient avec le widget restauré.
- Rust génère ces identifiants avec `getrandom`, déjà présent. Pas de nouvelle dépendance.

### 5.3 Effacement après 30 jours
- Au démarrage, après `on_app_ready` et l'activation de WAL, avant le planificateur. Une erreur est journalisée et ne bloque jamais le lancement.
- **Après une restauration de sauvegarde**, le délai repart. Sans cela, restaurer une vieille sauvegarde pour retrouver une note supprimée l'effacerait aussitôt.
  - Restauration appliquée à ce démarrage : le délai part de l'échange, connu en mémoire, sans dépendre du marqueur, qui peut être périmé si son écriture a échoué (revue de C2).
  - Fermer le bandeau de restauration refait d'abord le report ; s'il échoue, le marqueur reste (revue de C2).
  - Marqueur `last-restore.json` avec le résultat « appliquée » : `purge_after` devient au moins la date de cette restauration + 30 jours. Le calcul part d'une date fixe : le refaire à chaque démarrage ne repousse rien de plus, même si le bandeau de restauration n'est jamais fermé.
  - Restauration tentée à ce démarrage mais marqueur illisible : maintenant + 30 jours.
  - Si ce report échoue, aucun effacement n'a lieu.

### 5.4 Sauvegardes de sécurité et quotidiennes
- **Éviction : déjà garanti.** `retention.rs` ne nettoie que la réserve de l'archive créée. Les quotidiennes (7) et les archives de sécurité (5) sont séparées. Un test le fige.
- **Retard : à corriger.** `daily_due` saute la quotidienne si une archive complète a moins de 24 h. Il ignore déjà `pre-import` et `pre-delete`, mais pas `pre-restore`. Il doit ignorer toute la réserve de sécurité. Une sauvegarde manuelle complète continue de compter.
- `newest_full_backup` n'a que `daily_due` comme appelant : la correction se fait dans son filtre, et son test qui attend `pre-restore` change.

## 6. Interface

### 6.1 Supprimer
- L'icône corbeille de l'en-tête devient un bouton « ⋯ » (« Menu de <widget> »), avec le menu du patron existant : flèches, Échap, retour du focus.
- **Avant la mise en corbeille, les saisies en attente sont enregistrées** (`PendingWrites.flushAll()`). Sinon, les derniers mots tapés dans une note manqueraient à la restauration. La carte est figée (`inert`) pendant l'opération, pour ne perdre aucune frappe. Si l'enregistrement échoue, la suppression continue comme aujourd'hui.
- La position **affichée** du widget est enregistrée si elle diffère de celle en base, sinon « Annuler » le remettrait ailleurs.
- Tableau : même action depuis le menu de la barre latérale. L'ordre actuel est conservé : passer au voisin si le tableau est ouvert, prendre le verrou `delete`, enregistrer les saisies, supprimer, relire la liste. En cas d'échec, on reste sur le voisin avec un message. `trash_purge` prend le même verrou. La fenêtre de confirmation, la case « Je comprends… » et `removeConfirmKey` disparaissent.
- Le focus va au bouton d'ajout de widget, ou au tableau voisin.

### 6.2 Bandeau d'annulation
- Un seul composant, dans le cadre général de l'application : il survit au changement de page. Il flotte en bas de la colonne de contenu ; le haut est réservé à la barre du son du lot 2.
- « Widget « Notes » supprimé » ou « Tableau « Pro » supprimé » (pas d'accord à gérer), « Annuler » et un bouton « Fermer », pendant 10 secondes. Le compte s'arrête tant que le bandeau a le focus **ou** la souris.
- Il ne prend jamais le focus. Il est annoncé par `role="status"`, avec la mention de Ctrl+Z.
- Ctrl+Z est ignoré dans un champ de texte (l'annulation du texte garde la priorité), dans une fenêtre modale et quand l'application est figée.
- « Annuler » remet l'élément et y place le focus. Pour un tableau, il le rouvre.
- Après un import, la page se recharge : l'identifiant du groupe passe par `sessionStorage`, lu une fois puis effacé.
- Échec de l'annulation : le bandeau reste jusqu'à « Fermer », avec un message et un lien vers la corbeille.
- Échec de la suppression d'un tableau : affiché dans le même bandeau jusqu'à « Fermer », sans effacer une annulation encore proposée (T-D5). Pour un widget, le message est dans sa carte.

### 6.3 Restaurer
1. L'ancienne place est libre : le widget y revient.
2. Sinon, première zone libre du même tableau (`nextFreePosition`, qui peut réduire le widget jusqu'à sa taille minimale).
3. Sinon, une fenêtre demande le tableau : ceux qui ont la place, et « Nouveau tableau ». Même fenêtre si le tableau d'origine est en corbeille ou n'existe plus, ou si `maxInstances` est atteint (Recherche et Pomodoro). Elle ne propose que les tableaux qui ont la place et respectent `maxInstances`.

**« Annuler » depuis le bandeau** (Marius, 2026-12-31) ne demande jamais de tableau par manque de place :
- Un widget qui était « sans place » à la suppression, et que l'application a affiché d'elle-même à l'endroit libéré, **rend la place** et redevient « sans place ». Il est reconnu par le rectangle que l'affichage automatique lui a donné, même si une autre modification l'a enregistré entre-temps.
- Un widget que l'utilisateur a placé là entre-temps **y reste**. Le widget restauré prend la première zone libre, sinon il revient « sans place ».
- « Sans place » s'enregistre juste sous la grille (`y = 8`). La position est donc hors grille. Pour qu'il ne prenne jamais la place d'un widget affiché, les positions affichées du tableau sont enregistrées en même temps (revue de C5). À la suppression aussi, les « sans place » passent après les widgets visibles.
- La fenêtre de choix s'ouvre seulement si le tableau d'origine n'est plus visible ou si `maxInstances` est atteint.

- Un groupe qui contient plusieurs widgets d'un type limité à un par tableau, sans retour possible chez eux, n'est pas restauré et reste intact dans la corbeille. Le message ne conseille jamais une suppression définitive, ni de supprimer un élément du groupe. Il propose seulement de retirer un widget affiché, qui ira dans la corbeille, ou « Nouveau tableau » si cela règle le problème (Marius, 2026-12-31).
- Un tableau revient avec ses widgets, à son rang.
- Un groupe d'import se restaure d'un coup. La fenêtre n'est posée qu'une fois, pour tous les widgets sans place ; ceux qui ne tiennent toujours pas suivent le mécanisme existant des widgets sans place.
- `DashboardStore` gagne une méthode pour réinsérer les widgets rendus par `trash_restore` dans le tableau ouvert.
- Restaurer notifie `CalendarChanges` et relit la liste des tableaux.

**Limites connues** (seconde revue de C5, 2026-12-31) :

- Un groupe qui contient deux widgets d'un type limité à un par tableau **et** un widget d'un autre tableau, lui-même effacé définitivement, ne peut pas être restauré : aucun tableau unique ne convient. Il reste en corbeille jusqu'à son effacement après 30 jours. Correctif décidé (Marius, 2027-01-01) : demander un tableau pour chaque widget en trop. Lot séparé, obligatoire avant la première utilisation réelle (`ROADMAP.md`).
- Si le tableau affiché change, si l'application se ferme ou si l'écriture échoue pendant une suppression, un widget voisin peut passer « sans place ». Rien n'est perdu. Piste : donner aussi un `layout` à `trash_widget`.
- Un widget déplacé puis remis par l'utilisateur exactement à la place choisie par l'affichage automatique est traité comme placé automatiquement : il peut repasser « sans place ».

### 6.4 Réglages › Corbeille
- Section `#trash`, placée après Configuration en attendant le lot 11.
- Une ligne par groupe : icône, nom, contenu, tableau d'origine, « Supprimé le … », « Effacé dans N jours ». Actions : « Restaurer », « Supprimer définitivement ».
- « Vider la corbeille » en haut. Seules ces deux suppressions demandent confirmation, focus initial sur « Annuler ».
- État vide : « La corbeille est vide. »

## 7. Sécurité
- **Mieux qu'avant** : un script injecté ne peut plus détruire un widget sans archive, ni des tableaux par un import forgé.
- **Reste possible** : appeler `trash_purge`. L'archive `pre-delete` limite le dégât, avec la même faiblesse qu'aujourd'hui (rotation de 5 archives, `SECURITY-NOTES.md`, point e).
- Un élément « supprimé » reste lisible dans la base jusqu'à 30 jours, et plus longtemps dans les sauvegardes. À écrire dans l'aide de la section.
- Aucune nouvelle capacité Tauri : cinq permissions `allow-trash-*`, deux retirées. `capability_tests.rs` est à mettre à jour.

## 8. Critères d'acceptation
- **CA-1** Taper dans une note, la supprimer aussitôt, « Annuler » : texte, titre, position, taille et configuration identiques.
- **CA-2** Même résultat depuis la corbeille, après un redémarrage.
- **CA-3** Un rappel arrive quand même à son heure après la suppression du widget Rappels, et après celle de son tableau. Test : `tick_tests.rs`, `a_reminder_still_fires_after_its_widget_then_its_dashboard_are_trashed`. Le son joué par l'application pour tous les rappels vient avec le lot 2.
- **CA-4** Aucun élément en corbeille dans les lignes du §4 ; la garde du §3.2 échoue si on ajoute une lecture directe.
- **CA-5** Une écriture ou une création dans un parent en corbeille est refusée.
- **CA-6** Une sauvegarde complète restaurée contient la même corbeille.
- **CA-7** Archive sans images : la corbeille est restaurée. Archive tronquée ou schéma modifié (vue comprise) : refusée, données actuelles intactes.
- **CA-8** Sauvegarde de plus de 30 jours restaurée : la corbeille n'est pas effacée au démarrage. Un second démarrage sans fermer le bandeau de restauration ne repousse pas le délai une deuxième fois.
- **CA-9** Import qui retire un tableau, retire un widget, change un type et réutilise un identifiant de la corbeille : un seul groupe, tout se restaure avec ses notes et tâches.
- **CA-10** Import interrompu par une erreur : ni import, ni groupe.
- **CA-11** Tableau plein, tableau d'origine supprimé, second Pomodoro : la fenêtre de choix apparaît.
- **CA-12** Le dernier tableau visible ne se supprime pas, même si d'autres sont en corbeille.
- **CA-13** Effacer un tableau ne supprime pas un widget mis en corbeille séparément.
- **CA-14** À 30 jours moins une milliseconde, un élément reste ; à 30 jours, il est effacé.
- **CA-16** Après 6 imports et 6 effacements définitifs, les 7 quotidiennes sont intactes. Une archive `pre-restore` récente n'empêche pas la quotidienne du jour.
- **CA-17** Archive `pre-import` impossible à écrire : l'import n'a pas lieu et rien ne change.
- **CA-18** Widget Notes, widget Tâches et tableau en corbeille dont l'import réutilise les identifiants : après restauration, notes, listes et tâches sont identiques, et les éléments importés sont intacts. La garde de T-P4 échoue si on ajoute une table enfant non traitée.
- **CA-19** Les réglages de chaque widget s'ouvrent comme avant le lot 1. Prouvé par les tests des widgets (`apps/web/src/app/widgets/`) :
  - Applications : `apps.component.spec.ts`, « opens its settings from the cog » (ajouté en C5)
  - Calendrier : `calendar-sources.spec.ts`, « toggles the panel with the filter button and links it with aria-controls »
  - Météo : `weather.component.spec.ts`, « 7f. Escape closes the panel from any control and returns the focus »
  - Objectifs : `goals.component.spec.ts`, « display panel › opens from the bar and gives the focus back on close »
  - Pomodoro : `pomodoro.component.spec.ts`, « opens a panel with the four values and focuses the first field »
  - Raccourcis : `shortcuts.component.spec.ts`, « adds a valid shortcut »
  - RSS : `rss.component.spec.ts`, « 17. closing the panel returns the focus to the settings button »
  - Statut des services : `service-status.component.spec.ts`, « opens the panel and gives the focus back to the button on Escape »
  - Les autres widgets n'ont pas de panneau de réglages.
- **CA-20** Import qui déplace un widget d'un tableau supprimé vers un tableau gardé : il garde ses notes et ses tâches. Widget qui change de type : aucun doublon visible. Identifiants réutilisés d'un tableau en corbeille et de ses widgets, ou d'un widget d'un groupe dans un tableau d'un autre groupe : tout se restaure.
- **CA-21** Exporter, supprimer un widget Notes, importer, restaurer : un seul widget affiche la note.
- **CA-22** Widget dont le tableau d'origine a été effacé : la corbeille n'affiche pas de faux tableau d'origine et la fenêtre de choix apparaît.
- **CA-23** Limites de 100, 200 et 1 000 dépassées à la restauration : refus clair, rien ne change. Plus de 500 éléments en corbeille : supprimer, importer et vider marchent toujours.
- **CA-24** Archive impossible ou verrou de sauvegarde pris pendant un effacement définitif : rien n'est effacé.
- **CA-25** Ctrl+Z dans un champ de texte annule la frappe, pas la suppression.
- **CA-26** Tableau plein, « Annuler » : (a) widget affiché automatiquement à la place libérée, que sa position enregistrée soit ailleurs, exactement là, ou enregistrée entre-temps par une autre modification : il redevient « sans place » et le widget restauré retrouve sa place ; (b) widget placé là par l'utilisateur : il y reste, le widget restauré va dans la première zone libre ; (c) même cas sans zone libre : le widget restauré revient « sans place ». Dans tous les cas, aucun widget ne disparaît, aucun chevauchement, et le résultat est le même après rechargement. Une annulation qui échoue ne change rien, et un second essai donne le même résultat.
- **CA-15** Tout se fait au clavier ; le bandeau ne se ferme pas tant qu'il a le focus.

## 9. Lots

| Lot | Contenu | Modèle |
|---|---|---|
| **C1** | V15, vues, lectures et écritures de `src/data/`, `dashboard_delete` sur les vues, gardes. Aucun changement visible | S, revue O (texte de V15 figé à la revue) |
| **C2** | Commandes `trash_*`, effacement au démarrage, archive avant effacement, `daily_due` (§5.4) | S, revue O |
| **C3** | Import vers la corbeille, changement d'identifiant, propriétaire de la note | S, revue O |
| **C4** | Menu « ⋯ », suppression sans confirmation, bandeau, Ctrl+Z, retour à la place ou à la première zone libre, retrait de `widget_delete` et `dashboard_delete` | S, revue O (permissions) |
| **C5** | Réglages › Corbeille, fenêtre de choix du tableau, bandeau et textes de l'import | S, revue O de fin de lot |

- C1 puis C2 puis C3 ; C4 après C2 ; C5 après C3 et C4. Chaque sous-lot peut être fusionné seul : avant C5, un élément supprimé n'est plus récupérable après la fin du bandeau, ce qui est sans conséquence tant que l'application n'est pas utilisée.
- Le bandeau et la fenêtre de choix sont chargés à la demande, pour tenir la limite de 2 kB du bundle initial.
- Vérifications de `CLAUDE.md` à chaque lot, puis la liste « À vérifier avant de clore un lot » de `redesign.md`.

**Tests existants à adapter**
- C1 : `backup/sqlite.rs` (version 14), `backup/rows_tests.rs` (nombre de tables, ligne valide et cas forgé pour `trash_groups`), `backup/config_transfer_tests.rs` (insertion sans liste de colonnes), `data/migrations.spec.ts`, `checksums.json`, `db.rs`.
- C2 et C4 : `build.rs`, les deux listes de commandes de `lib.rs`, `capability_tests.rs`.

**Textes à revoir** : import et suppression dans `fr.json`, « Avant suppression d'un tableau » dans `backup/restore_consent.rs`, suppressions décrites dans `SECURITY-NOTES.md`.

## 10. Vérifications manuelles (Marius)
En mode dev, avec des données d'essai.
- **M-C-1** CA-1 et CA-2 sur une note.
- **M-C-2** CA-3 avec un rappel à deux minutes. Reporté au lot 2 (M-R-10 de `reliable-reminders.md`) : les notifications Windows de Marius sont coupées et le resteront, et un rappel ordinaire ne sonne pas encore dans l'application.
- **M-C-3** Supprimer un tableau, l'annuler par Ctrl+Z, puis le restaurer depuis la corbeille.
- **M-C-4** Exporter, modifier les tableaux, importer, récupérer les éléments remplacés.
- **M-C-5** Remplir un tableau, puis restaurer un widget qui n'y tient plus.
