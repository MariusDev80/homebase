# ROADMAP : Homebase

Légende modèle : **H** = Haiku, **S** = Sonnet (`implementer`), **O** = Opus (`architect` / `reviewer`). Cocher chaque tâche une fois ses critères atteints. Chaque phase se termine par une revue `reviewer` (O).

## Phase 0 : Fondations (application Windows)
- [x] (H) Vérifier la toolchain Windows (Rust MSVC, Build Tools C++, WebView2, Node) et la documenter (`docs/TOOLCHAIN.md`)
- [x] (S) Init monorepo : Tauri 2 + Angular 21 zoneless + Tailwind 4 + PrimeNG, Vitest, ESLint, Prettier
- [x] (S) Fenêtre native qui affiche le shell ; build d'un installateur de test
- [x] (S) Shell : layout, thème clair/sombre, routing, i18n FR
- [x] (S) Spike : une notification native planifiée + icône de zone de notification + démarrage automatique (valide la faisabilité des rappels) (`docs/spikes/001-tray-notification-autostart.md` ; vérification manuelle à faire par Marius)
- [x] (S) SQLite via `tauri-plugin-sql` + migrations `V1__init.sql` ; interface `Repository` + une implémentation de test (SQLite en mémoire pour les tests)
- [x] (S) CI GitHub Actions sur `windows-latest` (lint + test + build), Dependabot (validée localement avec actionlint ; premier run GitHub à confirmer après le premier push)
- [x] (O) ADR-001 : contrat `Widget` + registre + format de configuration (`docs/adr/001-widget-contract.md`, statut proposé)
- [x] (O) ADR-002 : couche de données (schéma SQLite, UUID, conventions de migration, stockage des images, sauvegardes) (`docs/adr/002-data-layer.md`, statut proposé ; fait foi pour `data/`)
- [x] (H, scout) Vérifier angular-gridster2 vs Angular 21 ; sinon alternative (angular-gridster2 21.x, repli gridstack ; voir PLAN §2)
- [x] (H) Compléter la section « Commandes » de `CLAUDE.md`
**Sortie** : application Windows qui se lance, lit et écrit en base, grille avec un widget factice.

