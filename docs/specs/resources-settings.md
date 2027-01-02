# Ressources et Réglages (refonte, lot 11)

Statut : proposée le 2027-01-02, relue contre le code et corrigée le même jour, validée par Marius le 2027-01-02 avec ses précisions (§10). Exigences : `redesign.md`, « Lot 11 » et « Règles communes ». Aucune migration, aucun changement Rust, aucune permission. Chemins relatifs à `apps/web/src/app/`.

## 1. Constats

**Réglages** (`features/settings/`)

- `settings.page.ts` 43-163 : dix blocs empilés, tous créés à l'ouverture. Thème, Fuseau horaire et Système sont écrits dans la page, les sept autres sont des composants.
- `settings.page.ts` 194-197 : chaque fragment passe par `getElementById(...).scrollIntoView()`. Ni focus, ni surlignage. `flash-class.ts` ne sert qu'aux couleurs des messages.
- Le routeur ignore un clic vers l'adresse déjà ouverte (`provideRouter(routes)` sans option, `app.config.ts` 24) : le fragment n'est pas réémis, le second clic ne fait rien. `inject-article-trail.ts` 16 écoute déjà `NavigationSkipped` pour cette raison.
- Liens relevés : `backups` (`core/backup/backup-alert` 42, 54), `sound` (`core/sound/sound-bar` 207, 222), `trash` (`core/trash/undo-banner` 110), `network-access` (RSS, Services), `apps` (Applications, dont un avec `?app=<uuid>`), et `/settings` sans fragment (barre latérale). Aucun fragment construit dynamiquement, aucun lien venant de Rust.
- `?app=` est lu par `app-launcher-settings` 348-375 : il donne le focus à la ligne une fois la liste chargée. Cela échouerait dans un bloc encore masqué.
- Les composants ne gardent leur état qu'en mémoire : les détruire perdrait le formulaire d'accès réseau, le renommage d'une application, l'aperçu d'un import et le résultat d'une opération en cours.
- `appUnlockedGuard` refuse de quitter la page pendant une restauration, un import ou un effacement. Il ne joue pas quand seul le fragment change.

**Données incluses** (vérifié dans le code)

- Sauvegarde : base entière et dossier `images/` (`backup/archive.rs`). Sans les images avant une mise à jour, un import ou une suppression définitive (`backup/names.rs` 61-67). « Lancer au démarrage de Windows » est dans le registre de Windows (`lib.rs` 332), donc hors sauvegarde.
- Configuration : tableaux (nom, ordre, icône, thème), widgets (type, place, réglages) et table `settings` (`core/backup/config-transfer.ts` 124-147), donc `ui.theme`, `time.zone` et `net.probe-interval-minutes`. Exclus : `dashboard.last`, `sound.muted`, `sound.volume`, et toutes les autres tables. L'intervalle des flux RSS est dans `net_settings`, donc exclu.

**Ressources** (`features/resources/`)

- `article.page.html` 132 : l'article occupe toute la largeur, en 14 px.
- `markdown-renderer.ts` 98-101 : `#` devient `h2`, `##` devient `h3`. Aucun titre n'a d'identifiant, l'assainissement les retire.
- Les liens d'un article n'ont pas d'adresse : ils sont activés par `markdown-view.component.ts` 136-151.
- `article-editor.page.html` 252-471 : déjà des onglets. Le texte reste dans la page (`hidden`), l'aperçu n'est créé que dans son onglet.
- `images/article-images.ts` 47-66 : chaque nouveau rendu relit toutes les images. Sans gravité aujourd'hui, visible si l'aperçu suit la frappe.

## 2. Décisions

