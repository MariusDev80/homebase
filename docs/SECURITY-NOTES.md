# Notes de sécurité

## CSP

CSP définie dans `apps/desktop/src-tauri/tauri.conf.json` (`app.security.csp`) :
`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; … form-action 'none'`.

- **Scripts** : `script-src 'self'` sans `unsafe-inline`. Tauri y ajoute en release un nonce/hash (protection conservée).
- **Styles** : `style-src 'self' 'unsafe-inline'` est nécessaire car PrimeNG et Angular injectent des balises `<style>` à l'exécution. En release, Tauri ajoute un nonce/hash à `style-src` ; or, dès qu'un nonce/hash est présent, les navigateurs ignorent `'unsafe-inline'` et bloquent ces `<style>`. D'où `app.security.dangerousDisableAssetCspModification: ["style-src"]` : Tauri ne modifie plus que les autres directives (dont `script-src`). Le risque accepté est limité à l'injection de styles (pas de script).
- **CSS critique Angular** : l'optimisation `inlineCritical` (beasties) génère `<link media="print" onload="this.media='all'">`, un gestionnaire inline bloqué par `script-src 'self'`. Elle est désactivée dans la configuration `production` de `apps/web/angular.json` (`optimization.styles.inlineCritical: false`).
- **Polices** : PrimeIcons est servi depuis l'origine de l'app (`font-src 'self' data:`).
- `form-action 'none'` : aucun formulaire ne doit pouvoir soumettre vers l'extérieur.
- *Amendement (spec calendar, 2026-11-21)* : feuille de style non injectée `calendar-lib.css` (`angular.json`, `inject: false`), servie par l'application et insérée par un `<link>` créé par `createElement` ; aucune ressource distante ; CSP inchangée.
- *Amendement (spec typed-data-commands, 2026-11-25)* : la CSP est comparée en chaîne exacte par `capability_tests.rs` (`csp_is_exact`), ainsi que `dangerousDisableAssetCspModification == ["style-src"]`.

## Accès aux données du front (ADR-002 O3, spec typed-data-commands)

*Amendement (2026-11-25, spec `docs/specs/typed-data-commands.md`, branche `phase-3-typed-sql`)* : cette section remplace « Accès SQL direct du front (ADR-002) ». Jusqu'au lot TC4, le front avait `sql:allow-execute` et `sql:allow-select` : un script injecté pouvait lire et écrire toute la base, y compris les tables du planificateur, et créer des fichiers SQLite par `ATTACH` ou `VACUUM INTO`. Vérifications manuelles MC1 à MC8 validées par Marius le 2026-12-10.

Le front n'a **aucune** permission `sql:*` : il lit et écrit les données par des commandes Rust typées, aux entrées bornées et validées, aux paramètres SQL liés. Aucune commande ne reçoit de SQL, de nom de table ni de chemin : `ATTACH`, `VACUUM INTO` et les `PRAGMA` sont hors d'atteinte. `tauri-plugin-sql` ne sert qu'aux migrations, côté Rust (`preload`).

- **Barrière** : l'ACL de Tauri (aucune permission `sql:*` dans `default.json` ni dans `debug.json`) et l'absence du paquet `@tauri-apps/plugin-sql`. Le refus des commandes `plugin:sql|*` sans permission est vérifié dans les sources (tauri 2.12.6, tauri-utils 2.10.4, tauri-plugin-sql 2.6.0 ; détail dans la spec, §9 R1). MC1 le confirme à l'exécution.
- **Tests de la configuration** : `capability_tests.rs` (aucune permission `sql:`, listes exactes de `default.json` et `debug.json`, CSP exacte, paquet absent de `package.json`, `apps/web/package.json` et `package-lock.json`).
- **Alarmes statiques** : `front-sql-guard.spec.ts`, `check-initial-bundle.mjs` (`plugin:sql` absent de tout le bundle), règle ESLint sur `@tauri-apps/plugin-sql`. Elles signalent une régression involontaire. Elles sont contournables par conception (chaîne construite, import dynamique, fichier exclu) : ce ne sont pas des barrières.
- **Résiduel accepté** : un script injecté peut appeler toutes les commandes typées. Il peut lire les données affichables. Il peut aussi détruire ou écraser des données. Rien de ce qui suit n'est une régression : l'accès SQL d'avant le permettait déjà, et plus encore.
  - Suppressions sans sauvegarde : `widget_delete` (et ses notes ou tâches en cascade), `todo_delete`, `todo_clear_completed`, `note_delete`, `shortcut_delete`, `setting_delete`.
  - (a) Écrasements sans sauvegarde : `note_update`, `todo_update`, `widget_update_config`, `shortcut_update`, `setting_set`. L'ancien contenu est perdu.
  - (b) Suppressions côté planificateur : `reminder_delete`, `session_delete`, `habit_delete`, `habit_set_check` (une coche retirée).
  - (c) `config_import_apply` avec un plan forgé, sans dialogue : les tableaux absents du plan sont supprimés en cascade. Une sauvegarde `pre-import` est prise avant.
  - (d) `backup_restore { kind: 'internal', id }` sans dialogue : une archive interne remplace la base au redémarrage. Une sauvegarde `pre-restore` est prise avant.
  - (e) Purge des réserves de sauvegarde par rotation. 11 `backup_create` évincent toutes les sauvegardes manuelles (réserve de 10). Plus de 5 `dashboard_delete` ou `config_import_apply` évincent la réserve de sécurité (5 archives : `pre-delete`, `pre-import`, `pre-restore`). `daily_due` saute la sauvegarde quotidienne si une archive complète de moins de 24 h existe (`src/backup/daily.rs` l. 22-24) : des `backup_create` répétés empêchent toute nouvelle quotidienne (les anciennes restent).
  - (f) Remplissage du disque : aucune borne de nombre sur les notes, raccourcis, tâches et listes. Seuls les tableaux, widgets et réglages sont bornés.
  - Protégés : la suppression de tableau (`dashboard_delete`, sauvegarde `pre-delete`, jamais le dernier) et l'import (sauvegarde `pre-import`).
