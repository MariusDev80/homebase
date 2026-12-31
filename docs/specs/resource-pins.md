# Spec : épingler des ressources

- **Statut** : acceptée (demande de Marius du 2026-12-30) ; complète `docs/specs/resources.md`
- **Lots** : P1 (Rust, migration V14), P2 (front), reliés par le contrat du §2

## 1. Décisions

- **P-D1** Une ressource s'épingle **dans la vue affichée** : « Tous », « Sans catégorie » ou une catégorie. Les épingles des vues sont indépendantes : épinglée dans une catégorie, elle ne l'est pas dans « Tous ».
- **P-D2** Les ressources épinglées sont en tête de la liste, la dernière épinglée en premier ; les autres gardent leur ordre. Les filtres (tag, recherche) s'appliquent aussi aux épinglées.
- **P-D3** Épingler ne change ni le contenu ni la date de modification.
- **P-D4** 20 épingles au plus par vue. Seules comptent les épingles des ressources que la vue contient.
- **P-D5** Si la ressource change de catégorie, elle garde ses épingles dans « Tous » et dans les catégories qui la contiennent encore ; les autres sont supprimées.
- **P-D6** Supprimer une ressource ou une catégorie supprime ses épingles.
- **P-D7** Déplacer une catégorie ne supprime aucune épingle : celles d'une vue qui ne contient plus la ressource sont ignorées, et reprennent effet si la catégorie revient.

## 2. Contrat

### 2.1 Migration `V14__resource_pins.sql` (texte figé, hors commentaire d'en-tête)
```sql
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
```
Clé naturelle et pas d'`updated_at` : une épingle se crée et se supprime, elle ne se modifie pas (comme `resource_article_tags`).

### 2.2 Commande et DTO
- `resource_article_pin { id, view, pinned }` rend le `ResourceArticleSummaryDto` à jour. `view` : `all`, `none` ou l'identifiant d'une catégorie. Idempotente : épingler de nouveau garde la date ; désépingler une épingle absente ne fait rien. Désépingler ne vérifie que la forme de `view`, pour qu'une épingle ignorée (P-D7) reste supprimable.
- Erreurs : `not_found` (ressource absente) ; `invalid_input`, champ `view` (valeur mal formée, catégorie absente, ou vue qui ne contient pas la ressource, lors d'un épinglage) ; `limit_reached` (21e épingle de la vue), sous le nom d'erreur existant.
- `ResourceArticleSummaryDto` gagne `pins: { view: string; pinnedAt: string }[]`, trié par `pinnedAt` décroissant puis `view`. `ResourceArticleDto` ne change pas.
- Front : `ResourcePin`, `ResourceArticleSummary.pins`, `ResourceRepository.setPinned(id, view, pinned)`, `ResourceStore.setPinned(...)`, `RESOURCE_LIMITS.maxPinsPerView = 20`.

## 3. Interface (P2)

- Chaque ligne de la liste a un bouton icône `pi pi-thumbtack` à droite : « Épingler <titre> dans <vue> », ou « Désépingler <titre> de <vue> », avec `aria-pressed`. Icône en accent quand la ressource est épinglée.
- Une ligne épinglée porte aussi le texte « Épinglé » : la couleur n'est jamais seule.
- Le focus reste sur le bouton de la même ressource quand la ligne se déplace. Le résultat est annoncé.
- Échec ou limite atteinte : message au-dessus de la liste.
- Le changement de date de modification et l'index de recherche ne sont pas touchés : une épingle n'annonce pas de changement sur `ResourceChanges`.

## 4. Critères d'acceptation

- CA-P1 : épinglée dans une catégorie, la ressource n'est en tête que dans cette vue, y compris si elle vient d'une sous-catégorie.
- CA-P2 : l'ordre et les épingles tiennent après redémarrage et après restauration d'une sauvegarde.
- CA-P3 : modifier une ressource épinglée garde ses épingles ; changer sa catégorie applique P-D5 ; supprimer une catégorie applique P-D6.
- CA-P4 : la 21e épingle d'une vue est refusée avec un message clair.
- CA-P5 : archive V13 restaurée et migrée sans erreur.

## 5. Vérifications manuelles (Marius)

- M-P1 : épingler deux ressources dans « Tous », puis une autre dans une catégorie : chaque vue a ses propres épinglées en tête.
- M-P2 : désépingler, puis changer la catégorie d'une ressource épinglée.
- M-P3 : redémarrer : les épingles sont toujours là.