- **D1 Sept sections** (Q1) : Son a la sienne, juste après Apparence ; Fuseau horaire va dans Système. `redesign.md` est modifié ; `reliable-reminders.md` 494, qui annonçait Son dans Système, ne vaut plus sur ce point.
- **D2 Les sections sont cachées (`hidden`), jamais détruites.** Tout est créé à l'ouverture, comme aujourd'hui : saisies, opérations et messages survivent, sans requête en plus à l'ouverture. Les listes de Données sont relues quand on y revient (§5). Détruire obligerait à sauver l'état de sept composants, dont deux intouchables.
- **D3 L'adresse porte la section.** Le sommaire est fait de vrais liens `/settings#…`. « Précédent » revient donc à la section d'avant.
- **D4 On mesure la fenêtre** (`@media`, `matchMedia`), barre latérale de 56 px comprise. Pas de `@container` sur ces pages : il peut changer le repère des fenêtres de dialogue en `position: fixed` (celle de la restauration est rendue dans son bloc).
- **D5 Le sommaire d'un article garde des références aux titres**, sans identifiant ni fragment. Rien à assouplir dans l'assainissement, pas de collision d'ancres, et le routeur n'intervient pas.
- **D6 « Nouvel article » et « Créer une sauvegarde » deviennent des boutons ordinaires** (Q2). `DESIGN.md` §3 les donnait comme exceptions en attente de ce lot, `tint-contrast.md` 189-190 comme « à décider » ici. Les validations de formulaire restent vertes.
- **D7 Les cartes de ces pages gardent 48 et 16 px** (en-tête, marges) : c'est la règle « page » de `widget-cards.md` §10.

## 3. Avant / après

| Réglage | Ancre | Aujourd'hui | Nouvelle section |
|---|---|---|---|
| Thème (Système, Clair, Sombre) | aucune | Thème | **Apparence** |
| Son : sourdine, volume, essai | `sound` | Son | **Son** |
| Sauvegardes : créer, restaurer, exporter, dossier, liste | `backups` | Sauvegardes | **Données** (1er bloc) |
| Configuration : exporter, importer | `configuration` | Configuration | **Données** (2e) |
| Corbeille : restaurer, effacer, vider | `trash` | Corbeille | **Données** (3e) |
| Accès autorisés ; intervalles des flux et des services | `network-access` | Accès réseau | **Accès réseau** |
| Programmes autorisés | `apps` | Applications | **Applications** |
| Liens des ressources (choix mémorisés) | `resource-links` | Liens des ressources | **Liens** |
| Fuseau horaire | aucune | Fuseau horaire | **Système** (1er) |
| Lancer au démarrage de Windows ; notification de test (développement) | aucune | Système | **Système** (2e, bloc renommé « Démarrage ») |

## 4. Ancres

| Fragment | Section | Bloc visé |
|---|---|---|
| `backups`, `configuration`, `trash` | Données | le bloc du même nom |
| `sound`, `network-access`, `apps`, `resource-links` | la section du même nom | son bloc unique |
| `appearance`, `data`, `system` (nouveaux, pour le sommaire) | la section du même nom | aucun : haut de la page |
| absent, ou inconnu | Apparence | aucun : haut de la page, sans erreur ni redirection |

## 5. Sous-lot S1 : Réglages

**`settings-sections.ts`** (nouveau, sans Angular) : liste ordonnée des sections et résolution.

```ts
export type SettingsSectionId =
  'appearance' | 'sound' | 'data' | 'network-access' | 'apps' | 'resource-links' | 'system';
/** block: id of the target card, null for the top of the page. */
export interface SettingsTarget { readonly section: SettingsSectionId; readonly block: string | null }
export const SETTINGS_SECTIONS: readonly { readonly id: SettingsSectionId; readonly icon: string }[];
export function resolveSettingsTarget(fragment: string | null): SettingsTarget;
```

La table est une `Map`. Un fragment inconnu (`constructor` compris) n'atteint jamais le DOM. Icônes, dans l'ordre du type : `pi-palette`, `pi-volume-up`, `pi-database`, `pi-globe`, `pi-desktop`, `pi-link`, `pi-cog`.

