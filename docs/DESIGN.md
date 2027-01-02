# DESIGN : direction visuelle de Homebase

Décidé avec Marius le 20/10/2026 : interface **inspirée de GitHub** (système Primer), épurée et bien structurée. On reprend l'esprit (structure par bordures, densité, palette neutre, hiérarchie typographique sobre), pas la marque : ni logo, ni Octocat, ni nom ou visuel GitHub.

Ce document fait foi pour toute UI (shell, pages, widgets). Une exception se justifie en revue.

## 1. Principes
1. **La structure vient des bordures, pas des ombres.** Des cadres de 1 px, des fonds légèrement teintés pour les en-têtes et des séparateurs entre les lignes. Les ombres sont réservées aux éléments flottants (menus, dialogues, toasts).
2. **Dense mais lisible.** Texte de base en 14 px, interligne 1,5, espacements serrés et réguliers. Un tableau de bord montre beaucoup sans paraître chargé.
3. **Neutre d'abord, couleur pour le sens.** Le fond et le texte sont en gris neutres. La couleur porte une information (accent = interactif ou sélectionné, succès, danger, attention), jamais de la décoration. *Exception (spec dashboard-theme, décision de Marius)* : chaque tableau peut teinter ses cartes (fond et en-tête) avec une palette pastel fermée, au choix de l'utilisateur. Par défaut aucune teinte : le rendu reste neutre. Les teintes ne portent aucun sens ; dans un corps ou un en-tête teinté, les couleurs de sens passent à leurs variantes `--hb-on-tint-*`.
4. **Hiérarchie par la typographie et l'espacement.** Poids 600 pour les titres, gris « muted » pour le secondaire. Pas de couleurs vives pour hiérarchiser.
5. **Clair et sombre à parité.** Chaque token a ses deux valeurs, et tout écran est vérifié dans les deux thèmes.
6. **Accessible par défaut.** Contraste WCAG AA, focus toujours visible, `prefers-reduced-motion` respecté, cibles cliquables d'au moins 24 px.

## 2. Tokens
Ce sont des variables CSS sémantiques, définies une seule fois dans `apps/web/src/app/core/theme/tokens.css` (`:root` pour le clair, `.app-dark` pour le sombre). Les valeurs ci-dessous s'inspirent des thèmes « light default » et « dark default » de GitHub, et sont à ajuster si un contraste AA l'exige.

### 2.1 Couleurs
| Token | Clair | Sombre | Usage |
|---|---|---|---|
| `--hb-bg` | `#ffffff` | `#0d1117` | corps des cartes, dialogues, menus |
| `--hb-bg-subtle` | `#f6f8fa` | `#151b23` | en-têtes de carte, barre du haut, zones secondaires |
| `--hb-bg-inset` | `#f6f8fa` | `#010409` | champs, zones en retrait |
| `--hb-bg-emphasis` | `#25292e` | `#3d444d` | infobulles, badges forts |
| `--hb-border` | `#d1d9e0` | `#3d444d` | bordures par défaut |
| `--hb-border-muted` | `#d1d9e0b3` | `#3d444db3` | séparateurs internes |
| `--hb-fg` | `#1f2328` | `#f0f6fc` | texte principal |
| `--hb-fg-muted` | `#59636e` | `#9198a1` | texte secondaire, métadonnées, icônes au repos |
| `--hb-fg-on-emphasis` | `#ffffff` | `#ffffff` | texte sur fond plein (boutons primaires, badges) |
| `--hb-accent` | `#0969da` | `#4493f8` | liens, sélection, focus, éléments actifs |
| `--hb-accent-subtle` | `#ddf4ff` | `#388bfd1a` | fond de l'élément sélectionné |
| `--hb-accent-emphasis` | `#0969da` | `#1f6feb` | fond plein d'accent, avec `--hb-fg-on-emphasis` (`--hb-accent` n'atteint pas AA en sombre) |
| `--hb-success` | `#1a7f37` | `#3fb950` | succès, habit fait, service en ligne |
| `--hb-success-emphasis` | `#1f883d` | `#238636` | fond du bouton primaire |
| `--hb-danger` | `#d1242f` | `#f85149` | erreurs, suppression, service hors ligne |
| `--hb-attention` | `#9a6700` | `#d29922` | avertissements, échéance proche |
| `--hb-focus` | `#0969da` | `#1f6feb` | anneau de focus |
| `--hb-page-bg` | `#f6f8fa` | `#010409` | fond de page ; les cartes sans cadre y posent leur texte |
| `--hb-danger-emphasis` | `#d1242f` | `#da3633` | fond plein de danger au survol, avec `--hb-fg-on-emphasis` |