- **Atténuations** : CSP stricte, assainissement de tout contenu externe, aucune page distante, sauvegardes quotidiennes et de sécurité.
- **À réévaluer à l'audit de phase 6** (pistes, non décidées) : dialogue natif de confirmation, ouvert par Rust, pour l'import et la restauration ; sauvegarde avant écrasement ou suppression ; bornes de nombre sur les notes, raccourcis, tâches et listes ; protéger les réserves de sauvegarde contre une rotation forcée.

## Réseau sortant (spec http-client)

*Amendement (spec `docs/specs/http-client.md`, acceptée le 2026-12-10, branche `phase-3-net`)*.

- Le front ne passe jamais d'URL ni d'hôte à une requête : seulement l'identifiant d'une cible
  de `net_targets` (table accessible par commandes Rust seulement, comme `feed_filters`,
  `feed_items` et `net_settings`).
- Ajout d'une cible, ou modification de son hôte, de son port ou de son protocole : validation
  Rust, puis dialogue Windows natif ouvert par le Rust (un script injecté ne peut pas y
  répondre) ; un dialogue à la fois, 10 s d'attente après un refus, jamais fenêtre cachée.
  Renommer ou retirer une cible ne demande pas de dialogue. Bouton par défaut du dialogue :
  « Annuler » (N19, décidé le 2026-12-11) ; Entrée, Échap et la croix refusent, seul « Autoriser »
  consent. Dialogue Win32 `TaskDialogIndirect` écrit à la main (seul `unsafe` du crate, confiné
  à `net/targets/task_dialog.rs`, gardé par `capability_tests`).
- Connexions publiques : résolveur DNS gardé, tout ou rien (une seule adresse non publique fait
  refuser la résolution) ; IP littérales et redirections revérifiées à chaque saut ; https seul ;
  ni proxy, ni cookie, ni Referer, ni compression, ni SRV ; 60 s entre deux requêtes vers un
  même hôte, Retry-After appliqué à l'hôte ; défi anti-robot détecté, jamais contourné.
  Intervalle des flux réglable dans une liste fermée (15 à 120 min), toujours sous ces garde-fous.
- Réseau local : seulement des sondes (connexion TCP ; statut HTTP sans corps, HTTP en clair
  permis ; demande d'état Minecraft) vers une IP littérale consentie ; client HTTP distinct qui
  ne résout aucun nom ; aucun client TLS affaibli. Boucle locale, link-local (dont
  169.254.169.254) et multicast toujours interdits ; ports d'impression brute (9100-9102) refusés
  aux sondes qui envoient des octets.
- Flux : 4 Mio max lus en flux, pré-analyse XML (profondeur 64, DTD interne refusée), texte brut
  seulement (y compris dans l'historique en base, revalidé à la lecture). Sonde Minecraft :
  lectures bornées avant allocation (98 305 octets), JSON analysé en Rust, texte brut seulement,
  ni icône ni noms de joueurs. Le front n'utilise jamais innerHTML (garde de lint
  `check-no-raw-html`).
- Risques acceptés : surface résiduelle d'un XSS (lister, renommer ou supprimer des cibles,
  modifier un filtre, choisir l'intervalle dans la liste, déclencher des requêtes bornées vers
  des cibles consenties) ; cibles restaurées depuis une archive choisie par Marius (revalidées
  à la lecture).