**Mise en page**

- À partir de **900 px** de fenêtre : grille `200px` + contenu (768 px au plus), écart de 24 px. Le sommaire est un `<nav aria-label="Sections des réglages">`, collant en haut de la zone qui défile (avec `self-start` : étiré sur toute la hauteur de la grille, il ne collerait pas).
- En dessous, donc à 800 px : une liste déroulante `.field`, avec son libellé visible « Section », sous le titre de la page, non collante. À 900 px le contenu garde environ 580 px ; plus bas, il serait trop étroit pour les formulaires.
- Les deux existent dans la page, l'un est en `display: none`. Le choix se fait en CSS.
- Liens du sommaire : 32 px de haut, icône et texte ; section ouverte : `aria-current="true"`, fond `bg-accent-subtle`, graisse 600.
- Chaque section est un `<div [hidden]>` qui contient ses blocs, sans `id` : quatre noms de section sont déjà des `id` de blocs. Pas de titre de section en plus : les blocs gardent leur `h2`. Marge haute du premier bloc : retirer `mt-4` de Fuseau horaire ; pour Son, Accès réseau, Applications et Liens, mettre `-mt-4` sur le `<div>` de la section, car les styles de la page n'atteignent pas l'intérieur d'un composant enfant.

**Arrivée sur une adresse.** Une seule fonction, appelée pour le fragment courant, à chaque changement, et à chaque `NavigationSkipped` (même adresse) :

1. Noter où est le focus (le navigateur le retire d'un élément qu'on cache), puis ouvrir la section, avant le premier rendu quand la page s'ouvre (nécessaire à `?app=`).
2. Par `afterNextRender`, et non le `setTimeout` actuel, qui pourrait passer après le focus de `?app=` : amener le bloc en haut (`scrollIntoView`, sans animation). `<main>` va tout en haut s'il n'y a pas de bloc, ou si le bloc est seul dans sa section : sinon le titre et la liste déroulante sortiraient de l'écran.
3. Focus : s'il est dans le sommaire ou la liste déroulante, il y reste. Sinon il va au `h2` du bloc (la page lui ajoute `tabindex="-1"` s'il manque), sans défilement. Sans bloc, il ne bouge pas, sauf s'il était dans la section qu'on cache : il va alors au `h1` (`tabindex="-1"`).
4. Pour `configuration` et `trash`, la liste des sauvegardes peut arriver après et pousser le bloc : refaire l'étape 2 une fois, au rendu qui suit la fin de la lecture des sauvegardes (`load()` à l'ouverture, `refresh()` au retour), si la cible est la même et si son `h2` a encore le focus. Dernier bloc, `trash` ne monte que si le contenu en dessous le permet : il doit être visible, pas forcément tout en haut.

**Section cachée.** `hidden` donne `display: none` : rien n'y est atteint par Tab ni lu par le lecteur d'écran. Aucune classe d'affichage (`flex`, `grid`) sur ce `<div>`, elle pourrait l'annuler.

**Retour dans Données.** Quand Données s'ouvre alors que la page était déjà affichée sur une autre section, la page relit les deux listes ; pas à l'ouverture de la page (les composants le font), ni d'un bloc de Données à l'autre, ni pendant un verrou (`AppLock`).

- Sauvegardes : `BackupStatusStore.refresh()`, publique.
- Corbeille : `viewChild(TrashSettingsComponent)`, puis `trash['load']()`. `load` est `protected` ; cette écriture est permise et vérifiée par TypeScript, et évite de modifier le composant. Un commentaire le dit. Une lecture plus ancienne n'écrase jamais une plus récente (`reading`, `sequence`).
- Saisies, messages et fenêtres ouvertes ne changent pas.

**Cas limites**

