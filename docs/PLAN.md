# PLAN : Homebase (dashboard perso, application Windows)

## 1. Objectif et contraintes
Application de bureau **Windows** mono-utilisateur, personnalisable (grille drag & drop), avec widgets : TODO, habits, timers/alarmes, pomodoro/suivi de temps, rappels (dates + récurrence), calendrier agrégé, raccourcis (liens et applications), notes, météo, RSS, recherche, budget/comptes, objectifs (manuels), statut de services, puis page « Ressources » (mini-blog), GitHub et ressources système (basse priorité).

Choix structurants (décidés avec Marius, 16/10/2026) :
- **Tauri 2 dès le départ** (et non en fin de projet) : le front Angular tourne dans une fenêtre Windows native.
- **Vraie base de données** plutôt que des fichiers JSON : SQLite embarquée dans l'application (voir §3).
- **Application utilisée uniquement sur le PC de Marius** : pas de serveur, ni Spring Boot, ni PostgreSQL, ni Docker. Tout tourne dans l'application Tauri.
- **MVP fonctionnel d'abord**.

Ce que Tauri simplifie :
- Rappels : un planificateur dans l'application (Rust) + notifications natives + icône dans la zone de notification + démarrage automatique. Plus besoin de Web Push ni de backend pour qu'ils sonnent. Limite : le PC doit être allumé et l'application lancée (réduite dans la zone de notification).
- RSS et sondes de services : les requêtes partent du code Rust, donc pas de CORS, et le NAS du réseau local est joignable depuis le PC.
- Raccourcis vers des applications locales : possibles via des commandes Rust (`app_launcher_*`) : programmes `.exe` choisis dans un sélecteur natif et autorisés par un dialogue natif, scellés par un HMAC sous une clé d'installation, lancés sans shell ni argument, icône lue dans l'exécutable et réencodée en PNG par le Rust (spec app-launchers).

Ce que Tauri complique :
- Toolchain Windows : Rust (cible MSVC), outils de build C++ de Visual Studio et WebView2 (déjà présent sur Windows 11).
- Les agents Claude doivent écrire un peu de Rust (commandes Tauri, planificateur) : à confier à Sonnet avec spec, ou à Opus pour la conception.