- Risque connu (revue de fin de phase 3, 2026-12-29) : la restauration interne (`backup_restore { kind: 'internal' }`) n'ouvre aucun dialogue natif. Un front compromis (XSS) peut restaurer l'archive quotidienne de la veille ; les cibles réseau n'ont pas de sceau et reviennent telles qu'elles étaient dans l'archive, donc une cible que Marius avait retirée peut être ressuscitée sans dialogue natif (y compris depuis une archive externe ou fabriquée : la confirmation native de la restauration devient la preuve de l'accord, spec restore-native-confirm). Décision de Marius (R1 = a, 2026-12-29) : ajouter une confirmation native avant toute restauration ; suivi dans la ROADMAP, phase 3 : « confirmation native avant toute restauration, suivi de la revue de fin de phase 3 ».
- Widget RSS (spec rss-widget) : texte par interpolation seulement ; articles ouverts par
  `UrlOpener` (liens filtrés par Rust, revalidés au front, plugin opener limité à http(s)), jamais
  par une navigation de la WebView ; la config du widget ne contient que des identifiants de cibles.
  Widget Statut (spec service-status-widget) : lit seulement `NET_ACCESS_REPOSITORY.list()`, sonde
  par `ProbeService` ; MOTD et réponses en texte par interpolation.
- Jetons (phase 6) : gestionnaire d'identifiants Windows, côté Rust, attachés seulement à un
  Endpoint fixe sans redirection, jamais relisibles par le front.

## Lancement d'applications (spec app-launchers)

*Amendement (spec `docs/specs/app-launchers.md`, acceptée le 2026-12-29, branche `phase-3-apps`)*.

- Le front ne transmet jamais de chemin, d'argument ni de répertoire : les six commandes
  `app_launcher_*` ne prennent qu'un identifiant (et le fuseau IANA pour la date des dialogues),
  garde `app_launcher_commands_take_no_path`. Ajout et nouvel accord : sélecteur de fichier
  Windows puis dialogue de consentement natif, ouverts par le Rust (« Annuler » par défaut ; un
  dialogue à la fois, 10 s après un refus, jamais fenêtre cachée ; verrou partagé avec l'accès
  réseau). Lancement par `std::process::Command` (CreateProcessW, jamais de shell), sans
  argument ni élévation, seul endroit du crate (`launch.rs`, garde `process_spawn_only_in_launcher`).
  Aucune permission `shell:*`, `process:*`, `fs:*` ni `dialog:*` ; aucun `unsafe` ajouté.