- Clic répété sur un même lien : on revient au bloc. Clic sur la section déjà ouverte : haut de la page.
- Choix dans la liste déroulante : `replaceUrl: true`, car les flèches du clavier changent la valeur à chaque appui et rempliraient l'historique.
- Les liens du sommaire ne gardent pas `?app=`. Avec `?app=`, le composant déplace ensuite lui-même le focus sur la ligne, une seule fois par ouverture de la page : ne pas y toucher. Si « Précédent » y revient, l'étape 3 s'applique seule.
- Opération en cours puis changement de section : elle continue, son résultat attend dans son bloc. Un bloc masqué ne peut pas prendre le focus.
- Restauration, import ou effacement : `<main>` est inerte, le sommaire aussi. « Précédent » peut changer la section derrière le voile, sans interrompre l'opération.
- Fenêtre de dialogue au repos et « Précédent » : celle de la restauration se cache avec sa section et revient avec elle ; celle de la corbeille reste affichée. Rien n'est lancé sans clic.
- Lecteur d'écran : une zone `role="status"` masquée annonce « Section Données affichée » à chaque changement, mais pas à l'ouverture de la page.
- Pas de surlignage : le défilement et le focus suffisent, et il n'en existe pas aujourd'hui.

**« Données ».** En tête de section, une liste `<dl>` hors carte (nom en 600, texte en `text-fg-muted`) donne une ligne par bloc. Les textes propres aux trois composants restent tels quels. Textes exacts, sous `settings.data` :

- **Sauvegardes** : « Tout ce que Homebase enregistre, corbeille comprise, avec les images des articles. Seules les sauvegardes faites avant une mise à jour, un import ou une suppression définitive sont sans images. »
- **Configuration** : « Les tableaux de bord, la place et les réglages des widgets, le thème, le fuseau horaire et l'intervalle de vérification des services. Pas le contenu (notes, tâches, raccourcis, rappels, habitudes, objectifs, minuteurs, articles, images), ni les accès réseau, les applications, les liens mémorisés, le son et la corbeille. »
- **Corbeille** : « Les widgets et les tableaux supprimés ou remplacés par un import, avec leurs notes et leurs tâches, pendant 30 jours. Une tâche, un rappel ou un article supprimé n'y va pas. »

**Autres textes** : `settings.sections.*` (Apparence, Son, Données, Accès réseau, Applications, Liens, Système), `settings.sectionsLabel`, `settings.sectionSelect`, `settings.sectionShown`. `settings.system.label` devient « Démarrage » (Q2). Deux messages changent de chemin : `backup.errors.invalid_time_zone` (« vérifiez Réglages › Système › Fuseau horaire ») et `resources.links.limitReached` (« dans Réglages › Liens »).

**Fichiers** : créer `settings-sections.ts` et sa spec ; modifier `settings.page.ts` et sa spec, `backup-settings.component.ts` (retirer `btn-primary`, ligne 116) ; `core/i18n/fr.json`, `docs/DESIGN.md`, `docs/ROADMAP.md` par clé ou par ligne.

**Critères d'acceptation**

- CA-1 Chaque ligne du tableau §3 est dans la section prévue, et une seule section n'est pas `hidden` ; les autres sont en `display: none`.
- CA-2 Chaque fragment du tableau §4 ouvre sa section et le focus va au bon bloc ; `scrollIntoView` aussi pour ceux de Données, sinon `<main>` est en haut. Absent, inconnu et `constructor` ouvrent Apparence.
- CA-3 Page déjà ouverte : un autre fragment change de section ; un second clic sur le même lien ramène au bloc ; « Précédent » revient à la section d'avant.
- CA-4 Depuis le sommaire ou la liste, le focus ne bouge pas.
- CA-5 `/settings?app=<id>#apps` donne le focus à « Vérifier et autoriser » de la bonne ligne, ou à la ligne si le bouton n'y est pas.
- CA-6 Un formulaire d'accès réseau rempli et un aperçu d'import survivent à un aller-retour. Revenir dans Données relit une fois les sauvegardes et une fois la corbeille ; rien n'est relu en plus à l'ouverture, entre deux blocs de Données ou sous verrou.
- CA-7 Quand la liste des sauvegardes arrive après l'ouverture, `scrollIntoView` est rappelé une fois sur `#trash` ; pas si le focus a quitté son `h2`.
- CA-8 Les trois textes de « Données » sont affichés. Le bouton « Créer une sauvegarde » n'a pas `btn-primary`.
- CA-9 `config-transfer-settings`, `trash-settings`, `widgets/` et `core/` (hors `fr.json`) n'ont aucun changement.