## Phase 1 : MVP
- [x] (S) Design system selon `docs/DESIGN.md` : `core/theme/tokens.css` (clair/sombre), `@theme` Tailwind sémantique, preset PrimeNG dérivé d'Aura sur les tokens `--hb-*`, refonte de la barre supérieure (UnderlineNav), du dashboard et de l'hôte de widget (carte Box) ; captures clair/sombre de l'exe release (à refaire par Marius dans la procédure manuelle de fin de phase 1). **À faire avant les widgets**
- [x] (S) Reliquats revue phase 0 : remplacer `core:default` par la liste minimale, retirer/limiter au debug les commandes de spike, menu « Ajouter un widget » accessible (Échap, clic extérieur, flèches), confirmation de suppression, F5 sur `/settings` en release (sinon `withHashLocation()`), flash de thème au démarrage, coalescence `updateConfig` vs ADR-001 §3.6 (aucune permission `core:*` ; spike et devtools dans `capabilities/debug.json` ; routage par chemin conservé, Tauri renvoie vers `index.html` ; `public/theme-init.js` ; vérification manuelle dans l'exe release à faire par Marius)
- [x] (S) Grille drag & drop redimensionnable, layout enregistré en base (angular-gridster2 21.0.1 derrière `core/dashboard/grid-adapter.ts`, 12 colonnes, mode « Modifier la disposition », déplacement clavier ; vérification manuelle dans `npm run dev` à faire par Marius)
- [x] (S) ADR-003 lot A : fondations temps (`data/time-formats.ts`, `core/time`, fuseau utilisateur, affichage, règle ESLint, vecteurs sans récurrence). **Avant le widget TODO** (revu ; vérification manuelle CA-A8 dans Réglages à faire par Marius)
- [x] (S) Widgets : TODO, notes, raccourcis (liens), recherche (`UrlOpener` + opener restreint ; recherche insensible à la casse ASCII seulement, pas aux accents)
- [x] (S) Widget météo Open-Meteo (+ géocodage) (`docs/specs/weather-widget.md` ; commandes Rust `weather_*` sur le module `net` ; vérifications manuelles CA-W1-M et CA-M* à faire par Marius)
- [x] (S) Sauvegarde/restauration : archive de la base et des images, export JSON de la configuration (spec `docs/specs/backup-restore.md`, lots B1a à B6, chaque lot revu ; vérifications manuelles M1 à M9 et M11 à faire par Marius ; M10 (sauvegarde avant migration) à vérifier à la première migration V4 (spec dashboards-sidebar, M10))
- [x] (O) ADR-003 : modèle de temps (UTC + IANA + RRULE) (`docs/adr/003-time-model.md`, accepté ; décisions D1 à D3 validées par Marius)
- [x] (S) Instance unique : `tauri-plugin-single-instance` 2.5.4 enregistré en premier, avant le plugin de sauvegarde ; relancer Homebase remet au premier plan la fenêtre existante (revue de fin de phase 1, I2 ; vérification manuelle à faire par Marius)
- [x] (O) Revue de fin de phase 1 (jalon atteint sous réserve des vérifications manuelles de Marius ; ADR-001 à 003 acceptés)
**Sortie** : tableau de bord utilisable au quotidien. **Jalon MVP.**

## Phase 1 bis : navigation et grille
Spec : `docs/specs/dashboards-sidebar.md`. Vérifications manuelles M1 à M17 (et MT1 à MT9 de `docs/specs/dashboard-theme.md`, MD1 à MD9 de `docs/specs/todo-details.md`) à faire par Marius (M1 à M17, MT1 à MT9 et MD8 à MD9 sur l'exe release et la vraie base, juste avant la fusion ; MD1 à MD7 sur l'app de dev, `npm run dev`).
- [x] (S) Lot 0 : base et démarrage automatique de développement séparés (`tauri.dev.conf.json`, « Homebase Dev »)
- [x] (S) Lot A : grille de 12 × 8 qui s'adapte à la fenêtre, repositionnement à l'affichage
- [x] (S) Lot B : barre verticale à bulles, retrait du H1, du nom de l'app et du bouton de thème
- [x] (S) Lot C1 : migration V4 `dashboards.icon`, couche de données
- [x] (S) Lot C2a : plusieurs tableaux de bord (stores, garde, routes `/dashboards/:id`, page)
- [x] (S) Lot C2b : recherche inter-tableaux, `Ctrl+K`, exclusion de `dashboard.last`
- [x] (S) Lot C3a : bulles de tableaux, création, modification
- [x] (S) Lot C3b : suppression d'un tableau (sauvegarde `pre-delete`, verrou)
- [x] (S) Lot D : `+` vert et V bleu d'ajout de widget
- [x] (S) Lot E : déplacement toujours actif depuis la poignée de l'en-tête
- [x] (S) Lot F : export et import (`formatVersion` 2)
- [x] (S) Lot T1 (spec `dashboard-theme.md`) : palette de douze teintes, tokens clair et sombre, `check-contrast` étendu et ses fixtures
- [x] (S) Lot T2 : migration V5 `dashboards.theme` / `theme_version`, couche de données (texte de V5 figé à la revue ; pas de `npm run dev` avant)
- [x] (S) Lot T3 : application du thème aux cartes (`.card-theme`), flux d'édition, thème hérité par le tableau « (suite) »
- [x] (S) Lot T4 : bouton palette et panneau avec aperçu en direct
- [x] (S) Lot T5 : export et import (`formatVersion` 3) ; vérifications manuelles MT1 à MT5 à faire par Marius
- [x] (S) Lot TD1a (spec `todo-details.md`) : migration V6 `todos.description` / `rrule` / `important`, couche de données (texte de V6 figé à la revue ; pas de `npm run dev` avant)
- [x] (S) Lot TD1b : prochaine échéance d'une tâche répétée (`core/time/date-rule.ts`, vecteurs `dateNext`)
- [x] (S) Lot TD2a : fiche de tâche (titre, « Important », description, échéance, suppression), non branchée
- [x] (S) Lot TD2b : ligne de tâche sur une ligne (bouton [i], échéance sur la ligne, requêtes de conteneur) et branchement de la fiche (vérifications manuelles MD1 à MD4 et MD6 à faire par Marius)
- [x] (S) Lot TD3 : répétition des tâches (cocher avance l'échéance, « Annuler ») (vérification manuelle MD5 à faire par Marius)
- [x] (S) Lot TD4 : recherche dans les descriptions de tâches (vérification manuelle MD7 à faire par Marius)
- [x] (O) Revue de fin de phase (thème et détail des tâches compris) ; vérifications manuelles M1 à M17, MT1 à MT9 et MD1 à MD9 faites par Marius, OK (phase fusionnée dans `main` par la PR #12 le 2026-11-12 ; revue faite après la fusion le 2026-11-13 : OK avec suivis, aucun point bloquant ni important)
- [x] (S) Suivis mineurs de la revue : l'aperçu d'import d'un fichier v1 annonce la remise des icônes par défaut (`resetsIcons`, M17) ; contrat `TodoRepository.search` mis à jour (titre ou description, ordre, `excerpt`) ; faute dans un message d'erreur de `dashboard-theme-input.ts`
- [ ] (S) Tests Playwright des parcours critiques (navigation, ajout de widget, géométrie de la grille), tâche séparée après cette refonte (décision de Marius) ; y inclure `Ctrl+K` vers un autre tableau, le clic sur un résultat de recherche d'un autre tableau, la suppression du tableau courant, une tâche répétée cochée puis annulée

## Phase 2 : Temps
- [x] (S) Audit des dépendances Rust (reliquat phase 1 bis) : tokio 1.54.1 ; RUSTSEC-2026-0459 (libsqlite3-sys, correctif seulement via tauri-plugin-sql 3 alpha) et RUSTSEC-2023-0071 (rsa, absent du binaire) ignorés dans `.cargo/audit.toml` avec justification et condition de levée ; résolu par le lot dépendances de la revue de fin de phase 3 (2026-12-29)
- [x] (S) ADR-003 lot B : module Rust `time` (jiff + rrule), codec RRULE TS, moteur d'expansion, commandes Tauri `time_expand`/`time_validate`, `CalendarSource` ; vecteurs `dateNext` (spec todo-details) exécutés aussi côté Rust ; `parseDateRule` rebasé sur le codec (vérification manuelle CA-B7 à faire par Marius)
- [x] (O) Spec timers/pomodoro et planificateur de rappels (Rust, rattrapage au démarrage) (`docs/specs/timers-reminders.md`, décisions M1 à M12 validées par Marius le 2026-11-16)
- [x] (S) Lot R1 (spec timers-reminders) : migration V7, stockage et planification pure (revu ; texte de V7 figé le 2026-11-16, index unique « un seul pomodoro » ajouté à la revue)
- [x] (S) Lot R2 : passage du planificateur, boucle, notifications, câblage (revu ; vérification manuelle CA-R2-4 à faire par Marius)
- [x] (S) Lot R3 : commandes Tauri reminder_* et session_* (revu ; vérification manuelle CA-R3-4 à faire par Marius)
- [x] (S) Lot R4 : démarrage réduit, autostart --minimized, Réglages (relu ; vérifications manuelles MV8, MV9 à faire par Marius)
- [x] (S) Lot F1 : dépôts data/tauri, services core (rappels, sessions, horloge d'affichage) (revu ; bundle initial 490,32 kB, sous main ; vérifier à la main que WebView2 passe en « hidden » fenêtre réduite dans la zone de notification)
- [x] (S) Lot W1 : widget Minuteurs (minuteurs, chronos, alarme, historique) (revu ; vérifications manuelles MV3, MV4, MV5 à faire par Marius)
- [x] (S) Lot W2 : widget Pomodoro (revu ; une seule instance par tableau de bord, phase suivante d'après la dernière séance même la veille ; vérification manuelle MV7 à faire par Marius)
- [x] (S) Lot W3 : widget Rappels (revu ; vérifications manuelles MV1, MV2, MV10 à MV13 à faire par Marius ; MV1 = critère de sortie de phase)
- [x] (O) mini-spec Habitudes (s'appuie sur §4.9 de timers-reminders) (`docs/specs/habits.md`, décisions H1 à H10 validées par Marius le 2026-11-17)
- [x] (S) Lot H1 (spec habits) : migration V8, stockage, logique pure (revu ; texte de V8 figé le 2026-11-17)
- [x] (S) Lot H2 : commandes habit_* (revu ; vérification manuelle CA-H2-5 à faire par Marius)
- [x] (S) Lot H3 : front, données et services (habitudes) (revu ; PV2 à mesurer en H4a)
- [x] (S) Lot H4a : widget Habitudes (liste, bande, fiche, archivage) (revu ; vérifications manuelles MH1 à MH6 et PV2 à faire par Marius)
- [x] (S) Lot H4b : historique 5 semaines et statistiques (revu ; vérifications manuelles MH7, MH8 à faire par Marius)
- [x] (O) ADR-004 : choix du calendrier (Schedule-X vs FullCalendar) après essai (`docs/adr/004-calendar.md`, accepté le 2026-11-20 : FullCalendar 7.1.5 ; décisions D1 à D11 validées par Marius)
- [x] (S) Lot C1 (spec calendar) : sources et agrégateur (revu)
- [x] (S) Lot C2 : widget calendrier (Agenda, Mois, panneau Jour) (revu)
- [x] (S) Lot C3 : fiche, rafraîchissement (CalendarChanges), accessibilité (revu)
- [x] (S) Lot CO1 (spec calendar-occurrences) : statut, ordre par jour puis heure, « Toute la journée », en-têtes de jour teintés (revu)
- [x] (S) Lot CO2 : occurrences des tâches répétées (revu)
- [x] (S) Lot CO3 : habitudes dans l'Agenda et le Mois (heure du rappel ou toute la journée) (revu)
- [x] (S) Lot CO4 : réglage « Sources affichées » (revu)
- [x] (S) Lot CO5 : tâches en retard reportées sur aujourd'hui (spec calendar-occurrences, amendement R7) (revu)
- [x] (O) Revue de fin de phase 2 (3 volets : Rust et sécurité, front temps et habitudes, calendrier ; 2026-11-22) : OK avec suivis, aucun point bloquant ; 2 points importants (fenêtre cachée après une restauration lancée par l'autostart, données périmées du calendrier après une écriture)
- [x] (S) Suivis de la revue de fin de phase 2 : les 2 points importants et les mineurs retenus (revu) ; arbitrage R5 du bundle, option 1 : dépôts todo, notes et raccourcis chargés à la demande (initial 498,85 → 488,35 kB), garde de CI sur l'initial et sur l'absence des outils de debug du calendrier ; vérifications manuelles de sortie (MV1, autostart, veille, son des toasts de minuteur) à faire par Marius
**Sortie** : un rappel sonne à l'heure, fenêtre réduite, application lancée.

## Phase 3 : Données externes et applications locales
- [x] (O→S) **Avant tout contenu externe** : O3 de l'ADR-002, remplacer `sql:allow-execute`/`sql:allow-select` par des commandes Rust typées (un XSS ne doit plus donner d'accès SQL complet ni d'écriture de fichier via `ATTACH`/`VACUUM INTO`) ; durcir les tests de capabilities (CSP comparée en chaîne exacte, liste exacte de `debug.json`) ; toute suppression de tableau passe par `dashboard_delete` (spec `docs/specs/typed-data-commands.md` ; lots TC1 à TC4 réalisés et revus le 2026-11-25 ; vérifications manuelles MC1 à MC8 validées par Marius le 2026-12-10 ; `widget_list` médian 2,8 ms)
- [x] (H, scout) Lister les flux RSS des sources de Marius (`docs/rss-sources.md` : 3 flux hypixel.net, dont les notes Alpha filtrées sur l'auteur « Hypixel Team »)
- [x] (O) Spec du client HTTP sortant en Rust (`docs/specs/http-client.md`, acceptée le 2026-12-10 ; N1 à N16 validées, amendements N5, N12, N13, N16 ; N17 et N18 validées le 2026-12-10)
- [x] (S) Lot OH1 (spec http-client) : cœur `net` (adresses, politique d'URL, résolveur gardé, redirections, régulateur par hôte) (revu)
- [x] (S) Lot OH2 : migration V9, `net_targets`, consentement natif, commandes `net_target_*` (ajout, modification, renommage, retrait), Réglages « Accès réseau » (revu)
- [x] (S) Lot OH3 : flux (`feed_fetch`, `feed_items`, `feed_filter_set`, feed-rs, texte brut, auteur, filtre, historique), réglage d'actualisation (`net_settings_*`), `core/feeds` ; fixture XenForo Hypixel (revu)
- [x] (S) Lot OH4 : sondes TCP et HTTP (`probe_run`, client LAN, HTTP en clair vers le NAS), `core/probes` (revu)
- [x] (S) Lot OH5 : sonde Minecraft (Server List Ping, texte brut) (OH5a revu ; OH5b, front, relu sans revue dédiée : couvert par la revue de fin de phase)
- [x] (O) N19 : bouton par défaut du dialogue de consentement : « Annuler » (décision de Marius du 2026-12-11, option A : `TaskDialogIndirect` direct pour ce seul dialogue)
- [x] Vérifications manuelles M-OH1 à M-OH5 (spec http-client), dont M-OH2-8 : validées par Marius le 2026-12-29
- [x] (O) Mini-specs des widgets RSS et Statut de services (`docs/specs/rss-widget.md`, `docs/specs/service-status-widget.md`, acceptées le 2026-12-11 ; W1, W3, W5, W9 et S2, S3, S5, S7, S9 validées par Marius)
- [x] (S) Lot RW1 (spec rss-widget) : logique pure et config du widget RSS (revu)
- [x] (S) Lot RW2 : composant RSS (états, rafraîchissement, liens) (revu)
- [x] (S) Lot RW3 : panneau RSS (sources, filtre) et aide Réglages (revu)
- [x] (S) Lot SW1 (spec service-status-widget) : réglage de cadence des sondes (revu)
- [x] (S) Lot SW2 : logique du widget Statut (revu)
- [x] (S) Lot SW3 : widget Statut des services (HTTP, TCP, Minecraft, NAS compris) (revu)
- [x] Vérifications manuelles M-RW-1 à M-RW-9 et M-SW-1 à M-SW-12 : validées par Marius le 2026-12-29
- [x] (O) Spec des applications locales (`docs/specs/app-launchers.md`, acceptée le 2026-12-29 ; A1, A4, A6, A7, A8 validées par Marius, A13 décidée par l'architecte sur délégation de Marius)
- [x] (S) Lot AL1 (spec app-launchers) : migration V10, politique de chemin, sceau et clé d'installation, analyse d'icône, anti-rafale (revu)
- [x] (S) Lot AL2 : commandes `app_launcher_*`, sélecteur et consentement natifs, lancement, capacités et gardes (revu)
- [x] (S) Lot AL3 : couche `data/`, service `core/apps`, Réglages « Applications » (revu)
- [x] (S) Lot AL4 : widget Applications (revu)
- [x] Vérifications manuelles M-AL-1 à M-AL-17 : validées par Marius le 2026-12-29
- [x] (O) Mini-spec du widget Objectifs (`docs/specs/goals-widget.md`, acceptée le 2026-12-29 ; GD1 à GD6 validées par Marius ; revue « OK avec réserves », réserves appliquées)
- [x] (S) Lot G1 (spec goals-widget) : migration V11, commandes `goal_*`, contrôle des objectifs à la restauration (texte de V11 figé à la revue ; pas de `npm run dev` avant) (revu)
- [x] (S) Lot G2 : données, store, config, logique pure et source calendrier des objectifs (revu)
- [x] (S) Lot G3 : widget Objectifs (revu)
- [x] Vérifications manuelles M-GO-1 à M-GO-8 : validées par Marius le 2026-12-29
- [x] (O) Mini-spec `docs/specs/backup-restore-checks.md` : vérification des lignes à la restauration (`CHECK` de toutes les tables revérifiés par `quick_check` sur une copie privée jetable, encodage UTF-8 exigé, plafond de texte par ligne, balayage UTF-8 des colonnes `TEXT`) ; C1 = a et C2 = a validées par Marius le 2026-12-29
- [x] (S) Lot RC1 : CHECK revérifiés sur copie privée, encodage UTF-8, plafond de taille (colonnes `TEXT` et `BLOB`), retrait de l'étape 5b (revu, avec RC2)
- [x] (S) Lot RC2 : balayage UTF-8 des colonnes TEXT à la restauration (revu : étapes vérifiées par mutation)
- [x] Vérifications manuelles M-RC-1 (choisir la dernière vraie sauvegarde par « Restaurer depuis un fichier » : acceptée, puis annuler) et M-RC-2 (restaurer jusqu'au bout la sauvegarde quotidienne la plus récente : données intactes, validation en quelques secondes) : validées par Marius le 2026-12-29 (en mode dev, la relance qui suit la restauration sort de `npm run dev` : quitter cette instance avant de relancer, sinon `ng serve` est arrêté et `cargo` ne peut plus remplacer l'exe)
- [x] (S) Bundle (arbitrage R5, option 3) : avertissement initial relevé de 500 à 525 kB ; référence enregistrée dans `apps/web/bundle-baseline.json` (482,83 kB, brut) que la CI fait respecter à 2 kB près (`check-initial-size.mjs`, mise à jour : `npm run web:bundle-baseline` après un build) ; réserve toujours disponible : PrimeIcons réduit aux icônes utilisées et palette Aura minimale (≈ −14 kB)
- [x] (S) Rappels : retirer des `exdates` les dates déjà passées (sinon un rappel quotidien souvent ignoré atteint la limite de 366 et « Ignorer » est refusé) — fait côté Rust : élagage paresseux (`prune_past_exdates`, create/update) au-delà de 366 seulement, des entrées antérieures à `now - CATCHUP_WINDOW` (7 j), les plus anciennes d’abord ; sinon les exdates sont conservées (historique du calendrier)
- [x] (O) Revue de fin de phase 3 (3 volets : Rust et sécurité, front, transversal docs/CI/dépendances ; 2026-12-29) : OK avec réserves, aucun point bloquant. Points importants : un accord retiré (application, cible réseau) peut revenir par une restauration interne lancée par un front compromis ; message « hors application Windows » affiché pour une restauration en attente (Objectifs) ; marge du bundle initial ≈ 0,4 kB ; PR Dependabot #47 et #50 rouges, ignores de `.cargo/audit.toml` levables (tauri-plugin-sql 2.7 stable sur sqlx 0.9). Décisions de Marius (2026-12-29) : R1 a (risque documenté et confirmation native avant toute restauration), R2 a (référence du bundle relevée délibérément au prochain widget, cible < 1 kB au démarrage par widget), R3 a (lot dépendances avant la phase suivante) ; #41 fusionnée, PR de versions majeures #3, #29 à #31, #33 à #35 fermées (passe dédiée en phase 6)
- [x] (O) Suivis de la revue, docs : ROADMAP, formulations périmées (MC1 à MC8, étape 4c et BLOB, goals-widget §14), exceptions de V9 à la règle UUID + horodatages, risque « accord retiré ressuscité par une restauration » dans SECURITY-NOTES, mention « (revu) » d'OH2 à OH4 précisée
- [x] (S) Suivis de la revue, front : erreur `unavailable` des Objectifs (et Applications, Statut) avec le texte nuancé ; focus clavier d'« Actualiser » (RSS) ; `core/text` (`isolate`, `hbTrim`, caractères cachés) et aide de retour du focus ; dépôt RSS en lecture seule ; dédoublonnage de la config RSS ; formats d'âge et de nombre partagés ; `data-focus-key` au lieu de `data-testid` ; test des timers du Statut
- [x] (S) Suivis de la revue, Rust : confirmation native (`TaskDialogIndirect`, « Annuler » par défaut) avant toute restauration (R1) ; test planificateur/habitudes fiabilisé (compteur de progression, moins d'itérations, délai 120 s) ; listes `generate_handler!` debug et release garanties identiques ; filtre unique des caractères interdits ; libellé retiré du dialogue natif de modification d'accès ; `cargo update -p serde` ; code mort (confirmation : spec `docs/specs/restore-native-confirm.md`, DM1 a et DM2 a ; vérifications M-RN-1 à M-RN-8 par Marius)
- [x] (S, revue O) Dépendances : tauri-plugin-sql 2.7 et sqlx 0.9 en direct (`libsqlite3-sys` ≥ 0.39), retrait des deux ignores de `.cargo/audit.toml` et de l'ignore Dependabot `sqlx`, DDL de `_sqlx_migrations` et ACL revérifiés ; Dependabot : groupes réparés, `feed-rs` ignoré (à adapter avec jiff 1.x), #47 régénérée, #50 fermée ; fait : tauri-plugin-sql 2.7.0, sqlx 0.9.1, libsqlite3-sys 0.40.0 (SQLite 3.54.1), Tauri 2.13 (Rust et npm), `cargo audit` sans exception
- [x] Vérifications manuelles M-RN-1 à M-RN-8 (confirmation Windows avant restauration) et démarrage sur la vraie base après le passage à sqlx 0.9 (aucune migration rejouée) : validées par Marius le 2026-12-30
- [x] Nettoyage de fin de phase : dossiers et branches devenus inutiles dans `F:\Marius\Projects` (copies de travail fusionnées, anciens dossiers), puis dépôt principal (à lister et valider par Marius) ; fait le 2026-12-30 : 4 copies de travail fusionnées retirées, anciens dossiers et restes de copies d'agents supprimés, branches fusionnées supprimées en local et sur GitHub (17), PR #37 fermée et `CLAUDE.md` mis à jour (vérifications de la CI), dossier `target` de Rust vidé par Marius (138 Go)
**Sortie** : informations externes et lancement d'applications, sans surface d'attaque inutile.

## Phase 4 : Page « Ressources » (blog perso)
*Réordonné le 2026-12-29 par Marius : l'ancienne phase 5 devient la phase 4 ; Budget et comptes est mis en attente (voir plus bas).*
*Lots, vagues et critères : `docs/specs/resources.md` §9. Liens internes et avertissement avant un lien externe ajoutés à la demande de Marius le 2026-12-30.*
- [x] (O) ADR-005 et spec `resources.md` : modèle, rendu, images, liens, recherche (acceptés le 2026-12-30)
- [x] (S) R0 : V12, contrats, 15 commandes enregistrées, gardes ; revue de V12 (O) avant tout `npm run dev`
- [x] (S) R1 : catégories (Rust)
- [x] (S) R2 : articles, tags, pages de recherche (Rust)
- [x] (S) R3 : images et balayage (Rust)
- [x] (S) R4 : données, magasin, dépendances (front)
- [x] (S) R5 : rendu Markdown assaini
- [x] (S) R6 : navigation, liste, catégories en arbre, filtres
- [x] (S) R7 : lecture, création, éditeur avec aperçu
- [x] (S) R8 : images dans l'éditeur (collage, bouton, redimensionnement) et CSP
- [x] (S) R9 : recherche plein texte (MiniSearch) dans la barre globale
- [x] (S) R10 : choix de liens mémorisés (Rust)
- [x] (S) R11 : avertissement avant un lien externe, section Réglages
- [x] (S) R12 : sélecteur d'article pour les liens internes
- [x] (O) Revue : XSS (Markdown, images, liens), poids de la sauvegarde (2026-12-30) : OK avec réserves, aucun point bloquant ; défaut du champ des tags et points mineurs corrigés. 500 Mio d'images : archive de 525 Mo en 6,6 s, écritures non bloquées ; 22 archives au plafond ≈ 11,5 Go. Taille au démarrage : +1,3 kB pour la phase. Reste : quitter depuis la zone de notification ne prévient pas d'un tag ou d'une image en cours (comportement antérieur à la phase)
- [x] (Marius) Vérifications manuelles M-RE-1 à M-RE-13 (2026-12-30) : aucun défaut. Deux ajouts demandés :
- [x] (S) Bouton « Sous-titre » (`##`) dans l'éditeur
- [x] (S) Retour à l'article d'origine après un lien interne

### Reprise du widget Minuteurs
*Demandée par Marius le 2026-12-30. Spec : `docs/specs/timers-ringing.md`.*
- [x] (S) Lot T1 : sonnerie jouée par Homebase, pause, relance et acquittement (Rust, V13)
- [x] (S) Lot T2 : onglets Minuteur, Chrono et Alarme, barre de progression, pause (front)
- [x] (S) Lot T3 : arrêt automatique du son après 10 minutes
- [x] (O) Revue des lots T1 à T3
- [x] (Marius) Vérifications manuelles M-T1 à M-T7 (2026-12-30) : aucun défaut

### Épingler des ressources
*Demandé par Marius le 2026-12-30. Spec : `docs/specs/resource-pins.md`.*
- [x] (S) Lot P1 : table `resource_pins` (V14) et commande `resource_article_pin` (Rust)
- [x] (S) Lot P2 : bouton d'épinglage et ordre de la liste (front)
- [x] (O) Revue des lots P1 et P2
- [x] (Marius) Vérifications manuelles M-P1 à M-P3 (2026-12-30) : aucun défaut

## Refonte (avant la phase 5)
*Décidée par Marius le 2026-12-30, après les critiques de Claude et de ChatGPT. Spec : `docs/specs/redesign.md`, qui l'emporte sur la maquette. Ordre à respecter. Chaque lot se termine par les vérifications communes de la spec et une revue (O).*

**Aucune donnée à reprendre avant la fin de la phase 6** (Marius, 2026-12-31) : il n'utilise pas encore l'application. Base, sauvegardes et exports peuvent être remis à zéro ; ni reprise d'anciennes données, ni compatibilité avec d'anciens fichiers. Les protections des données (corbeille, sauvegardes, import) restent testées complètement.

**Règle pour chaque lot (1 à 11), avant d'écrire la moindre ligne de code** (décision de Marius du 2026-12-31) :
1. écrire la spec technique du lot dans `docs/specs/`, à partir de `redesign.md` ;
2. la faire relire par `architect` (O), qui la compare au code réel, même si c'est lui qui l'a écrite (dans ce cas, une nouvelle instance) ;
3. intégrer ses corrections, et soumettre à Marius celles qui changent une de ses décisions ;
4. obtenir la validation de Marius.

- [x] **Lot 1 : corbeille et annulation** (`docs/specs/trash.md`, acceptée le 2026-12-31 ; fusionné le 2027-01-01, PR 66). Reportés : M-C-2 au lot 2 (M-R-10) ; groupes impossibles à restaurer et export avec un widget invalide, tous deux obligatoires avant la première utilisation réelle
  - [x] (Marius) Valider la spec (T-Q1 à T-Q4, précisions T-P1 à T-P4)
  - [x] (O, `architect`) Relire la spec avant C1 (2026-12-31 : OK avec corrections, intégrées)
  - [x] (Marius) Feu vert sur la version corrigée (2026-12-31)
  - [x] (S, revue O) C1 : migration V15, vues `live_*`, lectures et écritures de `src/data/`, gardes (revu ; texte de V15 figé le 2026-12-31)
  - [x] (S, revue O) C2 : commandes `trash_*`, effacement après 30 jours, archive avant effacement (revu)
  - [x] (S, revue O) C3 : import de configuration vers la corbeille (revu) ; le widget Notes retrouve sa note par son propriétaire (`note_for_widget` remplace `note_get`)
  - [x] (S, revue O) C4 : menu « ⋯ », bandeau « Annuler », Ctrl+Z (revu)
  - [x] (S, revue O) C5 : Réglages › Corbeille, restauration, choix du tableau (revu deux fois ; limites connues : `trash.md` §6.3)
  - [x] (O) Retrait des formats d'export 1 et 2 et de la configuration v1 du Calendrier (refus clair, sans rien changer ; décision de Marius du 2026-12-31)
  - [x] (Marius) Vérifications manuelles M-C-1, M-C-3, M-C-4 et M-C-5 (2027-01-01) : OK. M-C-2 reportée au lot 2 (M-R-10)
- [ ] **Lot 2 : rappels fiables** (O pour la spec, S ; `docs/specs/reliable-reminders.md`) : sonnerie jouée par l'application pour tous les rappels, les habitudes et le Pomodoro, barre sur toutes les pages qui garde ce qui a sonné, sourdine générale avec icône sur toutes les pages, arrêt depuis n'importe quelle page, « Manqués » séparé de « Sonnés », avertissement à la fermeture ; sans notification Windows, savoir ce qui sonne dès l'ouverture de la fenêtre, sur toutes les pages (R-11)
  - [x] (O) Spec relue deux fois contre le code par un second architecte, validée par Marius (2027-01-01) ; ajouts R-22 et R-23 (`docs/specs/sound-volume.md`) relus et validés (2027-01-02)
  - [x] (S, revue O) Rust : R1 (migration V16, sonneries, lignes gardées), R1b (objectif de la semaine atteint), R2 (commandes de la barre), R3 (« Quitter »), R4 (retrait de `all`), V1 (volume)
  - [x] (S, revue O) Front : F1 (barre du son, sourdine), F2 (« Manqués » et « Sonnés »), F3 (liste), F4 (nouveau rappel à l'heure actuelle), V2 (curseur et « Tester »)
  - [x] (Marius) Premier essai du son (2027-01-02, notifications Windows coupées) : rappel et Pomodoro, fenêtre ouverte et fermée par la croix, pendant un jeu, arrêt depuis la barre et près de l'horloge, arrêt seul après une minute : OK
  - [x] (Marius) Vérifications manuelles de fin de lot (2027-01-02) : nouveau rappel, volume et sourdine, manqués et liste, fenêtre de dialogue ouverte, « Quitter », habitudes, rappel sans son widget ni son tableau (M-R-10, ex M-C-2), petite fenêtre, veille : OK
  - [ ] (Marius) Non demandées, sans urgence : fenêtre cachée une heure (M-R-1), « Ne pas déranger » (M-R-2), phases du Pomodoro (M-R-5), Narrateur (M-R-9)
- [ ] **Lot 3 : cartes** (S, revue O ; `docs/specs/widget-cards.md`, validée le 2026-12-31) : amender d'abord `DESIGN.md` (déplacement permanent, « + » vert, taille des décomptes), puis apparences, en-tête réduit, nom personnalisé, compteur, widget Heure
- [ ] **Lot 4 : barre de tableau et mode « Modifier la disposition »** (S, revue O) ; dépend du lot 3
- [ ] **Lot 5 : widget Tâches** (S) : actions au survol, ordre au clavier, « Annuler » pour une tâche et pour les terminées (sur le mécanisme du lot 1)
- [x] **Lot 6 : couleurs et teintes** (S ; `docs/specs/tint-contrast.md`, validée le 2026-12-31 ; avancé, sur sa propre branche, avant les lots 2 et 3) : fond et en-tête restent deux choix ; étendre `check-contrast.mjs` au texte des 12 teintes d'en-tête (4,5:1, deux modes, cas mixtes) ; éclaircir le rouge en sombre sur les en-têtes Lagon (4,36:1) et Ciel (4,47:1) ; fond de page sombre `#010409`
- [ ] **Lot 7 : page d'accueil** (O pour la spec, S) ; dépend des lots 2 et 4
- [ ] **Lot 8 : recherche Ctrl+K partout** (S)
- [ ] **Lot 9 : Minuteurs et Pomodoro** (S) ; « Démarrer » du Pomodoro reste l'action la plus visible de la carte, sans être vert
- [ ] **Lot 10 : Lanceur** (O pour la spec, S) : remplace Raccourcis et Applications, sans reprise des anciens widgets ni conversion à l'import
- [x] **Lot 11 : Ressources et Réglages** (S ; `docs/specs/resources-settings.md`, validée le 2027-01-02)
  - [x] (O) Spec relue contre le code par un second architecte, validée par Marius (2027-01-02)
  - [x] (S) S1 : Réglages en sept sections
  - [x] (S) S2 : lecture et édition des Ressources
  - [x] (O) Revue unique des deux sous-lots (2027-01-02 : OK, quatre petits points corrigés)
  - [x] (S, revue O) Ajustements après l'essai de Marius : mise en page des articles, icône de copie du code, colonnes de l'éditeur alignées, titre surligné
  - [x] (Marius) Vérifications manuelles M-1 à M-6 (2027-01-02) : OK

**Sortie** : rien ne se perd, aucun rappel ne rate en silence, l'application s'ouvre sur l'accueil.

## Phase 5 : Documentation utilisateur
*Ajoutée le 2026-12-29 à la demande de Marius.*
- [ ] (O) Plan de la documentation : public (Marius), forme (pages dans l'application, éventuellement dans les Ressources de la phase 4, ou fichiers Markdown), structure, captures
- [ ] (S) Une page par fonctionnalité : dashboards et grille, chaque widget (tâches, notes, raccourcis, minuteurs et Pomodoro, rappels, habitudes, calendrier, RSS, Statut des services, Applications, Objectifs…)
- [ ] (S) Réglages de l'application : thème, accès réseau, applications, sauvegardes et restauration (y rappeler que la réserve de sécurité de 5 archives, `pre-delete` comprises, évince les plus anciennes), import et export de configuration, démarrage automatique
- [ ] (O) Relecture : exactitude par rapport au comportement réel, aucun secret ni chemin personnel

## Phase 6 : Finitions Windows
- [ ] (S) Installateur (NSIS/MSI) et mises à jour signées (`tauri-plugin-updater`)
- [ ] (S) GitHub stats (jeton dans le coffre du système), ressources système (basse priorité)
- [ ] (S) Accessibilité, raccourcis clavier, tests E2E des parcours critiques (dont RSS, Statut, Applications et Objectifs, hors dialogues natifs)
- [ ] (O) Audit sécurité global (capacités Tauri, CSP, dépendances Rust et npm ; pistes de `SECURITY-NOTES.md` et risque R-S1 de `service-status-widget.md`)
- [ ] (S) Sauvegardes automatiques (base + images, copie vers le NAS ; rétention configurable, emplacement secondaire, écran d'erreur natif complet)
- [ ] (S, revue O) Passe dépendances : versions majeures une par une (TypeScript 7, vitest 5, jsdom 31, @types/node 26, jiff 1.x avec feed-rs 3.1, sha2 0.11, rfd 0.17), tri des PR Dependabot en attente

### Avant la première utilisation réelle
- [ ] (S, revue O) **Obligatoire.** Corbeille : rendre restaurable un groupe qui contient plusieurs widgets d'un type limité à un par tableau et un widget d'un autre tableau, leurs tableaux d'origine étant effacés. Un tableau est demandé pour chaque widget en trop (Marius, 2027-01-01 ; `trash.md` §6.3). Correctif séparé, après la fusion de la corbeille
- [ ] (S, revue O) **Obligatoire.** Export de configuration : si un widget est en « Configuration invalide », prévenir avant d'écrire le fichier et nommer le widget et son tableau. Sans cela, le fichier exporté est refusé à l'import (Marius, 2027-01-01 ; limite notée dans `backup-restore.md` §4.12)
- [ ] (O) Regrouper les migrations `V1` à `V<n>` en un seul schéma de départ, juste avant la base neuve et avant la vérification ci-dessous (décidé le 2026-12-31) : schéma final identique, prouvé par comparaison avec l'enchaînement des migrations ; sommes de contrôle, `db.rs` et tests par version adaptés. Garder le mécanisme de migration, la sauvegarde `pre-migration` et le refus des versions plus récentes
- [ ] (Marius) Repartir de zéro : base, images, sauvegardes et réglages neufs (décidé le 2026-12-31). Aucune donnée à migrer ; les fichiers `V<n>` créent simplement la base neuve. À partir de là, migrations immuables et compatibilité des sauvegardes et des exports redeviennent obligatoires.
- [ ] (O, puis Marius) Vérification avant la première vraie utilisation, sur l'application installée (pas en mode dev). À ne pas commencer avant que tout le reste de la phase 6 soit terminé :
  - base neuve : premier lancement sans aucun fichier, tous les écrans s'ouvrent
  - données d'exemple réalistes : plusieurs tableaux, tous les widgets, notes, tâches répétées, habitudes, rappels, articles avec images
  - sauvegarde complète, puis restauration sur une base remise à zéro : données et images identiques
  - corbeille : supprimer, annuler, restaurer après un redémarrage, vider, effacement après 30 jours
  - mise à jour de l'application avec ces données dedans : installer la version N, la remplir, passer à N + 1 avec une migration, tout retrouver ; vérifier aussi la sauvegarde `pre-migration`
  - puis remettre la base à zéro

## En attente : Budget et comptes
*Mis de côté le 2026-12-29 par Marius, le temps de juger de son utilité réelle dans le projet. À reprendre seulement sur sa demande.*
- [ ] (O) ADR : modèle financier (comptes, catégories, historique, chiffrement au repos ?)
- [ ] (S) Saisie manuelle, import CSV, graphiques
- [ ] (H, scout) Réévaluer les agrégateurs bancaires (Bridge, Enable Banking, Powens)

## Hors périmètre (volontairement)
Serveur, Spring Boot, PostgreSQL/Flyway, Docker, synchronisation multi-appareils, mobile : l'application n'est utilisée que sur le PC de Marius. À rouvrir uniquement si ce besoin change (ADR dédié).