- Menaces couvertes (T1 à T9) :
  - T1, T2 : un script injecté ne peut ni passer de chemin, ni choisir un fichier, ni cliquer
    « Autoriser » ; lancement par identifiant d'une ligne consentie et scellée.
  - T3 : fenêtre visible, non réduite et active exigée ; 1 lancement par application et par
    seconde, 5 au plus par 10 s.
  - T4 : libellé et icône n'apparaissent jamais dans un dialogue natif (seuls nom de fichier et
    chemin, tirés du disque) ; Réglages affichent le chemin complet à côté de l'icône ; libellé
    isolé pour le bidi dans tout affichage (`<bdi>`, U+2068…U+2069).
  - T5 : liste blanche `.exe` ; contrôles lexicaux avant tout accès disque (réseau, `\\?\`,
    flux alternatif, caractères de contrôle ou bidi) ; liens, alias et fichiers OneDrive refusés ;
    chemin canonique recomparé à chaque lancement.
  - T6 : empreinte taille + date d'écriture revérifiée à chaque lancement ; changement = refus et
    nouveau consentement (« Vérifier et autoriser » dans Réglages).
  - T7 : sauvegarde fabriquée, voir le sceau ci-dessous. T8 : jamais `runas` ni `ShellExecute`.
  - T9 : exécutable dont les ressources visent l'analyseur d'icône ou la WebView, voir ci-dessous.
- Sceau et clé : chaque ligne de `app_launchers` (Rust seulement, hors export JSON) porte
  `consent_mac`, un HMAC-SHA256 de l'identifiant, du chemin, de la taille, de la date et du
  SHA-256 de l'icône, sous une clé de 128 bits tenue dans le fichier `app-launchers.id` (racine
  des données). La clé ne quitte jamais ce fichier : ni base, ni sauvegarde, ni export, ni
  journal, ni front (garde `install_key_stays_in_apps_module`). Fichier absent : créé ; contenu
  invalide : remplacé (toutes les lignes deviennent « à confirmer », ce qui est sûr) ; erreur
  d'E/S transitoire : rien n'est réécrit, les lignes sont « à confirmer » jusqu'au prochain accès
  réussi. Sceau invalide (archive d'une autre installation ou fabriquée, clé perdue) : lancement
  refusé, icône jamais envoyée au front, nouvel accord dans Réglages. Le libellé n'est pas scellé.
- Icône : lue **après** l'accord seulement, en Rust pur (`apps/icon.rs`, seul fichier qui utilise
  `object` et `ico`, garde `pe_and_icon_parsing_stay_in_icon_module`), lectures bornées avant
  allocation (64 Kio d'en-têtes, 16 Mio de ressources, 1 Mio par image, 4096 entrées de tables,
  3 images essayées, descente fixe de trois niveaux sans récursion). Dimensions (256 px au plus),
  palette et blocs PNG contrôlés avant tout décodage ; PNG reconstruit sans bloc annexe compressé
  (`iCCP`, `zTXt`, `iTXt`…) ; décodage sous `catch_unwind`, délai de 2 s, une seule extraction à la
  fois, hors du fil principal. La WebView ne reçoit que des pixels réencodés en PNG par Homebase
  (48 px au plus, 16 Kio au plus, scellés), en base64 revalidé par le front, liés au seul `src`
  d'un `<img>` (CSP `img-src 'self' data:`, aucun `bypassSecurityTrust*`, aucun `innerHTML`).
  Échec : pastille avec l'initiale.
- Restauration : tous les `CHECK` de toutes les tables sont revérifiés par SQLite (`quick_check`
  sur une copie privée en écriture ; spec backup-restore-checks) ; une ligne forgée mais bien
  formée reste protégée par le sceau.
- Risques acceptés :
  - R5 : surface résiduelle d'un XSS (lancer, renommer ou retirer des programmes déjà autorisés,
    ouvrir des dialogues refusables), bornée par la fenêtre active exigée, l'anti-rafale et les
    dialogues limités.
  - R8 : défaut dans `object`, `ico`, `png` ou `fdeflate` (dont leur `unsafe` interne) déclenché par
    un exécutable forgé ; l'analyse n'a lieu qu'après l'accord d'exécuter ce même fichier, les
    entrées sont bornées et contrôlées avant chaque appel, `cargo audit` tourne en CI.
  - Risque connu (revue de fin de phase 3, 2026-12-29) : la restauration interne (`backup_restore { kind: 'internal' }`) n'ouvre aucun dialogue natif. Un front compromis (XSS) peut restaurer l'archive quotidienne de la veille. Les lignes scellées par la même clé d'installation reviennent « prêtes » : un programme que Marius avait retiré peut donc être ressuscité sans dialogue natif. Décision de Marius (R1 = a, 2026-12-29) : ajouter une confirmation native avant toute restauration ; suivi dans la ROADMAP, phase 3 : « confirmation native avant toute restauration, suivi de la revue de fin de phase 3 ».
  - Hors modèle : logiciel malveillant local aux droits de Marius.

## Objectifs (spec goals-widget)

*Amendement (spec `docs/specs/goals-widget.md`, acceptée le 2026-12-29, branche `phase-3-goals`)*.

- Six commandes `goal_*` (`goal_list`, `goal_create`, `goal_update`, `goal_add_progress`,
  `goal_set_archived`, `goal_delete`), seul SQL sur la table `goals` (`data/goals.rs`, garde
  `goal_sql_stays_in_data_goals`) ; aucune permission de plugin, aucun chemin, URL ni SQL venu du
  front. Entrées bornées avant le disque : UUID, longueurs en points de code (titre 200, étiquette
  32, unité 24), entiers 0 à 10¹² (cible 1 à 10¹²), date murale stricte, `delta` borné sans
  débordement, 200 objectifs au plus. Texte sans caractère de contrôle ni de mise en forme (bidi,
  U+200B…U+200F, U+FEFF) refusé à l'écriture, isolé à l'affichage (`<bdi>`, `isolate()`).
- Ligne forgée : la restauration refuse l'archive (`IntegrityFailed`) si une ligne `goals` sort
  des `CHECK` de V11 (vérification générique de toutes les tables, spec backup-restore-checks) ou
  a un type faux (`integrity_check`, étape 1). En défense en profondeur, `goal_list` lit chaque
  ligne séparément : une ligne hors `CHECK`, ou dont un texte n'est pas de l'UTF-8 valide
  (octets lus par `CAST(… AS BLOB)`, une ligne forgée passe les `CHECK`), est écartée sans
  faire échouer la liste ; seul le nombre de lignes écartées est journalisé, jamais de contenu.
  Le front revalide chaque DTO (`goal-wire.ts`).
- Toute colonne `TEXT` en UTF-8 invalide ou démesurée fait refuser l'archive (spec
  backup-restore-checks) ; la lecture tolérante ne reste que dans `goal_list` (C2).
- Risque accepté : un XSS peut modifier ou supprimer des objectifs (`goal_update`, `goal_delete`,
  `goal_add_progress`), sans sauvegarde préalable, comme pour les tâches et les habitudes. Aucune
  donnée secrète ; les objectifs sont absents de l'export JSON de configuration.