**Tests** (depuis `apps/web`) : `npx ng test --no-watch --include=src/app/features/settings`, puis, depuis la racine, `npm run test:affected -- --run`, `npm run lint` et `npm run format:check`. Les navigations se testent avec `RouterTestingHarness` sur la vraie route.

## 6. Sous-lot S2 : Ressources

**Mise en page d'un article** (amendée le 2027-01-02 après l'essai de Marius ; page de lecture **et** aperçu de l'éditeur)

- Un seul bord gauche, à 32 px du bord de la carte : titres, texte, listes, citations, code, tableaux et images. Rien n'est centré dans la carte. Marge de 32 px à droite aussi : 16 px de `box-body` et 16 px posés par `markdown-view.component.css`.
- Texte en **17 px**, colonne de **720 px** au plus : 85 à 90 caractères en Segoe UI (à mesurer en M-4). Code en 14 px. `h2` en 20 px, `h3` en 18 px pour rester au-dessus du texte, `h4` à `h6` comme le texte.
- Blocs de code, tableaux et paragraphes faits seulement d'images, au premier niveau : alignés à gauche, étendus vers la droite selon leur contenu, **860 px** au plus ; au-delà, code et tableaux défilent dans leur cadre. Un bloc de code fait au moins la largeur du texte. Une petite image garde sa taille réelle, une grande est réduite. Dans une liste ou une citation, ils restent dans la colonne.
- Les règles valent pour tout `.hb-markdown`, repli en texte brut compris ; la classe `hb-reading` disparaît.
- Page de lecture : carte de **926 px** au plus (860 + 2 × 32 + bordures). Les liens de retour, le titre, les actions, les métadonnées et les messages prennent la même largeur.
- Le paragraphe d'images reçoit une classe fixe si son texte est vide et s'il contient au moins une image. Elle est posée par `MarkdownViewComponent.render`, à partir de `result.images`, **pas** par `sanitizeRendered` : ses tests (X13) refusent toute classe sur un `p`. `SANITIZE_CONFIG` ne change pas.

**Blocs de code : barre et « Copier »**