## 2. Stack retenue
| Couche | Choix | Pourquoi / alternative |
|---|---|---|
| Shell desktop | Tauri 2 (Rust) | Léger, notifications natives, tray, autostart, lancement d'apps |
| Front | Angular 21 (zoneless, signals, Vitest) | Stack déjà maîtrisée |
| UI | Tailwind 4 + PrimeNG, direction visuelle inspirée de GitHub (Primer) | Composants prêts, thèmes clair/sombre ; tokens `--hb-*`, preset PrimeNG maison, patterns : voir `docs/DESIGN.md` (décidé le 20/10/2026) |
| Grille | angular-gridster2 **21.0.1 épinglé** (repli : gridstack 14 + `gridstack/dist/angular`) | Vérifié le 20/10/2026 : 21.x a `@angular/core ^21` en peerDependency (22.x vise Angular 22, ne pas monter). Intégré en phase 1 derrière `core/dashboard/grid-adapter.ts`, tests verts en zoneless ; comportement réel à confirmer à la main (issue #916). Mode `fit` : 12 × 8 fixes (spec dashboards-sidebar). |
| Calendrier | Schedule-X ou FullCalendar | Comparer en phase 2 (ADR). *Amendement (spec calendar, 2026-11-21)* : FullCalendar 7.1.5 (vue Mois, chargée à la demande) ; Agenda rendu par nous (D11). |
| Base locale (MVP) | SQLite via `tauri-plugin-sql` | Migrations versionnées intégrées, aucun serveur à installer. *Amendement (spec typed-data-commands, 2026-11-25)* : le plugin n'applique plus que les migrations au démarrage, côté Rust seulement ; le front passe par des commandes Rust typées (ADR-002 O3). |
| Images (MVP) | Fichiers dans le dossier de données de l'app, chemin en base | Évite les blobs géants en base. *Amendement (ADR-005, 2026-12-30)* : affichées par une adresse `blob:`, seul ajout à la CSP (`img-src`) |
| Dates et récurrence | Front : `temporal-polyfill` (Temporal, natif dans WebView2). Rust : `jiff` + crate `rrule` (épinglée) derrière `time/engine.rs`, seul moteur d'expansion, exposé par les commandes `time_expand` / `time_validate` | Sous-ensemble RFC 5545, vecteurs de test partagés TS/Rust : voir ADR-003. Exception : la prochaine échéance d'une TODO répétée (date sans heure, sans notification) est calculée par `core/time/date-rule.ts` (ADR-003 §3.9, spec todo-details). |
| Timers | Web Worker (UI) + horloge Rust (rappels) | Fiable même fenêtre réduite. *Amendement (spec timers-reminders, 2026-11-16)* : échéances tenues par le planificateur Rust (`time_sessions`), affichage recalculé depuis `CLOCK` quand la fenêtre est visible ; pas de Web Worker (spec timers-reminders D7). |
| Notifications | `tauri-plugin-notification`, tray, `autostart` | Natif Windows. *Amendement (spec timers-reminders, 2026-11-16)* : depuis le Rust uniquement, son explicite (un toast sans nom de son est muet). |
| HTTP sortant | `reqwest` 0.13.5 (`default-features = false`, feature `native-tls` : TLS de Windows), module Rust `net`, appelé uniquement par des commandes dédiées | Pas de `tauri-plugin-http` ni de réseau depuis le front (CSP inchangée) ; rustls par défaut écarté (aws-lc exige NASM sous Windows). Voir `docs/specs/weather-widget.md` (décidé le 21/10/2026). *Amendement (spec http-client, acceptée le 2026-12-10)* : phase 3 : résolveur DNS gardé (refus de toute adresse non publique), redirections revalidées à chaque saut (3 au plus, jamais vers http), espacement par hôte et `Retry-After` par hôte ; cibles utilisateur dans `net_targets` (Rust seulement) consenties par un dialogue natif à l'ajout et à toute modification d'adresse ; flux par `feed-rs` 3.0.0 sans `sanitize`, texte brut seulement, filtre par source et historique en base, intervalle réglable (15 à 120 min) ; sondes TCP, HTTP (en clair permis vers le LAN) et Minecraft ; LAN sur IP littérale seulement. Dialogue de consentement : `TaskDialogIndirect` via `windows-sys` (« Annuler » par défaut, N19). Voir `docs/specs/http-client.md`. |
| Sauvegarde et fichiers natifs | `tauri-plugin-dialog` (dialogues ouverts par Rust uniquement, aucune permission JS ; ESLint `no-alert` car son script injecté remplace `alert`/`confirm`) ; `rfd` direct pour le message natif de démarrage bloqué ; archives `zip` 9 ; accès Rust à la base via `sqlx` 0.9 (même version que `tauri-plugin-sql` 2.7) *Amendement (lot dépendances, 2026-12-29)* : passage de sqlx 0.8 à 0.9 ; une seule `libsqlite3-sys` 0.40 (SQLite 3.54.1) ; chaînes SQL dynamiques via `sqlx::AssertSqlSafe` (constantes et identifiants de confiance entre guillemets) ; | Voir `docs/specs/backup-restore.md` |
| Lancement d'applications | Commandes Rust `app_launcher_*` (module `apps`), `std::process::Command` (CreateProcessW, sans shell) ; `hmac` 0.12 (sceau de consentement), `getrandom` 0.3 (clé d'installation), `object` 0.41 (`read_core`, `pe`, `unaligned`) et `ico` 0.6 (icône de l'exécutable, lectures bornées), `base64` 0.22 | Aucun plugin de lancement. Voir `docs/specs/app-launchers.md` (acceptée le 2026-12-29) |
| Mise à jour | `tauri-plugin-updater` (binaires signés) | Phase finitions |
| CI | GitHub Actions, runner `windows-latest` | Build de l'installateur |

## 3. Données : SQLite embarquée
**Fait établi** : `tauri-plugin-sql` (basé sur sqlx) gère SQLite, MySQL et PostgreSQL, choisis par option de compilation, avec des migrations versionnées exécutées en transaction.

**Décision : SQLite, définitivement pour un usage solo sur un PC.** C'est une vraie base relationnelle (requêtes, relations, transactions, images référencées par chemin), sans service à installer, à démarrer ni à sauvegarder à part : un seul fichier. PostgreSQL ou MySQL demanderaient un serveur à faire tourner en permanence sur le PC, sans bénéfice pour un seul utilisateur.

**Flyway** : outil Java pensé pour un serveur applicatif. Il n'a pas de rôle ici : les migrations sont gérées par `tauri-plugin-sql` (versionnées, exécutées en transaction au démarrage). On garde la même discipline : fichiers `V1__init.sql`, `V2__…` immuables, une nouvelle migration par changement.

**Couche d'accès** : le front ne parle qu'à des interfaces `Repository` (dossier `data/`). Si un jour le stockage change (autre moteur, synchronisation), les widgets ne bougent pas.

**Sauvegardes** : copie automatique du fichier de base et du dossier d'images (par exemple vers le NAS), conservation des N dernières versions.

**Export/import** : sauvegarde de la base + dossier d'images (archive zip), JSON versionné pour la configuration seule ; jamais de secrets dedans.

## 4. Architecture
```
repo/
  apps/desktop/        Tauri (src-tauri : commandes Rust, migrations, planificateur, capacités)
  apps/web/            Angular (shell, widgets, data/, core/)
  docs/                PLAN, ROADMAP, DELEGATION, adr/
  .claude/             agents, settings
```
Front : `core/` (thème, grille, notifications), `data/` (repositories), `widgets/<nom>/` (un dossier par widget).

Navigation : barre verticale à gauche, plusieurs tableaux de bord (`/dashboards/:id`) d'une grille de 12 × 8 cellules qui ne défile jamais (`docs/specs/dashboards-sidebar.md`). `npm run dev` utilise l'identifiant `fr.mariusdev.homebase.dev` et le nom « Homebase Dev » (base, sauvegardes et démarrage automatique séparés) ; `npm run tauri dev` et `cargo tauri dev` sont proscrits. Chaque tableau a un thème de cartes (fond et en-tête, palette pastel fermée de douze teintes), stocké en JSON versionné dans `dashboards.theme` (V5) et exporté (`formatVersion` 3) (`docs/specs/dashboard-theme.md`).

### Contrat Widget
Chaque widget déclare : `id`, `title`, `icon`, composant principal, tailles min/défaut, schéma de configuration (typé), éventuelle entrée calendrier (`CalendarSource`), ses permissions (réseau, notifications, lancement d'apps). Chargement en lazy-loading. Aucun widget n'en importe un autre ; ils communiquent via des services du `core/`.

### Temps
UTC + fuseau IANA ; récurrence en RRULE ; planificateur Rust qui recalcule la prochaine échéance au démarrage (rattrapage des rappels manqués pendant que le PC était éteint) ; tests obligatoires sur changements d'heure.

## 5. Widgets : notes de conception
- **TODO** : ligne compacte (case, marqueur « Important », titre, échéance relative, indicateurs, bouton de détail) qui s'adapte à la largeur de la carte ; fiche dans le widget (titre, « Important », description, échéance, répétition) enregistrée au fil de l'eau ; cocher une tâche répétée avance son échéance, sans historique (`docs/specs/todo-details.md`).
- **Calendrier** : agrège les `CalendarSource` (rappels, TODO datées, habits, objectifs). *Amendement (spec goals-widget, 2026-12-29)* : les objectifs ouverts qui ont une échéance y figurent (toute la journée, ton `attention` ; en retard, reportés sur aujourd'hui en `danger`), par `goals.calendar-source.ts`.
- **Timers/pomodoro** : session « en cours depuis X » cliquable (détail + historique) ; historique en base ; reprise correcte après fermeture. *Amendement (spec timers-reminders, 2026-11-16)* : pas de pause ni d'enchaînement automatique en v1 (M3, M4).
- **Habits** : distinct de la TODO ; inclut des rappels de mise à jour périodique (ex. solde des comptes). *Amendement (spec habits, 2026-11-17)* : jours précis ou N fois par semaine, coche par jour, séries ; un rappel par habitude, muet si le jour est coché (spec habits).
- **Objectifs** : entièrement manuels (progression éditable, durée définie), étiquette libre (ex. SkyBlock). Aucune dépendance à une API de jeu. *Amendement (spec goals-widget, 2026-12-29)* : valeur actuelle / cible entières avec unité libre, atteint à la cible ; échéance facultative (date murale) affichée dans le Calendrier ; une étiquette libre, filtre propre à chaque widget ; objectifs globaux, archivables ; sans historique ; table `goals` (V11) lue et écrite par six commandes Rust `goal_*` seulement, dans la sauvegarde et non dans l'export JSON ; lecture tolérante ligne par ligne, archive refusée à la restauration si une ligne sort des `CHECK` (`docs/specs/goals-widget.md`).
- **Budget/comptes** : saisie manuelle et import CSV ; automatisation bancaire reportée (GoCardless fermé aux nouveaux comptes depuis juillet 2025, Powens sur devis, autres non vérifiés).
- **Météo** : Open-Meteo (sans clé, usage non commercial, attribution CC BY 4.0) ; géocodage inclus ; requêtes par commandes Rust dédiées, cache en mémoire (spec : `docs/specs/weather-widget.md`).
- **RSS** : récupération côté Rust ; vérifier d'abord que ses sources ont des flux. *Amendement (spec http-client, 2026-12-10)* : récupération côté Rust (`feed_fetch`, cible consentie) ; texte brut (titre, extrait, auteur, date, lien), ni image ni HTML ; filtre par source (auteurs, mots du titre) et historique de 200 articles par source ; URL du flux saisie (pas d'autodécouverte en v1) ; actualisation réglable (15, 30, 60 ou 120 min, défaut 30). Premier usage : forum Hypixel (XenForo, 20 articles par flux). Widget : 1 à 10 flux consentis par instance, fusionnés (50 articles), filtre édité dans le panneau du widget (partagé par source), articles ouverts dans le navigateur par `UrlOpener`, sans état lu/non lu en v1 (`docs/specs/rss-widget.md`).
- **Statut de services** : sondes HTTP/TCP côté Rust, y compris le NAS local. *Amendement (spec http-client, 2026-12-10)* : sondes TCP (connexion seule), HTTP (statut et latence, corps jamais lu ; HTTP en clair permis vers le réseau local, cas du NAS) et Minecraft Java (MOTD, joueurs, version, latence, en texte brut) côté Rust (`probe_run`) ; NAS par son adresse IP (`192.168.0.253`), consenti explicitement ; boucle locale interdite. Widget : sondes consenties choisies par instance (20 au plus), 2xx à 4xx en ligne, 5xx dégradé, icône de forme + couleur + texte, actualisation réglable (1, 2, 5 ou 15 min, défaut 2), en pause fenêtre masquée ; pas de notification en v1 (`docs/specs/service-status-widget.md`).
- **Raccourcis** : liens URL (widget Raccourcis) et applications locales (widget Applications). *Amendement (spec app-launchers, 2026-12-29)* : widget `apps` (permission `launch-apps`) qui lit la liste et lance, sans jamais ouvrir de dialogue natif ; la liste (30 programmes au plus) se gère dans Réglages › Applications : sélecteur de fichier Windows ouvert par le Rust, `.exe` sur disque local seulement, dialogue natif de consentement (« Annuler » par défaut), empreinte taille + date revérifiée à chaque lancement, aucun argument, jamais en administrateur ; icône de l'application lue dans l'exécutable par un analyseur Rust borné, puis réencodée en PNG de 48 px au plus ; table `app_launchers` (V10) en Rust seulement, hors export JSON (`docs/specs/app-launchers.md`).
- **Recherche** : barre unique multi-sources (raccourcis, ressources, plus tard TODO/notes), puis moteur web.
- **Ressources (phase 4, réordonnée le 2026-12-29)** : mini-blog perso. Article en Markdown (titres, paragraphes, liens, images), catégories hiérarchiques + tags, recherche plein texte (MiniSearch) dans la barre globale. Rendu assaini (DOMPurify, CSP) ; images redimensionnées avant stockage. *Amendement (ADR-005 et spec resources, 2026-12-30)* : enregistrement automatique ; liens vers d'autres articles ; avertissement avant tout lien externe, avec choix mémorisé par adresse exacte ; images écrites en WebP (GIF gardés tels quels) dans `images\`, effacées 30 jours après n'être plus citées. Dépendances chargées à la demande : `marked` 18, `dompurify` 3, `minisearch` 7. Voir `docs/adr/005-resources.md` et `docs/specs/resources.md`.
- **GitHub / ressources système** : plus tard ; jeton GitHub stocké dans le coffre du système (pas dans la base ni le front).

## 6. Sécurité
- **Tauri** : capacités au strict minimum (aucune permission `sql:*` : le front passe par des commandes Rust typées, *amendement (spec typed-data-commands, 2026-11-25)*, auparavant `sql:allow-execute` ; plugin d'ouverture limité aux schémas d'URL http(s) ; aucun plugin de lancement : *amendement (spec app-launchers, 2026-12-29)* les applications se lancent par des commandes Rust, `std::process`, sans permission `shell:*`, `process:*`, `fs:*` ni `dialog:*`), CSP stricte, aucune page distante chargée dans la fenêtre principale.
- **Requêtes sortantes** (météo, RSS, sondes) : uniquement depuis le Rust (module `net`), jamais depuis le front. Liste d'hôtes autorisés ; refus des IP privées, sauf une liste explicite pour le NAS ; timeouts et taille maximale. Phase 1 (météo) : deux hôtes Open-Meteo fixés en dur, HTTPS seul, sans redirection ni proxy ; le filtrage des IP privées arrive en phase 3 (`OutboundHttp`). *Amendement (spec http-client, 2026-12-10)* : phase 3 (`docs/specs/http-client.md`) : toute connexion publique passe par un résolveur qui refuse les adresses non publiques ; IP littérales et redirections revérifiées à chaque saut ; le front ne passe qu'un identifiant de cible consentie (dialogue natif, à l'ajout comme à la modification), jamais une URL ; le réseau local n'est joignable que par des sondes vers une IP consentie ; aucun client TLS affaibli ; aucun contournement de défi anti-robot.
- **Secrets** : jamais dans le dépôt, le front ni les exports ; coffre du système (Windows Credential Manager).
- **Contenu** : tout Markdown et tout flux RSS sont assainis avant affichage.
- **Mises à jour** : binaires signés (clé privée hors dépôt).
- **Dépendances** : Dependabot + `cargo audit` et `npm audit` en CI.
- **Claude Code** : règles `deny` sur `.env*`/`secrets/`, pas de `git push` par défaut. Le sandbox n'existe pas sous Windows natif : voir KICKOFF pour l'alternative. Les règles `Read` seules n'arrêtent pas un sous-processus.

## 7. Skills et plugins Claude Code
Les agents du kit suffisent pour démarrer. Plugins officiels optionnels : `security-guidance` (dès qu'il y a du réseau et du Rust), `frontend-design`, `code-review`, `hookify` plus tard. Éviter d'en empiler (chaque plugin consomme du contexte).

## 8. Points à vérifier avant ou pendant la phase 0
1. ~~angular-gridster2 sur Angular 21 (sinon gridstack).~~ Fait : 21.x épinglé, voir §2.
2. Schedule-X vs FullCalendar (récurrence, vues, thèmes). *Amendement (spec calendar, 2026-11-21)* : fermé par l'ADR-004.
3. Toolchain Windows installée (Rust MSVC, Build Tools C++, WebView2) et version de Rust compatible avec `tauri-plugin-sql` (Rust 1.90 ou plus d'après la doc).
4. Environnement de travail de Claude Code : Windows natif (sans sandbox) ou WSL2 (voir KICKOFF).
5. Disponibilité de flux RSS pour les sources choisies. Fait pour Hypixel (3 flux XenForo, spec http-client §1.4).
6. Accès à Opus sur ton plan (sinon `architect`/`reviewer` passent en Sonnet).

## 9. Limites assumées (usage solo, PC uniquement)
- Pas de rappel quand le PC est éteint ou l'application fermée : au prochain lancement, les rappels manqués sont rattrapés et signalés. *Amendement (spec timers-reminders, 2026-11-16)* : rattrapage : une notification par rappel (dernière occurrence manquée), fenêtre de 7 jours, au-delà visible dans le widget.
- Pas d'accès depuis un téléphone ni un autre ordinateur. Si ce besoin apparaît un jour, il faudra rouvrir la question d'un serveur ou d'une synchronisation (ADR dédié) ; l'architecture `Repository` permet de le faire sans réécrire les widgets.