### 2.1 bis Teintes de cartes (thème d'un tableau)
Douze teintes, chacune avec quatre rôles en clair et en sombre : `--hb-tint-<id>-body` (corps), `-header` (en-tête, un peu plus soutenu), `-muted` (texte secondaire et icônes sur les deux), `-border` (cadre et séparateur de l'en-tête). Ids et valeurs : `docs/specs/dashboard-theme.md` §4.1 (rose, peach, vanilla, anis, mint, lagoon, sky, periwinkle, lavender, orchid, slate, sand ; noms affichés : Rose, Pêche, Vanille, Anis, Menthe, Lagon, Ciel, Pervenche, Lavande, Orchidée, Ardoise, Sable). Clair : pastels (nuances 100 et 200) ; sombre : la teinte assourdie dans le fond, volontairement discrète. Dans un corps ou un en-tête teinté, les couleurs de sens deviennent `--hb-on-tint-accent` / `-danger` / `-success` / `-attention` : plus profondes en clair ; en sombre, seul le rouge change, un peu plus clair. Chaque surface suit sa propre teinte : un en-tête teinté sur un corps neutre est corrigé aussi. `--hb-fg` reste partagé. L'en-tête « par défaut » suit le fond ; cadre et séparateur prennent la bordure de la teinte présente. Contrastes vérifiés par `check-contrast` : texte, secondaire et couleurs de sens 4,5:1, sur le corps et l'en-tête, icônes et focus 3:1, bordures 1,3:1 (comme le rendu par défaut), cas mixtes compris. Les valeurs s'ajustent dans `tokens.css` sans migration.

### 2.2 Typographie
- Police système : `-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif` (Segoe UI sous Windows). Chasse fixe : `ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace`. Aucune police web à charger.
- Échelle : 12 px (métadonnées, badges), **14 px (base)**, 16 px (titre de carte), 20 px (titre de page), 24–32 px (rare : grandes valeurs dans les widgets).
- Poids : 400 pour le texte, 600 pour les titres, libellés de bouton et onglet actif. Pas de 700.
- Chiffres tabulaires (`font-variant-numeric: tabular-nums`) pour les timers, montants et compteurs.

### 2.3 Espacement, rayons, élévation
- Grille de 4 px : 4, 8, 12, 16, 24, 32. Padding de carte : 16 px (12 px en densité compacte).
- Rayons : 6 px (cartes, boutons, champs), 12 px pour les grands dialogues, 999 px pour les badges et compteurs.
- Ombres : aucune au repos. Menus et popovers : ombre légère + bordure. Dialogues : ombre moyenne + voile.
- Transitions : 80 à 150 ms, uniquement sur la couleur, le fond et l'opacité. Rien n'est animé si `prefers-reduced-motion` est actif.

## 3. Composants (patterns)
- **Barre de navigation** : verticale à gauche, 56 px, **sans fond ni bordure propres**. Bulles de 40 px (`.sidebar-bubble`) : rondes, cadre `--hb-border`, fond `--hb-bg`, icône `--hb-fg-muted` ; actif (`aria-current="page"`) en `--hb-accent` sur `--hb-accent-subtle`. De haut en bas : tableaux de bord (zone défilante), `+` neutre, espace, palette (thème du tableau courant), `+` vert (widget), Réglages tout en bas. Le thème clair/sombre se règle dans Réglages ; la palette ne règle que les couleurs des cartes du tableau courant.
- **Bulle de texte** (`.sidebar-label`) : au survol et au focus clavier d'une bulle, le nom à côté, sur `--hb-bg-emphasis`, texte `--hb-fg-on-emphasis`, pilule, ombre de flottant.
- **Ajout de widget** : `+` sur `--hb-success-emphasis` (`.sidebar-bubble-add`), puis V sur `--hb-accent-emphasis` (`.sidebar-bubble-done`). Seule action primaire de la vue tableau de bord.
- **Thème du tableau** : bulle neutre `pi pi-palette`. Dialogue modal en bas à gauche, voile transparent (`.dialog-mask-clear`) pour garder la grille visible : deux groupes de choix (« Fond des widgets » avec « Par défaut », « En-tête des widgets » avec « Comme le fond »), puis les douze teintes en pastilles de 32 px montrant l'en-tête sur le corps (`.tint-choice` : sélection par bordure d'accent de 2 px et coche, focus par l'anneau, nom dans le libellé, jamais la couleur seule), mini-carte d'aperçu ; l'aperçu s'applique aussi à la grille ; « Enregistrer » écrit, « Annuler » ou Échap rétablissent.
- **En-tête de page** : titre de 20 px en 600 à gauche, actions à droite, séparateur bas facultatif. Le tableau de bord n'en a pas : son titre est un `<h1 class="sr-only">`.
- **Page à sections** *(amendement, spec resources-settings, refonte lot 11)* : à partir de 900 px de fenêtre, sommaire de 200 px (vrais liens de 32 px, section ouverte en `aria-current` sur `--hb-accent-subtle`, collant) et contenu de 768 px au plus, écart de 24 px ; en dessous, une liste déroulante « Section » sous le titre. Les sections sont cachées (`hidden`), jamais détruites.
- **Carte « Box »**, la brique de base, que l'hôte de widget utilise toujours :
  - cadre `--hb-border`, rayon 6 px, fond `--hb-bg` ;
  - en-tête : fond `--hb-bg-subtle`, bordure basse, padding 8 × 16 px, icône + titre de 14 px en 600 à gauche, actions discrètes (boutons « invisibles » icône seule, menu ⋯) à droite ;
  - corps : padding 16 px. Les listes y sont des lignes séparées par `--hb-border-muted`, survolées en `--hb-bg-subtle` ;
  - pied facultatif : lien « Tout voir », métadonnées en `--hb-fg-muted` 12 px.
- **Boutons** : hauteur 32 px (28 px en compact), rayon 6 px, libellé 600.
  - *Défaut* : fond `--hb-bg-subtle`, bordure.
  - *Primaire* : fond `--hb-success-emphasis`, texte `--hb-fg-on-emphasis`. Réservé à la validation d'un formulaire ou d'un dialogue ouvert, un seul par formulaire, et à « Terminer » d'un minuteur qui sonne. Dans une carte au repos, aucun bouton n'est vert : ajouter, créer ou démarrer est un bouton ordinaire. *Exception en attente de son lot* : `+` de la barre latérale (lot 4).
  - *Danger* : texte `--hb-danger`, qui passe sur fond plein `--hb-danger-emphasis` au survol.
  - *Invisible* : sans fond ni bordure, fond au survol. Pour les actions secondaires et les icônes seules (avec `aria-label`).
- **Champs** : fond `--hb-bg-inset` (ou `--hb-bg`), bordure, rayon 6 px, hauteur 32 px. Le focus donne une bordure `--hb-accent` et un anneau de 2 px. L'erreur s'affiche sous le champ, en `--hb-danger` 12 px.
- **Curseur** *(amendement, spec sound-volume, refonte lot 2)* : `<input type="range">` natif, classe `.range`, `accent-color` en `--hb-accent`, 24 px de haut, valeur toujours écrite à côté et dans `aria-valuetext`. Il enregistre au relâchement, jamais pendant le glissement.
- **Badges et compteurs** : forme pilule, 12 px, bordure ou fond subtil. Statuts de services *(amendement, spec service-status-widget)* : icône PrimeIcons de forme distincte par état (`pi-check-circle` en ligne, `pi-exclamation-triangle` dégradé, `pi-times-circle` hors ligne, `pi-question-circle` inconnu), colorée par `text-success` / `text-attention` / `text-danger` / `text-fg-muted`, toujours doublée d'un texte (visible ou `sr-only`) : la couleur seule ne porte jamais l'état.
- **Liste d'articles (RSS)** *(amendement, spec rss-widget, 2026-12-11)* : lignes `box-row` ; titre en bouton invisible pleine largeur (jamais de lien externe `<a href>`), 2 lignes au plus ; métadonnées 12 px `--hb-fg-muted` (source, auteur, date relative avec date complète en infobulle) ; extrait 2 lignes en carte large ; icône `pi-filter` dans la barre quand un filtre est actif.
- **Article (Markdown)** *(amendement, spec resources, 2026-12-30)* : contenu dans `.hb-markdown`, dont les styles vivent avec le composant et n'utilisent que des tokens ; titres décalés d'un niveau (le titre de l'article est le seul `h1`) ; liens en `--hb-accent` soulignés ; image ou article introuvable en texte italique `--hb-fg-muted`, jamais une icône cassée. *(Amendement, refonte lot 11)* : sur la page de lecture et dans l'aperçu, un seul bord gauche à 32 px du bord de la carte ; colonne de 720 px au plus en texte de 17 px (`h3` en 18 px, code en 14 px) ; les blocs de code, les tableaux et les paragraphes d'images s'étendent vers la droite, jusqu'à 860 px. Bloc de code : barre fine avec le langage à gauche et une icône presse-papiers toujours visible tout à droite (28 × 28 px, `--hb-fg-muted`, fond au survol et au focus ; coche `--hb-success` après la copie, alerte `--hb-danger` en cas d'échec), ajoutée après l'assainissement. Un titre visé depuis le sommaire est surligné en `--hb-accent-subtle`, estompé en 2 s. Un article d'au moins trois sections a un sommaire de 200 px à droite, collant, à partir de 1 260 px de fenêtre.
- **Arbre de catégories** *(amendement, spec resources, 2026-12-30)* : listes imbriquées de liens ordinaires, toujours dépliées, avec le nombre d'articles ; choix courant porté par `aria-current`.
- **Avertissement de lien externe** *(amendement, spec resources, 2026-12-30)* : dialogue modal, sans croix ; hôte en évidence, puis adresse complète, puis texte du lien ; focus initial sur l'action sans risque ; case à cocher jamais précochée ; le libellé des boutons dit toujours ce qui sera mémorisé.
- **États vides** : centrés dans la carte, icône `--hb-fg-muted`, une phrase et une action. Jamais de grande illustration.
- **Suppression d'un widget ou d'un tableau** : pas de confirmation. L'élément part à la corbeille et un bandeau flottant, en bas de la colonne de contenu, propose « Annuler » (Ctrl+Z) pendant 10 s. Il est annoncé (`role="status"`) sans jamais prendre le focus. Une confirmation reste réservée à ce qui est irréversible.
- **Erreurs** : bandeau (flash) dans la carte ou en haut de page : fond teinté du sens, bordure du sens, texte `--hb-fg`.
- **Barre du son** *(amendement, spec reliable-reminders, refonte lot 2)* : en haut de la colonne de contenu, sur toutes les pages, dans le flux et hors du défilement. Une seule rangée, 32 px au plus, quel que soit le nombre de lignes. Une sonnerie : `pi pi-bell`, « Sonne : » et 3 noms au plus, bouton ordinaire compact « Arrêter la sonnerie », affichés devant les fenêtres de dialogue. Si le son finit seul, la ligne reste sans son, avec l'heure prévue et « Fermer ». À plusieurs : le résumé (« 3 rappels manqués ») d'abord, les 2 lignes les plus récentes en forme courte, une seule sous 960 px de large (`@container`), « et N autres », « Voir la liste (N) » et « Tout fermer ». « et N autres » compte ce que la rangée ne dit pas ; « Voir la liste » porte le total. Chaque nom est tronqué pour soi ; le résumé, les heures, les nombres et les boutons ne le sont jamais. La sourdine : lien discret à droite, `pi pi-volume-off` et « Sourdine » quand elle est seule (24 px), l'icône sinon. La liste s'ouvre à la demande, sous la barre, et défile à l'intérieur. Vide, la barre ne prend aucune place. Elle ne prend jamais le focus d'elle-même. Le bandeau d'annulation, lui, flotte en bas. « Arrêter » coupe le son et retire la ligne, « Fermer » retire la ligne ; seuls « OK », « Terminer » et la case d'une habitude valident.
- **Panneau dans une carte** (réglages de la météo, fiche d'une tâche) : le corps du widget est remplacé par le panneau, qui défile dans la carte. Premier élément : bouton invisible compact « Retour » (`pi pi-arrow-left` + texte). Échap ferme ; le focus revient au bouton qui l'a ouvert. Champs empilés, libellé visible au-dessus (12 px, 600). Une édition locale à un widget n'ouvre pas de dialogue modal ; elle s'enregistre au fil de l'eau, avec un état « Enregistrement… / Enregistré » en 12 px `--hb-fg-muted`.
- **Ligne d'application** *(amendement, spec app-launchers, 2026-12-29)* : ligne `box-row flex items-center gap-2` ; icône de l'application 24 px (`<img>` `h-6 w-6 flex-none rounded-box object-contain`, sans bordure, décorative `alt=""`) ou, à défaut ou si l'image ne charge pas, pastille initiale de 24 px (`inline-flex h-6 w-6 … rounded-box border border-default bg-canvas-subtle text-xs font-semibold text-fg-muted`, comme Raccourcis), composant partagé `app-launcher-icon` ; libellé tronqué, isolé par `<bdi>` ; ligne prête = bouton `btn btn-invisible` pleine largeur ; ligne non prête : état en icône + texte (`text-xs text-attention`, jamais la couleur seule) et lien de 14 px vers Réglages ; une action qui demande un dialogue natif (ajout, « Vérifier et autoriser ») n'existe jamais dans un widget : elle renvoie vers Réglages › Applications.
- **Ligne d'objectif** *(amendement, spec goals-widget, 2026-12-29)* : ligne `box-row flex flex-col gap-1` ; première ligne : titre `font-semibold` tronqué, isolé par `<bdi>`, pastille d'étiquette (`rounded-pill border border-default px-2 text-xs text-fg-muted`, masquée sous 20rem de large du corps), boutons −/+ `btn btn-invisible btn-icon btn-compact` (`pi pi-minus`, `pi pi-plus`, « − » masqué sous 20rem) et bouton de détail `pi pi-info-circle` ; deuxième ligne : barre de progression `role="progressbar"` (piste `h-1.5 overflow-hidden rounded-pill border border-muted bg-canvas-inset`, remplissage `h-full rounded-pill bg-accent-emphasis`, atteint `bg-success-emphasis`, largeur par `[style.width.%]`, `aria-valuenow` borné à la cible, `aria-valuetext` « 23 sur 30 niveaux, 76 % ») ; troisième ligne `text-xs tabular-nums text-fg-muted` : valeur, pourcentage et état de l'échéance (atteint `pi pi-check-circle text-success`, retard `pi pi-exclamation-circle text-danger`, aujourd'hui ou proche `text-attention`, jamais la couleur seule) ; sous 11rem, seul le pourcentage reste. Fiche : panneau dans la carte avec « Enregistrer » explicite.
- **Décompte** *(amendement, spec timers-reminders, 2026-11-16)* : grande valeur en 24 px (32 px pour le pomodoro), `tabular-nums`, `aria-live` absent sur la valeur qui défile ; changement d'état annoncé par une zone `role="status"`.
- **Bande d'habitude** *(amendement, spec habits, 2026-11-17)* : cellules 24 px, fait = `bg-success-emphasis` + `pi pi-check`, aujourd'hui bordé `border-accent`, un arrêt de tabulation par ligne (flèches).
- **Formulaire d'habitude** *(amendement, spec habits, 2026-11-17)* : « Enregistrer » explicite (H10).
- **Formulaire de rappel** *(amendement, spec timers-reminders, 2026-11-16)* : exception au « au fil de l'eau » du panneau dans une carte : « Enregistrer » / « Annuler » explicites (M12).
- **Ligne de tâche** : une seule ligne : case, marqueur « Important » (`pi pi-star-fill` en `--hb-attention`, doublé du texte `sr-only` « Important »), titre tronqué, indicateurs, étiquette d'échéance (12 px, en texte ; le retard porte toujours l'icône `pi-exclamation-circle`), actions. Indicateurs de métadonnées en 12 px `--hb-fg-muted` (`pi pi-align-left` description, `pi pi-sync` répétition), `aria-hidden`, doublés d'un texte `sr-only` (exception écrite à la taille de 16 px des icônes). Bouton de détail : `pi pi-info-circle`, invisible, compact, nom accessible « Détails de <titre> ». La densité suit la largeur de la liste (requêtes de conteneur) : étiquette courte sous 28rem ; flèches, poubelle et indicateur de description masqués sous 20rem ; étiquette sous le titre sous 11rem.
- **Agenda (calendrier)** *(amendement, spec calendar, 2026-11-21)* : une section par jour, en-tête collant `box-subheader` (fond, texte secondaire et bordure de l'en-tête de carte, donc suit la teinte ; `bg-canvas-subtle` / `border-default` sans teinte), pastille « Aujourd'hui » `border-accent text-fg` et en-tête du jour en `text-fg` (choix de la spec calendar-occurrences ; depuis le lot 6 de la refonte, l'accent y atteint 4,5:1) ; événements séparés par `border-muted`.
- **Panneau Jour** *(amendement, spec calendar, 2026-11-21)* : « +N » du Mois ouvre la liste du jour dans la carte (panneau), jamais un popover.
- **Focus** : `outline: 2px solid var(--hb-focus); outline-offset: -2px` (ou `2px` hors des cartes), uniquement sur `:focus-visible`.

## 4. Tableau de bord et widgets
- Fond de page `--hb-page-bg` : gris très clair en clair, presque noir en sombre. Dans les deux modes, les cartes ressortent par leur bordure.
- Gouttière de grille de 16 px, et 16 à 24 px de marge de page.
- L'hôte de widget (`core/widgets/widget-host`) dessine **seul** le cadre Box et l'en-tête (icône ou poignée, titre, Supprimer). Le composant du widget ne rend que le corps : un widget ne dessine ni son propre cadre ni sa propre ombre.
- Les placeholders (type inconnu, config invalide, version future, erreur de chargement) utilisent le même cadre, avec un état vide ou un bandeau d'erreur.
- La grille compte 12 colonnes et 8 lignes dont la taille suit la fenêtre : un tableau de bord ne défile jamais, seul le contenu d'une carte peut défiler. Le déplacement est toujours actif : la poignée remplace l'icône au survol et au focus de l'en-tête ; le coin bas-droit de redimensionnement apparaît au survol de la carte. Déplacement en cours et aperçu de dépôt en `--hb-accent`.
- Thème des cartes : la zone de grille porte `.card-theme` (jamais sur une `.box`), dont les créneaux (`--hb-card-body-*`, `--hb-card-header-*`) valent par défaut le rendu Box ; le tableau pose en ligne les créneaux de ses teintes, et la carte redéfinit les tokens à partir d'eux. Rien ne change hors de la grille.

## 5. Mise en œuvre technique
- **Tokens** dans `core/theme/tokens.css`, importé par `styles.css`.
- **Tailwind 4** : les tokens sont exposés via `@theme` sous des noms sémantiques (`bg-canvas`, `bg-canvas-subtle`, `border-default`, `text-fg`, `text-fg-muted`, `text-accent`…). Dans les templates, **seules ces classes sémantiques** sont autorisées : pas de couleur Tailwind brute (`bg-slate-800`, `text-gray-500`) ni de valeur hexadécimale en dur. Le contrôle se fait en revue, avant un lint automatique éventuel.
- **PrimeNG** : un preset maison dérivé d'Aura (`definePreset`) dont les tokens primitifs et sémantiques pointent vers les mêmes variables `--hb-*` (surface, primary = accent, rayons, focus ring), avec le `darkModeSelector: '.app-dark'` actuel. Un composant PrimeNG doit avoir le même rendu qu'un composant maison.
- **Icônes** : PrimeIcons (`pi pi-…`, imposé par le contrat Widget de l'ADR-001), taille 16 px, couleur `--hb-fg-muted` au repos. Passer aux Octicons (licence MIT) demanderait d'amender l'ADR-001 : ce n'est pas prévu.
  - **Exception : icônes météo** (décidée par Marius le 21/10/2026). PrimeIcons n'a ni pluie, ni neige, ni brouillard. Le widget Météo utilise donc un petit jeu local d'icônes SVG en ligne, reprises de Lucide (licence ISC ; notice dans `apps/web/src/app/widgets/weather/icons/LICENSE-lucide.txt`), rendues par le seul composant `widgets/weather/weather-icon.component`. Règles : `viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"` ; couleur donnée par une classe sémantique (`text-fg-muted` par défaut, `text-attention` pour le soleil et l'orage, `text-accent` pour les précipitations) ; 16 px dans les listes, 32 px pour la condition courante ; `aria-hidden="true"` et `focusable="false"` (le libellé texte porte l'information). Aucune couleur en dur, aucune ressource distante. L'icône de la définition du widget reste `pi pi-sun` (ADR-001). Cette exception ne vaut que pour la météo.
- **CSP** : rien à changer pour le design (`blob:` dans `img-src` ne sert qu'aux images d'articles, ADR-005). Pas de police web ni de ressource distante, les styles restent en `'self'` + les `<style>` de PrimeNG (voir `docs/SECURITY-NOTES.md`).
- **Requêtes de conteneur** (Tailwind 4 : `@container`, variantes `@max-[…]:`) pour adapter un widget à la largeur de sa carte, plutôt qu'à sa taille en colonnes ou à la fenêtre. Les pages, elles, mesurent la fenêtre (`@media`, `matchMedia`) : un conteneur peut changer le repère des dialogues en `position: fixed`.

### Classes disponibles
Tailwind : la palette brute est désactivée (`--color-*: initial`), seules ces classes de couleur existent (préfixes `bg-`, `text-`, `border-`, `ring-`, `outline-`…). Les valeurs pointent vers `var(--hb-*)` : le changement de thème est instantané.

| Classe (suffixe) | Token | Exemples |
|---|---|---|
| `canvas` | `--hb-bg` | `bg-canvas` |
| `canvas-subtle` | `--hb-bg-subtle` | `bg-canvas-subtle` |
| `canvas-inset` | `--hb-bg-inset` | `bg-canvas-inset` |
| `emphasis` | `--hb-bg-emphasis` | `bg-emphasis` |
| `page` | `--hb-page-bg` (`#f6f8fa` en clair, `#010409` en sombre) | `bg-page` |
| `hover` | `--hb-hover` (voile de survol) | `hover:bg-hover` |
| `default` | `--hb-border` | `border-default` |
| `muted` | `--hb-border-muted` | `border-muted`, `divide-muted` |
| `fg`, `fg-muted`, `fg-on-emphasis` | `--hb-fg`, `--hb-fg-muted`, `--hb-fg-on-emphasis` | `text-fg`, `text-fg-muted` |
| `accent`, `accent-subtle`, `accent-emphasis` | `--hb-accent`, `--hb-accent-subtle`, `--hb-accent-emphasis` | `text-accent`, `bg-accent-subtle`, `bg-accent-emphasis` |
| `success`, `success-emphasis`, `success-subtle` | `--hb-success`, `--hb-success-emphasis`, teinte dérivée | `text-success` |
| `danger`, `danger-subtle` | `--hb-danger`, teinte dérivée | `text-danger`, `border-danger` |
| `attention`, `attention-subtle` | `--hb-attention`, teinte dérivée | `text-attention` |
| `focus` | `--hb-focus` | `outline-focus` |

Attention : `default` et `muted` sont les noms Tailwind des bordures ; `text-muted` n'est donc pas le gris secondaire (utiliser `text-fg-muted`).

Autres tokens exposés : `font-sans` / `font-mono` ; tailles `text-xs` (12 px), `text-sm` (14 px, base), `text-base` (16 px, titre de carte), `text-lg` (20 px, titre de page), `text-xl` / `text-2xl` (24 / 32 px) ; poids `font-normal` (400) et `font-semibold` (600) uniquement ; rayons `rounded-box` (6 px), `rounded-dialog` (12 px), `rounded-pill` ; ombre `shadow-floating` (flottants uniquement) ; chiffres tabulaires `tabular-nums`. Les teintes `*-subtle` et `hover` sont dérivées dans `tokens.css` (`color-mix`) et ne figurent pas dans le tableau de §2.1.

Classes de composants (`core/theme/components.css`, `@layer components`) : `btn` (+ `btn-primary`, `btn-danger`, `btn-invisible`, `btn-icon`, `btn-compact`), `field` / `field-error`, `switch`, `range`, `box` / `box-header` / `box-body` / `box-row`, `sidebar`, `sidebar-group`, `sidebar-group-scroll`, `sidebar-spacer`, `sidebar-bubble` (+ `sidebar-bubble-add`, `sidebar-bubble-done`), `sidebar-label`, `icon-choice`, `card-theme`, `tint-choice`, `dialog-mask-clear`, `page-header` / `page-title`, `menu` / `menu-item`, `flash` (+ `flash-danger`, `flash-attention`), `empty-state`.

Contrôles automatiques : `apps/web/scripts/check-design-tokens.mjs` (dans `npm run lint`) refuse toute couleur brute (palette Tailwind, hexadécimal, `rgb()`/`oklch()`…) hors `tokens.css` et `homebase-preset.ts` ; `apps/web/scripts/check-contrast.mjs` (dans `npm run test`) vérifie le contraste AA des paires de §6 ; il vérifie aussi chaque teinte de cartes dans les deux thèmes (texte 4,5:1, focus 3:1, bordures 1,3:1, cas mixtes) et sa présence dans `CARD_TINTS` ; `test-check-contrast.mjs` le vérifie sur des fixtures. `check-contrast` couvre aussi le texte et les couleurs de sens sur les 12 en-têtes, sur l'en-tête sans teinte et sur la page ; `test-primary-buttons.mjs` limite `btn-primary` dans les widgets aux formulaires listés et à « Terminé » d'un minuteur qui sonne.

## 6. Vérification
- Chaque écran est vérifié en clair et en sombre (capture de l'exe release via le port de débogage WebView2, comme en fin de phase 0).
- Contraste AA vérifié sur les paires de tokens texte/fond (test Vitest sur les valeurs de `tokens.css`, ou vérification documentée).
- La revue UI vérifie : bordures plutôt qu'ombres, aucun bouton vert dans une carte au repos et un seul par formulaire ou dialogue ouvert (§3, Boutons), classes sémantiques uniquement, focus visible et états vides/erreur conformes au §3.
- Chaque teinte de cartes est vérifiée en clair et en sombre sur un tableau réel (spec dashboard-theme, MT1).