- Chaque bloc, même dans une liste, est placé dans un cadre : une barre fine (langage à gauche s'il est indiqué, bouton à droite, toujours visible), puis le `pre`, qui défile seul.
- La barre est créée avec `createElement` par `MarkdownViewComponent.render`, **après** l'assainissement, et son écouteur est posé directement sur le bouton créé. Aucun sélecteur ne cherche un bouton dans le contenu : un article, qui ne peut produire ni `button`, ni `div`, ni classe, ne peut ni le créer ni le modifier.
- `RenderedMarkdown` gagne `codeBlocks: { element: HTMLPreElement; language: string | null }[]`. L'assainissement retire la classe `language-…` : le langage vient d'une liste relevée par le rendu de `marked`, dans l'ordre du document, et rapprochée des `pre`. Si les deux nombres diffèrent, aucun langage n'est affiché. C'est le premier mot après les ```, sans caractères invisibles, 40 caractères au plus, posé par `textContent` et isolé (`unicode-bidi: isolate`).
- Texte copié : celui du `code` affiché, lu au rendu, sans la fin de ligne que le rendu ajoute. Le rendu de `code` termine toujours le contenu par exactement une fin de ligne ; `marked` en met déjà une de trop quand le bloc finit par des lignes vides, elle est retirée d'abord.
- `navigator.clipboard.writeText` : écriture seule, au clic. Ni plugin, ni permission Tauri, ni lecture du presse-papiers. API absente ou refus : échec affiché.
- Bouton : icône `pi-clipboard` seule, tout à droite, toujours visible, 28 × 28 px, atténuée, sans fond ni bordure au repos, léger fond au survol et au focus. Après la copie, coche verte 2 s ; en cas d'échec, alerte rouge 5 s. Infobulle et nom accessible : « Copier le code », puis « Copié » ou « Échec de la copie ». Focus gardé. Un second clic relance la copie ; une réponse dépassée, ou venue d'un rendu précédent, est ignorée. Les minuteries sont annulées à chaque rendu et à la destruction.
- Lecteur d'écran : une zone `role="status"` masquée, hors du contenu, annonce « Code copié » ou « Impossible de copier le code ». Elle est vidée puis remplie, pour qu'une seconde copie soit annoncée aussi.

**Sommaire de l'article**

- `RenderedMarkdown` gagne `headings: readonly { element: HTMLElement; level: number; text: string }[]` : les titres enfants directs, dans l'ordre, sans ceux dont le texte est vide. Le texte vient de `visibleText`, lu une fois les images résolues.
- `article-outline.ts` (nouveau, pur) : une **section** est un titre du niveau le plus haut qui a **au moins deux titres** dans l'article (Q3) : un seul `#` puis cinq `##` comptent cinq sections. Les titres plus hauts ne sont pas listés. À partir de trois sections, on liste ces titres et ceux du niveau juste en dessous, en retrait. Sinon, liste vide.
- Affiché à partir de **1 260 px** de fenêtre : 926 + 24 + 200 = 1 150 px, plus la barre latérale, les marges et la barre de défilement (environ 95 px). La fenêtre par défaut (1 280 px) l'affiche. En dessous : rien (`display: none`, CSS), sans remplaçant. L'ensemble zone de lecture et sommaire est centré.
- `<nav>` titré « Sommaire », collant (`self-start`), avec son propre défilement s'il dépasse la fenêtre. Placé avant l'article dans la page : on l'atteint au clavier sans traverser tout le texte.
- Des `<button>`, car il n'y a pas d'adresse. 24 px de haut au moins, texte inséré par interpolation, deux lignes au plus avec le titre complet en `title`. Au clic : le titre reçoit `tabindex="-1"`, monte en haut de la zone et prend le focus. Le défilement n'est pas animé. Ni l'adresse, ni l'historique, ni « Retour à l'article précédent » ne changent.
- Le titre visé reçoit un fond `--hb-accent-subtle` qui s'estompe en 2 s. Recliquer relance l'effet ; un seul titre surligné à la fois. Avec `prefers-reduced-motion`, le fond reste fixe puis est retiré au bout de 2 s.
- La liste est vidée au chargement d'un article et refaite à chaque `(rendered)`. Un titre qui n'est plus dans la page est ignoré. Pas de suivi de la section en cours : non demandé.

**Éditeur**

- Un signal `wide` suit `matchMedia('(min-width: 1100px)')` : la fenêtre, comme ailleurs. À 1 100 px, chaque colonne fait environ 490 px. Sans `matchMedia` (tests), les onglets restent. L'écouteur est retiré à la destruction.
- **Large** : deux colonnes égales, écart de 16 px, sur toute la largeur de la page. Les onglets ne sont pas rendus. Les panneaux deviennent des `role="region"` nommés « Écrire » et « Aperçu » (`aria-label`, sans `aria-labelledby` vers un onglet absent). Zone de texte et aperçu font 70 % de la hauteur de la fenêtre (20 rem au moins) et défilent chacun de leur côté ; la zone de texte n'est plus redimensionnable, et sa hauteur l'emporte sur celle, posée en ligne, d'un redimensionnement fait à l'étroit. Pas de défilement synchronisé.
- En large, la zone de texte et l'aperçu commencent et finissent à la même hauteur : trois rangées communes (`subgrid`), avec les boutons et leurs messages au-dessus, texte et aperçu au milieu, compteur, erreur et « Aide Markdown » en dessous. Ouvrir l'aide ou afficher une erreur ne décale pas les deux zones l'une par rapport à l'autre.
- **Étroit** : les onglets d'aujourd'hui, inchangés.
- La zone de texte est le **même élément** dans les deux cas, seulement cachée : texte, curseur et annulation (Ctrl+Z) restent. Les envois d'images appartiennent au brouillon (`uploads`), pas à l'affichage : ils continuent, et l'image s'insère même si la zone est cachée.
- Passage de large à étroit : onglet « Aperçu » si le focus y était, sinon « Écrire ». D'étroit à large : si le focus était sur un onglet, il va à la zone de texte. Dans les deux sens, le focus est lu avant le nouveau rendu. `keepFocus` (ligne 469) traite le mode large comme l'onglet « Écrire ».
- En large, le texte donné à l'aperçu suit 300 ms après la dernière frappe ; tout de suite au chargement et au passage en large. Sans ce délai, un long article serait recalculé à chaque touche. En étroit, l'aperçu lit `d.body()` comme aujourd'hui. Une image ajoutée (`images()`) provoque un rendu immédiat : c'est normal.
- `ArticleImages.show` garde l'adresse `blob:` des images déjà chargées et encore citées, au lieu de les relire : sinon elles clignoteraient à chaque pause. Une adresse ne sert qu'à un élément à la fois : la même image citée deux fois en a deux, sinon révoquer l'une casserait l'autre. Les adresses non reprises sont révoquées comme aujourd'hui, toutes à la destruction. Le test « revokes the address of the former rendering » (`article-images.spec.ts` 442) dit le contraire : le réécrire (adresse gardée si l'image est encore citée, révoquée sinon).

