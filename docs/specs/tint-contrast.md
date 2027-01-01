# Spec : couleurs et teintes (refonte, lot 6)

- **Statut** : rédigée le 2026-12-31 par `architect` ; relue le même jour contre le code par un second `architect` (OK avec corrections), corrections intégrées. **Validée par Marius le 2026-12-31** (§2).
- **Source** : `docs/specs/redesign.md`, « Lot 6 : couleurs et teintes », « Règles communes », et le lot 3 (compteur d'en-tête, cartes sans cadre)
- **Amende, une fois acceptée** : `DESIGN.md` (§7), `dashboard-theme.md` (§7)
- **Sous-lots** : 6A (couleurs) et 6B (boutons), §9

Chemins relatifs à `apps/web/src/app/`, scripts relatifs à `apps/web/`, sauf mention.

## 1. Périmètre

**Dans ce lot**
- Texte des en-têtes de carte à 4,5:1 : texte, secondaire, accent, succès, attention, danger, sur les 12 teintes, dans les deux modes, cas mixtes compris.
- Fond de page sombre à `#010409`, et couleurs du texte posé directement sur la page.
- Plus aucun bouton vert au repos dans les cartes.

**Hors de ce lot**
- Le compteur d'en-tête et les cartes sans cadre eux-mêmes : lot 3. Ce lot prépare leurs couleurs.
- Le `+` vert de la barre latérale : lot 4, qui déplace le bouton.
- Les boutons verts de Réglages et de Ressources : lot 11 (§6).
- Les valeurs des teintes, le thème enregistré, l'export, le panneau « Thème du tableau » : inchangés.
- Aucun changement en Rust, en base, dans les permissions, la CSP ou `tauri.conf.json`.

## 2. Décisions de Marius (2026-12-31)

- **TC-Q1 = a.** Le même rouge éclairci sur toutes les surfaces teintées, corps et en-têtes. Les cartes sans teinte ne changent pas.
- **TC-Q2 = a.** « Enregistrer » reste vert dans une carte quand un formulaire y est ouvert.
- **TC-Q3 = b.** « Terminé » **reste vert** tant que le minuteur sonne. Deux minuteurs qui sonnent donnent donc deux boutons verts : le tableau n'est alors pas au repos. Dans le code, la ligne reste affichée jusqu'à « Terminé », même quand le son s'est arrêté seul après 10 minutes : le bouton reste vert jusque-là.
- **TC-Q4 = a.** Ce lot se fait maintenant, **sur sa propre branche**, séparée de `redesign-trash`.

**À savoir, sans question** (application directe de ta règle)
- « Créer », dans Habitudes et Objectifs vides, devient aussi ordinaire.
- Le fond rouge au survol de « Supprimer » change un peu, pour que le texte blanc soit lisible en sombre (§5.5).

## 3. Ce que montre le code

| # | Constat | Source |
|---|---|---|
| V1 | L'en-tête ne redéfinit que le fond, le secondaire et la bordure. Ses couleurs de sens sont **héritées du corps** | `core/theme/components.css` l. 228-242 |
| V2 | Un en-tête est donc correct quand le corps est teinté, mais **faux dans le cas mixte** « en-tête teinté, corps par défaut » : il garde les couleurs par défaut. En clair, les quatre échouent sur les 12 teintes (3,26 à 4,49:1). Aucun texte de sens n'est affiché dans un en-tête aujourd'hui ; le compteur du lot 3 le serait. Seule la bordure de la pastille « Aujourd'hui » de l'Agenda emploie l'accent sur un fond d'en-tête (seuil 3:1) | V1 ; `core/dashboard/dashboard-theme.ts` l. 84-104 ; §4 |
| V3 | Le cas inverse, « corps teinté, en-tête neutre », n'existe pas : un en-tête par défaut ou inconnu suit le corps | `dashboard-theme.ts` l. 69-71 |
| V4 | `check-contrast.mjs` vérifie déjà, par teinte : texte et secondaire sur corps et en-tête, les quatre couleurs de sens sur le corps. **Il ne vérifie pas** : succès, attention et danger sur l'en-tête (accent seulement à 3:1), attention sur `bg`, les couleurs de sens sur `bg-subtle` (en-tête sans teinte), et aucun texte sur la page | `scripts/check-contrast.mjs` l. 28-65 |
| V5 | Une teinte oubliée est déjà détectée : le script découvre les teintes dans `tokens.css`, exige les 4 rôles dans les deux modes et compare la liste à `CARD_TINTS` dans les deux sens | même fichier, l. 129-164 |
| V6 | `bg-page` n'a qu'un usage, le cadre de l'application. Mais `body` prend `--hb-bg` : sans correction, il resterait à `#0d1117` et se verrait avant l'affichage d'Angular | `core/layout/layout.component.html` l. 1 ; `styles.css` l. 75 |
| V7 | Le rouge sert aussi de fond au survol des boutons « danger », avec du texte blanc : 3,35:1 en sombre aujourd'hui, **sous le seuil** ; l'éclaircir l'aggraverait (3,09:1) | `components.css` l. 82-86 et 97-99 |

## 4. Valeurs et contrastes

**Origine des chiffres.** Les rapports ci-dessous ont été calculés à la main par `architect` (formule WCAG 2, luminance sRGB). Ils retrouvent les valeurs de `redesign.md` (4,36 ; 4,47 ; 5,53 ; 5,76 ; 6,13). Le coordinateur les a recalculés par script le 2026-12-31 : les 12 en-têtes et les 12 corps dans les deux modes, le cas mixte en clair et le texte sur la page. Tous correspondent aux tableaux. `check-contrast.mjs`, étendu (§5.4), fait foi. Si une paire annoncée ici comme bonne échoue, s'arrêter et rapporter : ne pas changer une couleur seul.

### 4.1 Valeurs qui changent (`core/theme/tokens.css`)

| Token | Clair | Sombre |
|---|---|---|
| `--hb-page-bg` | inchangé (`var(--hb-bg-subtle)`, `#f6f8fa`) | `var(--hb-bg)` → `#010409` |
| `--hb-on-tint-danger` | inchangé (`#a40e26`) | `#f85149` → `#fa5e55` |
| `--hb-danger-emphasis` (nouveau, fond plein de danger) | `#d1242f` | `#da3633` |

Rien d'autre ne change : les variantes foncées du mode clair suffisent aussi sur les en-têtes.

### 4.2 Couleurs de sens sur les 12 en-têtes, avec les valeurs finales

| Teinte | Clair : accent | succès | attention | danger | Sombre : accent | succès | attention | danger avant | danger après |
|---|---|---|---|---|---|---|---|---|---|
| Rose | 5,38 | 5,24 | 5,03 | 5,58 | 5,37 | 6,55 | 6,60 | 4,97 | 5,39 |
| Pêche | 5,61 | 5,46 | 5,24 | 5,81 | 5,32 | 6,49 | 6,54 | 4,92 | 5,34 |
| Vanille | 6,10 | 5,94 | 5,69 | 6,32 | 5,15 | 6,28 | 6,32 | 4,76 | 5,16 |
| Anis | 6,51 | 6,33 | 6,07 | 6,74 | 5,01 | 6,12 | 6,16 | 4,64 | 5,03 |
| Menthe | 5,92 | 5,76 | 5,53 | 6,13 | 5,12 | 6,25 | 6,29 | 4,73 | 5,14 |
| Lagon | 6,09 | 5,92 | 5,68 | 6,30 | 4,71 | 5,75 | 5,79 | **4,36** | 4,73 |
| Ciel | 5,72 | 5,57 | 5,34 | 5,93 | 4,83 | 5,89 | 5,93 | **4,47** | 4,85 |
| Pervenche | 5,09 | 4,96 | **4,75** | 5,27 | 5,31 | 6,48 | 6,52 | 4,91 | 5,33 |
| Lavande | 5,47 | 5,32 | 5,11 | 5,67 | 5,22 | 6,37 | 6,41 | 4,83 | 5,24 |
| Orchidée | 5,55 | 5,40 | 5,18 | 5,75 | 5,19 | 6,34 | 6,38 | 4,80 | 5,21 |
| Ardoise | 6,16 | 6,00 | 5,75 | 6,38 | 4,98 | 6,07 | 6,11 | 4,60 | 4,99 |
| Sable | 6,05 | 5,89 | 5,65 | 6,27 | 5,11 | 6,24 | 6,28 | 4,73 | 5,13 |

- Texte principal sur les en-têtes : 10,6:1 au moins en clair, 13,4:1 au moins en sombre.
- Texte secondaire (compteur neutre du lot 3) : déjà vérifié par le script, inchangé.
- Corps teintés, déjà vérifiés par le script. Minima : 5,75:1 en clair (attention sur Pervenche) ; en sombre sur Lagon, danger 5,14 → 5,57:1.

### 4.3 Cas mixte en clair, aujourd'hui (défaut V2)

Couleurs par défaut sur un en-tête teinté : danger 3,52 à 4,49:1, succès 3,40 à 4,35:1, attention 3,26 à 4,17:1, accent 3,48 à 4,45:1 (Pervenche au plus bas, Anis au plus haut). Les 48 paires échouent. Le §5.1 les supprime : elles prennent les valeurs du §4.2.

### 4.4 Sans teinte, et directement sur la page

Couleurs par défaut. L'en-tête sans teinte et la page ont le même fond en clair (`#f6f8fa`).

| | En-tête et page, clair | En-tête sombre `#151b23` | Page sombre `#010409` |
|---|---|---|---|
| Texte | 14,8 | 15,9 | 18,9 |
| Secondaire | 5,74 | 5,94 | 7,05 |
| Accent | 4,88 | 5,59 | 6,62 |
| Succès | 4,77 | 6,82 | 8,08 |
| Attention | **4,57** | 6,86 | 8,14 |
| Danger | 4,93 | 5,16 | 6,13 |
| Anneau de focus (seuil 3) | 4,88 | non recalculé | 4,43 |

Une carte sans cadre garde donc les couleurs de la page sans correction.

### 4.5 Bordures et fonds sur la page sombre

| Paire | `#0d1117` (avant) | `#010409` (après) |
|---|---|---|
| Bordure par défaut `#3d444d` | 1,92 | 2,09 |
| Bordure teintée la plus discrète (Pervenche) | 1,66 | 1,80 |
| Corps de carte `#0d1117` contre la page | 1,00 | 1,09 |

Le fond seul ne délimite pas une carte : c'est bien la bordure (seuil du projet : 1,3:1).

### 4.6 Fond plein de danger, texte blanc au survol

Sombre : 3,35:1 aujourd'hui, 4,61:1 avec `#da3633`. Clair : 5,24:1.

## 5. Décisions techniques

### 5.1 L'en-tête a ses propres créneaux, pas ses propres couleurs
- Quatre créneaux de plus dans `.card-theme` : `--hb-card-header-accent`, `-danger`, `-success`, `-attention`, valant par défaut `var(--hb-accent)`, etc. Le total passe de 10 à 14.
- La règle existante `.card-theme .box-header, .card-theme .box-subheader` redéfinit `--hb-accent`, `--hb-danger`, `--hb-success` et `--hb-attention` à partir d'eux.
- `cardThemeStyle` : si l'en-tête a une teinte effective, ces quatre créneaux reçoivent `var(--hb-on-tint-<couleur>)`, **les mêmes tokens que le corps**. Aucun token par teinte, aucun token « en-tête ».
- Conséquence utile : les couleurs d'une surface ne dépendent plus que de la teinte de cette surface. Vérifier 12 corps et 12 en-têtes suffit donc pour les 169 combinaisons.
- Rejeté : une valeur propre à Lagon et Ciel (exceptions à maintenir) ; un jeu `--hb-on-tint-header-*` (huit valeurs, dont une seule différerait).

Un menu ouvert depuis l'en-tête (« ⋯ », C4) hérite des couleurs de l'en-tête sur le fond du corps. Calculé pour toutes les paires de teintes : secondaire à 5,7:1 au moins dans les deux modes. Rien à faire dans ce lot. Le script ne vérifie pas ces paires : si C4 ouvre son menu dans l'en-tête, il ajoute `tint-<a>-muted` sur `tint-<b>-body`.

### 5.2 Fond de page
- `tokens.css` : `--hb-page-bg: #010409` dans `.app-dark`. Valeur directe, sans alias vers `--hb-bg-inset` : la page et les champs peuvent diverger plus tard.
- `styles.css` : `body` prend `var(--hb-page-bg)` au lieu de `var(--hb-bg)` (V6). En clair, le premier affichage passe du blanc au gris de la page, comme le reste.

| Élément | Effet | À faire |
|---|---|---|
| Cadre de l'application, barre latérale, pages | Prennent le nouveau fond par `bg-page` | Rien |
| Bulles de la barre, `.box`, dialogues, menus | Gardent `--hb-bg` : elles se détachent, comme en clair | Rien |
| Champs posés sur la page (recherche et éditeur de Ressources) | Même couleur que la page ; la bordure les délimite (2,09:1). C'est déjà le cas en clair | Rien ; vérifier en M-TC-3 |
| Voile des dialogues, ombre flottante (`#010409`) | Invisibles sur la page, visibles sur les cartes ; la bordure délimite | Rien |
| Bouton rouge de la confirmation PrimeNG (suppression d'un widget) | Garde les rouges d'Aura : il ne lit aucun token de danger | Rien ; C4 retire cette fenêtre |
| Barre de défilement | Native, suit `color-scheme` ; aucun style dans le dépôt | Rien |
| `public/theme-init.js`, `index.html` | Posent une classe, aucune couleur | Rien |
| Fond natif de la fenêtre | Aucune couleur dans `tauri.conf.json` ni en Rust | Rien. Un éclat blanc au lancement existe peut-être déjà ; le corriger demanderait de suivre le thème côté Rust, hors de ce lot |
| Captures ou tests d'image | Il n'y en a pas | Rien |

### 5.3 Contrat pour les cartes sans cadre (lot 3)
- Le contenu ne porte pas la classe `.box` : il reçoit alors les couleurs de la page, même sur un tableau teinté.
- **Piège 1** : les en-têtes de jour de l'Agenda font exception. `.card-theme .box-subheader` s'applique même hors d'une `.box`, et ils resteraient teintés. Le lot 3 doit limiter cette règle à `.card-theme .box .box-subheader` et adapter `test-dashboard-grid-css.mjs` (l. 74), qui fige le sélecteur.
- **Piège 2** : trois panneaux du Calendrier sont opaques (`absolute inset-0 … bg-canvas` : `calendar-day-panel`, `calendar-event-detail`, `calendar-sources-panel`). Sans cadre, ils dessineraient un rectangle `#0d1117` sur la page. Le lot 3 doit poser `--hb-bg: var(--hb-page-bg)` sur sa portée sans cadre, ou une solution équivalente.

### 5.4 Test automatique (`scripts/check-contrast.mjs`)
- **Par teinte** : remplacer les deux paires `accent` et `on-tint-accent` sur l'en-tête (seuil 3, l. 52-56, avec leur commentaire) par les quatre `on-tint-*` sur `tint-<t>-header` à 4,5:1, construites depuis `MEANINGS`. La paire `accent` par défaut disparaît : elle ne peut plus se produire (§5.1).
- **Une fois par mode** : déclarer `MEANINGS` avant `PAIRS`, puis ajouter à `PAIRS` :
  ```js
  ['attention', 'bg', TEXT],
  ...MEANINGS.map((m) => [m, 'bg-subtle', TEXT]), // untinted card header
  ['fg', 'page-bg', TEXT],
  ['fg-muted', 'page-bg', TEXT],
  ...MEANINGS.map((m) => [m, 'page-bg', TEXT]), // text set directly on the page
  ['fg-on-emphasis', 'danger-emphasis', TEXT],
  ['focus', 'page-bg', GRAPHIC],
  ['border', 'page-bg', SEPARATOR],
  ```
  Dans la boucle finale (l. 170-173), ajouter `on-tint-*` sur `bg` à 4,5:1, pour un menu ouvert depuis un en-tête teinté sur un corps neutre.
- **Une teinte ne peut pas être oubliée** : la découverte et la comparaison à `CARD_TINTS` restent (V5), et les nouvelles paires sont dans la même boucle. S'y ajoute un test Vitest du câblage (CA-4), que le script ne voit pas.
- **Câblage**, que `check-contrast` ne voit pas : `test-dashboard-grid-css.mjs` vérifie aussi que `.btn-danger:hover:not(:disabled)` et `.btn-invisible.btn-danger:hover:not(:disabled)` ont pour fond `var(--hb-danger-emphasis)`, que la règle `body` de `src/styles.css` a pour fond `var(--hb-page-bg)`, et que `layout.component.html` porte `bg-page`.

### 5.5 Fond plein de danger
`.btn-danger:hover` et `.btn-invisible.btn-danger:hover` prennent `--hb-danger-emphasis` comme fond. Le défaut V7 existait, mais l'éclaircissement l'aggraverait. Même principe que `accent-emphasis` et `success-emphasis`. Pas de classe Tailwind : aucun usage.

Dans une carte teintée en clair, le fond au survol passe de `#a40e26` à `#d1242f` : plus vif, toujours lisible (5,24:1). Il est alors le même partout.

## 6. Boutons verts : liste complète

23 occurrences : 22 `btn-primary` et le `+` de la barre. La pastille d'habitude faite et la barre d'un objectif atteint, vertes aussi, sont des états et ne changent pas.

| Bouton | Fichier et ligne | Au repos | Devient | Lot |
|---|---|---|---|---|
| Ajouter une tâche « + » | `widgets/todo/todo.component.html` 31 | oui | `btn btn-icon` | **6B** |
| Nouveau rappel | `widgets/reminders/reminders.component.html` 40 | oui | `btn btn-compact` | **6B** |
| Démarrer (minuteur, chrono, alarme) | `widgets/timers/timers.component.html` 366, 515, 658 | oui | `btn w-full` | **6B** |
| Terminé (sonnerie) | `widgets/timers/timers.component.html` 65 | non : seulement quand un minuteur sonne | reste vert (TC-Q3) | aucun |
| Démarrer (Pomodoro) | `widgets/pomodoro/pomodoro.component.html` 92 | oui | `btn` | **6B** |
| Créer (Habitudes vide) | `widgets/habits/habits.component.html` 38 | oui | `btn` | **6B** |
| Créer (Objectifs vide) | `widgets/goals/goals.component.html` 66 | oui | `btn` | **6B** |
| Enregistrer un rappel, une habitude, un objectif | `reminder-detail` 323, `habit-detail` 254, `goal-detail` 231 (`.component.html`) | non | reste vert (TC-Q2) | aucun |
| Enregistrer un filtre RSS | `widgets/rss/rss-panel.component.html` 181 | non | reste vert (TC-Q2) | aucun |
| Enregistrer un raccourci | `widgets/shortcuts/shortcuts.component.html` 120 | non | reste vert (TC-Q2) ; le widget disparaît au lot 10 | aucun |
| Ajouter un widget « + » | `core/layout/sidebar.component.html` 81 | oui | bouton ordinaire de la barre du haut (et corriger `dashboard.empty` dans `fr.json`, qui parle du « bouton vert ») | **4** |
| Dialogues : tableau, thème, lien externe | `core/layout/dashboard-form-dialog.component.ts` 120, `core/layout/dashboard-theme-dialog.component.ts` 163, `features/resources/links/external-link-dialog.component.ts` 156 | non | reste vert, un par dialogue | aucun |
| Créer l'article | `features/resources/article-new.page.html` 60 | seul de sa page | reste vert : il valide le formulaire | aucun |
| Nouvel article | `features/resources/resources.page.html` 18 | seul de sa page | inchangé dans ce lot ; à décider dans la spec du lot 11 | **11** |
| Créer une sauvegarde | `features/settings/backup-settings.component.ts` 116 | oui | inchangé dans ce lot ; à décider dans la spec du lot 11 | **11** |
| Enregistrer un accès réseau, renommer une application | `features/settings/net-access-settings.component.ts` 537, `features/settings/app-launcher-settings.component.ts` 129 | non | reste vert | aucun |

Après 6B, un tableau au repos n'a plus qu'un bouton vert, le `+` de la barre ; après le lot 4, aucun. Les lots 2, 5 et 9 trouvent leurs boutons déjà corrigés.

**Garde** : `scripts/test-primary-buttons.mjs` (nouveau, dans `test:design`) compte `btn-primary` dans les `.html` et `.ts` hors `.spec.ts` de `widgets/`, `core/widgets/` et `core/dashboard/`. Le compte doit être exactement un dans chacun des cinq formulaires ci-dessus et dans `widgets/timers/timers.component.html` (« Terminé », TC-Q3), zéro ailleurs. Un fichier de la liste absent fait échouer le script avec un message clair : le lot 10, qui retire Raccourcis, met la liste à jour. Le script ne voit que `btn-primary` ; un bouton vert fait autrement reste l'affaire de la revue. Le message rappelle les règles TC-Q2 et TC-Q3.

## 7. Amendements (appliqués par le coordinateur)

### `docs/DESIGN.md`
- **§1, principe 3**, fin : remplacer « dans un corps teinté, les couleurs de sens passent à leurs variantes `--hb-on-tint-*` » par :
  > dans un corps ou un en-tête teinté, les couleurs de sens passent à leurs variantes `--hb-on-tint-*`
- **§2.1**, ligne `--hb-bg` : usage « corps des cartes, dialogues, menus ». Ajouter :
  > | `--hb-page-bg` | `#f6f8fa` | `#010409` | fond de page ; les cartes sans cadre y posent leur texte |
  > | `--hb-danger-emphasis` | `#d1242f` | `#da3633` | fond plein de danger au survol, avec `--hb-fg-on-emphasis` |
- **§2.1 bis** : remplacer « Dans un corps teinté, les couleurs de sens deviennent … (plus profondes en clair, identiques en sombre). » par :
  > Dans un corps ou un en-tête teinté, les couleurs de sens deviennent `--hb-on-tint-accent` / `-danger` / `-success` / `-attention` : plus profondes en clair ; en sombre, seul le rouge change, un peu plus clair. Chaque surface suit sa propre teinte : un en-tête teinté sur un corps neutre est corrigé aussi.

  Et « texte et secondaire 4,5:1 » par « texte, secondaire et couleurs de sens 4,5:1, sur le corps et l'en-tête ».
- **§3, Boutons, Primaire** : remplacer par :
  > *Primaire* : fond `--hb-success-emphasis`, texte `--hb-fg-on-emphasis`. Réservé à la validation d'un formulaire ou d'un dialogue ouvert, un seul par formulaire, et à « Terminé » d'un minuteur qui sonne. Dans une carte au repos, aucun bouton n'est vert : ajouter, créer ou démarrer est un bouton ordinaire. *Exceptions en attente de leur lot* : `+` de la barre latérale (lot 4), « Nouvel article » et « Créer une sauvegarde » (lot 11).
- **§3, Boutons, Danger** : remplacer « qui passe en fond plein au survol » par « qui passe sur fond plein `--hb-danger-emphasis` au survol ».
- **§3, Agenda** : remplacer « (l'accent n'atteint pas 4,5:1 sur les en-têtes teintés en clair ; amendement spec calendar-occurrences, 2026-11-21) » par « (choix de la spec calendar-occurrences ; depuis le lot 6 de la refonte, l'accent y atteint 4,5:1) ». Le rendu ne change pas.
- **§4, fond de page** : remplacer la première puce par :
  > - Fond de page `--hb-page-bg` : gris très clair en clair, presque noir en sombre. Dans les deux modes, les cartes ressortent par leur bordure.
- **§5, « Classes disponibles », ligne `page`** : `--hb-page-bg` (`#f6f8fa` en clair, `#010409` en sombre). Dans la phrase sur les teintes dérivées sous le tableau, retirer `page`.
- **§5, « Contrôles automatiques »** : ajouter :
  > `check-contrast` couvre aussi le texte et les couleurs de sens sur les 12 en-têtes, sur l'en-tête sans teinte et sur la page ; `test-primary-buttons.mjs` limite `btn-primary` dans les widgets aux formulaires listés et à « Terminé » d'un minuteur qui sonne.

Ne pas toucher à « Ajout de widget » (§3) : le lot 4 s'en charge.

### `docs/specs/dashboard-theme.md`
Sous le tableau des couleurs de sens du §4.1 et à la fin du §4.5 :
> *Amendement (spec tint-contrast, refonte lot 6)* : `--hb-on-tint-danger` vaut `#fa5e55` en sombre ; quatre créneaux `--hb-card-header-{accent,danger,success,attention}` donnent à l'en-tête teinté les couleurs `--hb-on-tint-*`.

## 8. Critères d'acceptation

- **CA-1** `npm run test` vert : le script affiche, dans les deux modes, les 48 paires de sens sur les en-têtes à 4,5:1 au moins. Leurs valeurs vont dans le rapport, comparées au §4.2.
- **CA-2** Remettre `#f85149` dans `--hb-on-tint-danger` sombre fait échouer le script sur Lagon et Ciel. Figé par la fixture `low-ratio-header`.
- **CA-3** Le script vérifie les paires du §5.4 sur la page, sur l'en-tête sans teinte et sur `danger-emphasis`.
- **CA-4** Test Vitest sur les 169 couples de `['default', ...CARD_TINTS]` : les quatre créneaux de sens de l'en-tête sont posés si et seulement si `headerTint` n'est pas nul, et ceux du corps si et seulement si `bodyTint` ne l'est pas.
- **CA-5** `test-dashboard-grid-css.mjs` exige exactement 14 créneaux et leur correspondance.
- **CA-6** Tableau sans teinte : rendu inchangé, hormis le fond de page en sombre, le rouge plein au survol et les boutons de 6B.
- **CA-7** `--hb-page-bg` sombre vaut `#010409` et `--hb-bg` sombre `#0d1117` dans `tokens.css`. `test-dashboard-grid-css.mjs` échoue si `body` ou un des deux survols « danger » reprend l'ancien token (trois essais rapportés, non conservés). Rendu vérifié en M-TC-2.
- **CA-8** Sur un tableau au repos avec Tâches, Rappels, Minuteurs, Pomodoro, Habitudes vide et Objectifs vide, aucun bouton des cartes n'est vert.
- **CA-9** `test-primary-buttons.mjs` échoue si on ajoute `btn-primary` à `todo.component.html` (essai rapporté, non conservé).
- **CA-10** Libellés, noms accessibles, `data-testid`, `data-focus-key` et ordre de tabulation des boutons inchangés.
- **CA-11** Vérification complète de `CLAUDE.md` verte (les commandes Rust sont sans objet), puis `web:build` et `web:check-bundle` : bundle initial dans la tolérance (estimation : moins de 0,5 kB), référence non relevée.

**Cas limites** : teinte inconnue ou thème futur → couleurs par défaut, comme aujourd'hui (CA-4 et specs existantes) ; bascule clair/sombre pendant l'usage → instantanée, tout passe par des variables ; contraste élevé de Windows → couleurs forcées par le système. Dates, fuseaux, hors-ligne, synchronisation, doublons et suppression : sans objet. **Sécurité** : aucune surface nouvelle ; seuls les identifiants de `CARD_TINTS` entrent dans un style.

## 9. Sous-lots, fichiers et parallélisme

| Lot | Fichiers | Modèle |
|---|---|---|
| **6A** Couleurs | `core/theme/tokens.css`, `core/theme/components.css` (`.card-theme`, `.btn-danger`), `src/styles.css` (`body`), `core/dashboard/dashboard-theme.ts` et sa spec, `scripts/check-contrast.mjs`, `scripts/test-check-contrast.mjs`, `scripts/fixtures/contrast/**`, `scripts/test-dashboard-grid-css.mjs` | S, revue O |
| **6B** Boutons | les six gabarits du §6 marqués 6B, `widgets/pomodoro/pomodoro.component.spec.ts`, `scripts/test-primary-buttons.mjs` (créé), `apps/web/package.json` (`test:design`) | S, revue O avec 6A |

Documents (§7, ROADMAP) : coordinateur, dans le même commit. 6A et 6B sont disjoints ; un seul agent suffit.

**Ordre** (coordinateur, 2026-12-31) : le lot 6 est fusionné avant le code des lots 2 et 3.

| Autre lot | Fichiers communs | Règle |
|---|---|---|
| C1, C2, C3 | Aucun fichier de code (vérifié le 2026-12-31 par comparaison des listes). `docs/ROADMAP.md` : lignes différentes | En parallèle, sur deux branches |
| C4 | Peut-être `components.css` (bandeau) et `DESIGN.md` §3 et §4 | 6A fusionné avant C4, ou après ; pas en même temps |
| C5 | Aucun attendu (Réglages, dialogue de choix) | En parallèle |
| Lot 2 | `reminders.component.html` | Lot 6 entier fusionné avant le code du lot 2 |
| Lot 3 | `components.css` (`.box-header`), `test-dashboard-grid-css.mjs`, `habits.component.html`, `DESIGN.md` | Lot 6 entier fusionné avant le code du lot 3 |
| Lots 5 et 9 | `todo`, `timers`, `pomodoro` | Après ; ils n'ont plus de couleur de bouton à traiter |

**Copie de travail** : branche `redesign-colors`, créée depuis `origin/main` (décision de Marius : séparée de `redesign-trash`). Cette spec, commitée sur `redesign-trash`, y est lue par son chemin. `npm ci --ignore-scripts`, chemin en `F:/` majuscule, jamais de `npm run dev` dans la copie. Le lot a sa propre pull request, après sa revue. M-TC-1 à M-TC-6 se font ensuite, depuis le dépôt principal.

**Tests existants à adapter**
- `dashboard-theme.spec.ts` l. 121-143 : quatre créneaux de plus dans les deux `toEqual`. Le motif de la l. 155 reste valable.
- `pomodoro.component.spec.ts` l. 153 : `btn-primary` attendu → absent. Garder les autres assertions.
- `test-dashboard-grid-css.mjs` l. 58-71 : `SLOTS` à 14 entrées. Y ajouter aussi les vérifications de câblage du §5.4.
- Fixtures de contraste : dans les **cinq** `tokens.css`, `--hb-on-tint-danger` sombre à `#fa5e55`, `--hb-page-bg` sombre à `#010409`, et `--hb-danger-emphasis` dans les deux modes. Sans cela, la fixture `ok` échoue.
- Nouvelle fixture `low-ratio-header` : copie de `ok` avec l'ancien rouge sombre. Attendu : `/FAIL dark: --hb-on-tint-danger on --hb-tint-sky-header = [\d.]+:1 \(< 4\.5:1\)/`, ajouté à `EXPECTED_FAILURES`.
- Commentaire de `tokens.css` au-dessus des `--hb-on-tint-*` sombres (« Same as the default meaning colors ») : à corriger, le rouge diffère.
- Commentaires : `tokens.css` l. 100-101 (« mixed into the page » → « mixed into the default card colors » ; « on a tinted body » → « on a tinted body or header ») et `test-dashboard-grid-css.mjs` l. 58 (« ten slots » → « fourteen slots »). Reprendre ceux de `tokens.css` dans les fixtures.

## 10. Vérifications manuelles (Marius)

En mode dev, avec des données d'essai, après la fusion du lot (§9).
- **M-TC-1** En sombre, tableau en Lagon puis en Ciel, avec une tâche en retard : le rouge se lit bien et reste un rouge.
- **M-TC-2** En sombre, sans teinte : les cartes se détachent de la page ; barre latérale, menus et dialogues restent nets.
- **M-TC-3** En sombre, Ressources (recherche, nouvel article, éditeur) : les champs posés sur la page se distinguent.
- **M-TC-4** Un tableau avec Tâches, Rappels, Minuteurs, Pomodoro, Habitudes et Objectifs vides : un seul bouton vert, le `+` de la barre. Pomodoro : « Démarrer : Travail » se distingue encore des deux autres phases. Faire sonner deux minuteurs : chaque « Terminé » est vert.
- **M-TC-5** Survol de « Supprimer » (formulaire d'un rappel) en clair et en sombre : texte blanc lisible.
- **M-TC-6** Fermer et rouvrir l'application en sombre : dire si un éclat blanc apparaît (hors de ce lot, à noter).

La lecture réelle d'un texte rouge, vert ou ocre dans un en-tête se vérifie au lot 3, avec le compteur.