**Fichiers** : créer `article-outline.ts` et sa spec, `article.page.css` ; modifier `article.page.html/.ts`, `article-editor.page.html/.ts/.css`, `markdown/markdown-renderer.ts`, `markdown/markdown-view.component.ts/.css`, `images/article-images.ts`, `resources.page.html` (ligne 18, retirer `btn-primary`) et les specs concernées ; `fr.json` (`resources.article.outline`), `DESIGN.md`, `ROADMAP.md`.

**Critères d'acceptation**

- CA-10 Trois sections : sommaire avec les bons niveaux ; deux : aucun. Un article sans `#`, ou avec un seul, compte ses `##`. Un titre vide ou dans une citation est ignoré ; deux titres identiques mènent chacun au leur.
- CA-11 Un clic du sommaire donne le focus au bon titre ; l'adresse et l'historique ne changent pas. Changer d'article vide l'ancien sommaire.
- CA-12 Dans la vue, un paragraphe fait seulement d'images reçoit la classe large ; un paragraphe mixte, non. Les tests de `markdown-renderer.spec.ts` restent verts sans être modifiés.
- CA-13 Large : texte et aperçu visibles, aucun `tablist`. Étroit : tests actuels inchangés, sauf celui des adresses `blob:` cité plus haut.
- CA-14 Changer de largeur ou d'onglet garde le même élément de saisie, sa valeur, sa sélection et un envoi d'image en cours.
- CA-15 Large : une frappe ne provoque pas de rendu avant 300 ms de pause, et une image déjà affichée n'est pas relue, même citée deux fois. Aucune adresse `blob:` ne reste après la page.
- CA-16 « Nouvel article » n'a pas `btn-primary`.
- CA-17 Chaque bloc de code a une barre et un seul bouton ; le langage est affiché s'il est indiqué, absent sinon. Un article qui contient le HTML d'un bouton, d'une barre ou d'une classe n'obtient que du texte.
- CA-18 Le texte copié est exact : `<`, `&`, accents, tabulations, lignes vides au début et à la fin, sans langage ni libellé. « Copié » 2 s puis « Copier le code », icône et infobulle comprises ; refus et API absente disent l'échec ; les deux sont annoncés. Un nouveau rendu pendant une copie ne change pas le nouveau bouton.
- CA-19 Un clic du sommaire surligne le titre visé, pas les autres ; après 2 s, plus de surlignage ; recliquer le relance.

**Tests** : `npx ng test --no-watch --include=src/app/features/resources`, puis les mêmes commandes qu'en S1.

## 7. `DESIGN.md`, par section

- §3, Boutons, Primaire : retirer « Nouvel article » et « Créer une sauvegarde » des exceptions. Article : ajouter la mise en page du §6, la barre « Copier » et le sommaire.
- §3, nouvelle puce **Page à sections** : sommaire de 200 px, liste déroulante sous 900 px. §5 : les pages mesurent la fenêtre, les widgets leur carte.

## 8. Vérifications manuelles

- M-1 Depuis RSS, Services, Applications, la sourdine et la corbeille, ouvrir chaque lien des Réglages : bonne section, bon bloc visible. Cliquer deux fois. Revenir avec Alt+Gauche.
- M-2 Commencer un accès réseau, aller dans Apparence, revenir : la saisie est là.
- M-3 Fenêtre de 800 × 600, puis 900 et 1 280 px : liste déroulante, puis sommaire ; rien ne déborde.
- M-4 Lire un long article avec du code et une grande image : 85 à 90 caractères par ligne, code et image plus larges, sommaire à droite, disparu sous 1 260 px. Un seul bord gauche, à 32 px ; petite image à sa taille réelle ; titre visé surligné puis estompé.
- M-5 Éditer en passant plusieurs fois sous 1 100 px : texte, curseur et Ctrl+Z intacts ; ajouter une image pendant le passage. En large, les deux zones sont alignées en haut et en bas ; taper : les images de l'aperçu ne clignotent pas et il garde son défilement.
- M-6 « Copier » à la souris et au clavier, puis coller dans le Bloc-notes : texte identique. Tout au clavier, modes clair et sombre, animations réduites. Les 12 teintes ne concernent pas ces pages.

## 9. Risques

- `fr.json` peut peser dans le bundle initial : mesurer en fin de lot, tolérance de 2 kB.
- En large, un article pathologique peut figer l'aperçu jusqu'à 1 s après chaque pause (garde `MAX_PARSE_MS`). Accepté : ce cas existe déjà dans l'onglet. L'aperçu défile dans son cadre : la marge de 600 px de `article-images.ts`, mesurée sur `<main>`, n'y joue pas, et une image n'est lue qu'en entrant à l'écran. Accepté aussi.
- Aucune surface d'attaque nouvelle : fragment comparé à une liste fermée, texte des titres interpolé, configuration de DOMPurify inchangée.

## 10. Décisions de Marius (2027-01-02)

- **Q1** Septième section « Son », juste après Apparence. Fuseau horaire dans Système.
- **Q2** Oui : « Nouvel article » et « Créer une sauvegarde » en boutons ordinaires, bloc « Démarrage ».
- **Q3** Oui : compter au niveau le plus haut qui a au moins deux titres.
- **Q4** Sans ancre, la page s'ouvre sur Apparence. Une section cachée est absente du clavier et du lecteur d'écran. Sauvegardes et Corbeille relisent leur liste quand on y revient.
- **Q5 Après l'essai** (2027-01-02) : bord gauche unique à 32 px, texte de 17 px sur 720 px, aperçu comme l'article, colonnes de l'éditeur alignées, bouton « Copier », titre surligné depuis le sommaire (§6).
