# Spec : client HTTP sortant en Rust (`OutboundHttp`) : liste d'hôtes, anti-SSRF, exception NAS, sondes (dont Minecraft)

- **Statut** : **acceptée le 2026-12-10** ; décisions N1 à N16 validées par Marius, avec amendements N5, N12, N13, N16 (§17). Les deux décisions nées de l'amendement N12 (sonde Minecraft) sont **validées par Marius le 2026-12-10** telles que recommandées : N17 = a (pas de SRV), N18 = a (MOTD, version, joueurs, latence ; ni icône ni noms de joueurs). Aucun lot n'est plus bloqué.
- **Date** : 2026-11-25 (complément du même jour : premier usage réel, forum Hypixel, §1.4) ; **révision du 2026-12-10** : décisions de Marius, amendements N5/N12/N13/N16, sonde Minecraft (§7.5), page Réglages « Accès réseau » avec ajout et modification (§5.7), réglage de l'intervalle d'actualisation (§8.7), état du code après O3 (couplages §20 résolus).
- **Auteur** : architect (Opus)
- **Destinataire** : `implementer` (Sonnet), en **cinq lots** (§15) : OH1 (cœur `net`), OH2 (liste autorisée, consentement, page Réglages), OH3 (flux RSS/Atom, filtre, historique, réglage d'intervalle), OH4 (sondes TCP et HTTP), OH5 (sonde Minecraft). Chaque lot lit aussi `CLAUDE.md` (Sécurité, Conventions), `docs/specs/weather-widget.md` §6 (module `net` existant), `docs/adr/001-widget-contract.md` §3.8, `docs/adr/002-data-layer.md` (O3 fait) et `docs/specs/typed-data-commands.md` (réalisée : modèle des commandes de données, §20) ; OH2 lit `docs/DESIGN.md` (page Réglages).
- **ROADMAP** : phase 3, « (O) Spec du client HTTP sortant en Rust (liste d'hôtes, anti-SSRF, exception NAS) ». Prépare « (S) Widget RSS » et « (S) Statut de services ».
- **Hors périmètre** : l'interface des widgets RSS et Statut (disposition, états, i18n détaillé), qui fera l'objet de mini-specs (§15.7) ; l'état lu/non lu ; GitHub (phase 6, seuls les principes de §10 sont fixés ici) ; Minecraft Bedrock (protocole UDP différent) et le « ping hérité » des serveurs Java antérieurs à 1.7.

> Règle : ne pas improviser. Si une supposition (§1.3) se révèle fausse, si une dépendance ne compile pas, ou si un critère ne peut pas être tenu sans s'écarter de cette spec, **s'arrêter et rapporter**.

---

## 0. En bref

1. Le front ne passe **jamais** d'URL ni d'hôte au moment d'une requête : il passe l'**identifiant** d'une cible (`net_targets`) que le Rust a validée et que Marius a **consentie dans une boîte de dialogue native** ouverte par le Rust (un script injecté ne peut pas cliquer dessus). Le dialogue s'ouvre à l'ajout **et** à toute modification de l'hôte, du port ou du protocole d'une cible ; un simple changement de libellé n'en ouvre pas (N1, N13).
2. Toute connexion publique passe par un **résolveur DNS gardé** : chaque adresse résolue est classée (§6.1) ; une seule adresse non publique fait refuser toute la résolution. reqwest se connecte aux adresses mêmes qui ont été vérifiées (pas de fenêtre de rebinding). Les IP littérales, qui ne passent pas forcément par le résolveur (S1), sont vérifiées par la politique d'URL avant l'envoi, à **chaque saut** de redirection (redirections gérées à la main, 3 au plus, jamais de https vers http). Les cibles **publiques** sont en `https` seulement (N2).
3. Le réseau local n'est joignable que par des **sondes** vers une **IP littérale privée + port + protocole** consentie une par une : TCP (connexion seule), HTTP **en clair permis** ou HTTPS (statut + latence, aucun corps lu ; certificat toujours vérifié en HTTPS, aucun client TLS affaibli : N5), Minecraft (§7.5) ; jamais par un flux ; boucle locale, link-local (dont 169.254.169.254) et multicast toujours refusés. Cas réel : le NAS de Marius (OpenMediaVault et Nextcloud), joignable seulement en HTTP à `192.168.0.253`.
4. Les flux RSS/Atom/JSON Feed sont lus en flux borné (4 Mio), pré-analysés (profondeur, DTD interne, attributs), analysés par `feed-rs` 3.0.0 (quick-xml 0.42, corrigé des RUSTSEC-2026-0194/0195), et réduits à du **texte brut** borné, **auteur compris** : le front n'affiche que par interpolation, aucun `innerHTML`, aucune image distante, CSP inchangée. Un **filtre par source** (auteurs autorisés, mots du titre) est appliqué côté Rust, et les articles déjà vus sont **conservés en base** (200 par source), car les flux XenForo n'en donnent que 20 (§9.6, §9.7).
5. Débit prudent : intervalle d'actualisation des flux **réglable** dans Réglages « Accès réseau » (15, 30, 60 ou 120 min, défaut 30, réglage global stocké côté Rust : N16 amendé, §8.7) ; « Actualiser » : 2 min au plus souvent ; **et**, toujours prioritaires, 60 s entre deux requêtes vers le même hôte, `Retry-After` appliqué à tout l'hôte, recul après échecs ; un défi Cloudflare est détecté et n'est jamais contourné (§8).
6. **Sonde Minecraft** (Java Edition, « Server List Ping ») : handshake + demande d'état sur TCP, réponse JSON non fiable analysée en Rust avec des bornes strictes ; renvoie au front, **en texte brut**, la description (MOTD) aplatie, la version, les joueurs connectés/max et la latence ; jamais l'icône du serveur (§7.5, N17, N18). Cas réel : `mc.hypixel.net`.
7. Une page Réglages « Accès réseau » liste toutes les cibles, permet d'en **ajouter**, d'en **modifier** (adresse, port, protocole, libellé) et d'en **retirer**, et porte le réglage d'intervalle (§5.7).
8. Aucun secret en phase 3. Les jetons futurs (GitHub) seront lus côté Rust dans le gestionnaire d'identifiants Windows, attachés seulement à un `Endpoint` fixe, jamais renvoyés au front ni stockés en base ou en export (§10, principes validés : N14).

---

## 1. Contexte

La météo (phase 1) a posé un module Rust `net` minimal : client reqwest unique (`native-tls`, TLS ≥ 1.2, HTTPS seul, aucune redirection, aucun proxy, timeouts, taille max lue en flux, 4 requêtes simultanées), hôtes fixés par l'énumération fermée `Endpoint` (deux hôtes Open-Meteo), commandes dédiées, aucune permission `http:*`, CSP `connect-src` locale. Sa spec (§3.1) annonce la reprise en phase 3 : variante dynamique, résolveur qui refuse les IP privées sauf liste NAS, limites par usage.

La phase 3 apporte deux nouveautés de nature différente :
- **des hôtes choisis par l'utilisateur** (un flux RSS est une URL saisie) : la liste d'hôtes ne peut plus être fixée au code ;
- **une cible volontairement privée** (le NAS) : la règle « refuser les IP privées » doit admettre une exception sans rouvrir la SSRF.

Elle suit le chantier O3 de l'ADR-002 (spec `typed-data-commands`, **réalisé**, PR #38 en attente de fusion) : le front n'a plus aucune permission `sql:*` ni paquet SQL, toutes les données passent par des commandes Rust typées (`src/data/` côté Rust, `data/tauri/` côté front). C'était le prérequis posé par Marius : « avant tout contenu externe ». Les tables de cette spec suivent ce modèle (§12, §20).

### 1.1 Faits vérifiés (sources consultées le 2026-11-25, mises à jour le 2026-12-10)

| # | Fait | Source |
|---|---|---|
| F1 | `Cargo.toml` : `reqwest = { version = "0.13.5", default-features = false, features = ["native-tls"] }`, `tokio` avec la seule feature `sync`, `sqlx` 0.8 (`sqlite`, `runtime-tokio`), `serde_json`, `sha2`, `jiff`, `chrono` (`std`), `rfd` 0.16, `tauri-plugin-dialog` 2.8.3 | lecture du dépôt (2026-12-10) |
| F2 | `src/net/mod.rs` (inchangé depuis la phase 1) : `NetClient { client: Option<reqwest::Client>, permits: Semaphore(4) }`, `Endpoint` (2 variantes), `check_url`, `check_response`, `ChunkSource`, `read_limited`, `classify` (journalise le genre seulement, jamais l'URL) ; client construit avec `https_only(true)`, `Policy::none()`, `connect_timeout(5 s)`, `timeout(10 s)`, `user_agent("Homebase/<version>")`, `no_proxy()`, `referer(false)`, `tls_version_min(TLS_1_2)`, `tls_backend_native()` | lecture du dépôt |
| F3 | `capabilities/default.json` (après O3) : **79** permissions d'app (`allow-…`) + `opener:allow-open-url` (portée `https://*`, `http://*`, refus des URL contenant un guillemet ou une espace) ; **aucune** permission `sql:*`, `http:*`, `dialog:*`, `fs:*`, `shell:*`, `process:*`, `core:*`. `capability_tests.rs` vérifie : liste exacte de `default.json` (`main_window_permissions_are_exactly_the_expected_ones`) et de `debug.json` (`debug_capability_is_exact`), CSP en chaîne exacte (`csp_is_exact`), `no_sql_plugin_permission`, `no_http_plugin_permission`, `cargo_toml_has_no_http_plugin`, `front_has_no_sql_plugin_package`, `no_dialog_fs_process_or_shell_permission`, `dialog_plugin_exposes_nothing_to_the_front`, compteurs par domaine (`schedule_commands_add_no_plugin_permission` : 12 + 7 ; TC2 : 18 ; TC3 : 5 + 6 + 14), `permissions_folder_only_holds_autogenerated`, `no_runtime_capability_is_added` | lecture du dépôt (2026-12-10) |
| F4 | CSP (`tauri.conf.json`) : `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'none'` | lecture du dépôt ; `csp_is_exact` |
| F5 | Dialogues natifs ouverts depuis le Rust uniquement (`backup/dialogs.rs`, `tauri_plugin_dialog` + `rfd`), stubs sous `cfg(test)` (un binaire de test qui lie `rfd` meurt, S11 de backup-restore), appels bloquants exécutés dans `spawn_blocking` | lecture du dépôt |
| F6 | Migrations `V1` à **`V8`** (`V8__habits.sql`), enregistrées dans `src/db.rs` (`migrations()`, test `registered_migrations_match_files_exactly`) et dans `migrations/checksums.json` ; style de V8 : tables `STRICT`, `CHECK` de forme sur `id` (36 caractères `[0-9a-f-]`) et sur les instants (`GLOB` + `strftime`), commentaire d'en-tête « lues et écrites QUE par les commandes Rust ». `backup/sqlite.rs` : `supported_schema_version()` = max des migrations, testée à 8 ; `backup/validate_tests.rs` : un test `expected_schema_of_version_N_matches_a_real_database` par version. `time::clock::Clock` (`SystemClock`, `FixedClock`), `time::formats::format_instant` (`YYYY-MM-DDTHH:MM:SS.sssZ`) ; front : `parseWebUrl` (`core/system/web-url.ts`), `hasInstantShape` (`data/time-formats.ts`) | lecture du dépôt (2026-12-10) |
| F7 | `feed-rs` **3.0.0** (2026-09-27, MIT, non retirée) : RSS 0.9x/1.0/2.0, Atom, JSON Feed ; dépendances `quick-xml 0.42.0` (feature `encoding`), `chrono`, `mediatype`, `regex`, `url`, `uuid`, `serde_json`, `siphasher` ; `ammonia` **optionnelle** derrière la feature `sanitize` | https://crates.io/api/v1/crates/feed-rs ; https://docs.rs/crate/feed-rs/3.0.0/source/Cargo.toml.orig |
| F8 | Couche XML de feed-rs : `NsReader` ; les événements DOCTYPE sont **ignorés** ; les entités non prédéfinies (`&foo;`, `&nbsp;`) **ne sont pas développées** (gardées littérales) ; **aucune limite de profondeur** ; encodage tiré de la déclaration XML | https://raw.githubusercontent.com/feed-rs/feed-rs/master/feed-rs/src/xml/mod.rs |
| F9 | `quick-xml` : RUSTSEC-2026-0194 (temps quadratique, attributs en double) et RUSTSEC-2026-0195 (allocation non bornée des déclarations d'espace de noms, `NsReader`) corrigés en **0.41.0** ; dernière version 0.42.0 (2026-08-22), déjà présente dans `Cargo.lock` | https://rustsec.org/packages/quick-xml.html ; …/advisories/RUSTSEC-2026-0194.html ; …/RUSTSEC-2026-0195.html ; crates.io ; `Cargo.lock` |
| F10 | `ammonia` 4.2.5 (2026-11-13) : **10 avis RUSTSEC**, dont 5 en 2026 (mXSS SVG/MathML : 2026-0533, 2026-0193, 2026-0213 ; CSS `url` : 2026-0373) ; 2026-0533 corrigé en 4.2.5 / 4.1.9 / 3.3.5 | https://rustsec.org/packages/ammonia.html ; …/RUSTSEC-2026-0533.html ; crates.io |
| F11 | Aucune page RUSTSEC pour `feed-rs` ni pour `html2text` (404) au 2026-11-25 | https://rustsec.org/packages/feed-rs.html ; …/html2text.html |
| F12 | `rss` 2.1.2 (2026-09-10) : RSS seul (Atom dans une autre crate) ; `html2text` 0.17.4 (2026-10-18) | crates.io |
| F13 | reqwest 0.13.5 : `ClientBuilder::dns_resolver<R: IntoResolve>`, trait `dns::Resolve { fn resolve(&self, name: Name) -> Resolving }` (« un port explicite dans l'URL remplace celui des `SocketAddr` résolues ») ; `redirect::Policy::{none, limited, custom}` ; `no_proxy()` désactive aussi le proxy système ; `tls_danger_accept_invalid_certs` (faux par défaut) ; `read_timeout`, `pool_idle_timeout` (90 s par défaut), `no_gzip()` | https://docs.rs/reqwest/0.13.5/reqwest/struct.ClientBuilder.html ; …/dns/trait.Resolve.html ; …/redirect/struct.Policy.html |
| F14 | `keyring` 4.2.0 (2026-08-29, MIT/Apache-2.0) | https://crates.io/api/v1/crates/keyring |
| F15 | Parseur RSS 2.0 de feed-rs : `<author>` et `dc:creator` sont **tous deux** ajoutés à `entry.authors` (`Person::parse(texte)`), avec les rôles `"author"` et `"creator"`, dans l'ordre du document, **sans priorité ni dédoublonnage** ; le découpage « email (nom) » dépend de `Person::parse` (non lu) | https://raw.githubusercontent.com/feed-rs/feed-rs/master/feed-rs/src/parser/rss2/mod.rs |
| F16 | Module Rust `src/data/` (O3) : `DataCtx { db, clock, busy_timeout, writes_allowed }`, `DataCtx::from_backup(&BackupState)`, `now()`, `ensure_writable()` (→ `DataError::Unavailable` si une restauration est armée, T7) ; `data::connect` : `create_if_missing(false)`, `busy_timeout(5 s)`, **`foreign_keys(true)`** ; macro `with_conn!` ; transactions `BEGIN IMMEDIATE` ; `DataError` sérialisé `{ kind }` : `invalid_input { field }`, `not_found`, `conflict`, `constraint`, `forbidden`, `limit_reached`, `busy`, `corrupt_data`, `unavailable`, `database` ; `data/validate.rs` : `new_id` (forme UUID), `trimmed_text` (`hb_trim`, longueur en unités UTF-16), `utf16_len`, `MAX_URL_CHARS` = 2 048 | `src/data/{mod,error,validate}.rs` |
| F17 | Front : `data/tauri/invoke-command.ts` traduit `{ kind }` en `DataError` par une table fermée (`KIND_MAP`) ; toute autre valeur de `kind` devient `unknown` ; une chaîne commençant par ``invalid args ` `` devient `invalid_input`. Le module météo (`core/weather/weather-api.ts`) invoque directement et a sa propre classe d'erreur. ESLint : dans `data/`, seul `data/tauri/**` importe l'API Tauri ; jetons de dépôts chargés à la demande dans `data/content.tokens.ts` et `data/schedule.tokens.ts` (hors barrel) ; page Réglages : `features/settings/settings.page.ts` et une section par composant (`backup-settings`, `config-transfer-settings`) | lecture du dépôt (2026-12-10) |
| F18 | **Server List Ping** (Minecraft Java, 1.7 et suivantes) : sur la connexion TCP du port de jeu, le client envoie **Handshake** (id `0x00` : version de protocole VarInt, `-1` par convention si inconnue ; adresse du serveur `String(255)` ; port `Unsigned Short` ; intention VarInt `1` = état), puis **Status Request** (id `0x00`, sans champ) ; le serveur répond **Status Response** (id `0x00`, `String(32767)` JSON) ; le client peut envoyer **Ping Request** (id `0x01`, `Long`), le serveur renvoie **Pong Response** (id `0x01`, même `Long`) puis ferme. Plus d'une demande d'état par connexion est une erreur de protocole. Champs JSON : `version.name` (obligatoire pour le client officiel), `version.protocol`, `players.max`, `players.online` (au plus 2^31−1), `players.sample` (optionnel, noms de joueurs), `description` (optionnel, composant de texte ; le serveur officiel y met des codes `§`), `favicon` (optionnel, PNG 64×64 en `data:image/png;base64,…`), `enforcesSecureChat`. Les enregistrements SRV sont résolus par le client officiel ; le serveur officiel ignore adresse et port du handshake. Ping hérité (`FE 01 …`) pour les versions antérieures à 1.7 | https://minecraft.wiki/w/Java_Edition_protocol/Server_List_Ping ; https://wiki.vg/Server_List_Ping (consultés le 2026-12-10) |
| F19 | Format des paquets (sans compression, état « status ») : longueur VarInt (id + données), id VarInt, données ; un paquet ne dépasse pas 2^21−1 = 2 097 151 octets et la longueur tient en **3 octets** au plus. VarInt : entier signé 32 bits, **5 octets** au plus ; VarLong : 10 au plus. `String(n)` : préfixée de sa taille **en octets** (VarInt) ; au plus n unités UTF-16, donc au plus **n × 3 octets** ; n ≤ 32 767 | https://minecraft.wiki/w/Java_Edition_protocol/Packets ; https://minecraft.wiki/w/Java_Edition_protocol/Data_types (2026-12-10) |
| F20 | Composant de texte (Java) : chaîne, **liste** (le premier élément est le parent, les suivants s'ajoutent à son `extra`) ou objet ; contenu selon `type` ou, à défaut, la première clé présente parmi `text`, `translate` (avec `fallback`, `with`), `score`, `selector`, `keybind`, `nbt` ; enfants dans `extra` | https://minecraft.wiki/w/Text_component_format (2026-12-10) |

### 1.2 Conséquences directes des faits
- F8 : pas de bombe d'entités possible (pas de développement d'entités DTD), mais une **imbrication profonde** n'est pas bornée par feed-rs : un parseur récursif peut épuiser la pile, ce qui **termine le processus** (pas une panique rattrapable). D'où la pré-analyse bornée de §9.2, obligatoire avant d'appeler feed-rs.
- F10 : l'assainissement HTML côté Rust est un terrain d'avis fréquents. Rendre du HTML de flux imposerait de suivre ammonia de près **et** de faire `innerHTML` côté front. Le texte brut supprime les deux (§9.4, N6).
- F7 + F9 : feed-rs 3.0.0 tire quick-xml 0.42, déjà présent ; l'ajout au binaire se limite surtout à feed-rs, `mediatype`, `uuid` (à mesurer, CA-OH3-9).
- F15 : l'auteur se choisit par **rôle** (`creator` d'abord) et se **normalise** nous-mêmes (forme « email (nom) »), sans dépendre du découpage de `Person::parse` (§9.3).
- F16 : les tables de cette spec utilisent `DataCtx`, `with_conn!`, `BEGIN IMMEDIATE`, `ensure_writable` et les validateurs de `data/validate.rs` ; les cascades `ON DELETE CASCADE` fonctionnent (clés étrangères actives sur toute connexion de données).
- F17 : les erreurs propres au réseau (`forbidden_url`, `declined`…) seraient écrasées en `unknown` par `invokeCommand` : les adaptateurs front de cette spec ont **leur propre** traduction (§11.4).
- F18 à F20 : la sonde Minecraft est faisable sans nouvelle crate (`tokio` avec `net`, `time`, `io-util` ; `serde_json` déjà présent), avec des bornes exactes tirées du protocole : longueur de paquet ≤ 3 octets de VarInt, JSON ≤ 32 767 × 3 octets (§7.5). La résolution SRV demanderait en revanche un client DNS complet (N17).

### 1.3 Supposé (à vérifier pendant l'implémentation)

| # | Supposition | Vérifiée par |
|---|---|---|
| S1 | Le connecteur de reqwest (hyper-util `HttpConnector`) **ne passe pas** par le résolveur quand l'hôte de l'URL est une IP littérale. La spec ne dépend pas de la réponse : la politique d'URL refuse les littéraux non publics avant l'envoi ; le test CA-OH1-5 documente le comportement réel | CA-OH1-5 |
| S2 | `reqwest::dns::Name::as_str()` existe ; `Arc<T: Resolve>` (ou `T`) satisfait `IntoResolve` | compilation OH1 |
| S3 | L'erreur renvoyée par le résolveur est retrouvable dans la chaîne `source()` de `reqwest::Error` (pour la classer `forbidden_address` et non `network`) | CA-OH1-4 |
| S4 | `tokio::net::lookup_host` (feature `net`) fonctionne dans le runtime de Tauri sous Windows (getaddrinfo dans le pool bloquant) | CA-OH1-4, M-OH1-1 |
| S5 | ~~`tauri_plugin_dialog` `OkCancelCustom`~~ (remplacé par N19) : `TaskDialogIndirect` (comctl32 v6) appelé via `windows-sys` 0.61 avec « Annuler » (id 1002) comme `nDefaultButton`, `TDF_ALLOW_DIALOG_CANCELLATION` sans liens hypertexte ; Échap et la croix renvoient `IDCANCEL` | compilation OH2, M-OH2-1, M-OH2-8 |
| S6 | feed-rs 3.0.0 expose `parser::parse(R: Read)` (ou `Builder::new().build().parse`) et un modèle `Feed { title, links, entries, .. }`, `Entry { id, title, links, summary, content, published, updated, authors, .. }`, `Person { name, email, .. }` avec un rôle consultable, `Text { content, .. }`, `Link { href, rel, .. }` | compilation OH3 (s'arrêter si l'API diffère sensiblement) |
| S7 | ~~Aucun proxy n'est configuré sur le PC de Marius~~ **Confirmée par Marius le 2026-12-10** (ni proxy ni VPN) | N11 |
| S8 | Le lien `alternate` d'une entrée Atom ou le `<link>` RSS est présent dans `Entry::links` (premier lien de `rel` absent ou `alternate` = lien de l'article) | fixtures OH3 |
| S9 | `#[serde(tag = "kind", deny_unknown_fields)]` fonctionne sur l'énumération `NetTargetInput` ; sinon : désérialiser une structure plate `deny_unknown_fields` puis convertir | compilation et tests OH2 |
| S10 | Les trois flux Hypixel (§1.4) répondent au client Rust (`User-Agent: Homebase/<version>`, sans cookie, sans JavaScript) par un 200 `application/rss+xml` ou `text/xml`, **sans défi Cloudflare** | M-OH3-5 (Marius) ; si faux : §8.6, ne pas contourner |
| S11 | Les éléments `<item>` de XenForo 2 portent `dc:creator` (« Hypixel Team ») et `<author>` (« invalid@example.com (Hypixel Team) ») ; le flux contient 20 entrées | fixture tirée d'une réponse réelle, enregistrée par Marius ou le scout (CA-OH3-10) |
| S12 | `mc.hypixel.net` répond au Server List Ping sur le port **25565** de son enregistrement A/AAAA (sans SRV), avec la version de protocole `-1`, et répond au ping/pong | M-OH5-1 ; si faux : s'arrêter et rapporter (N17 serait à rouvrir, ou version de protocole fixe à décider) |
| S13 | Les octets d'un `String` du protocole (MOTD, version) sont de l'UTF-8 valide chez les serveurs réels ; un octet invalide fait échouer la sonde (`invalid_response`) plutôt que d'être remplacé | fixtures OH5 ; M-OH5-1 |
| S14 | Les features `tokio` `net`, `time` (OH1) et `io-util` (OH5) n'ajoutent aucune dépendance signalée par `cargo audit` | CA-OH1-6, CA-OH5-4 |
| S15 | Nextcloud du NAS, appelé par son IP (`http://192.168.0.253…`), répond par un statut HTTP (200, 302 vers `/login`, ou 400 si l'IP n'est pas dans `trusted_domains`) : la sonde le voit « joignable » dans tous les cas ; le classement « dégradé » d'un 400 relève du widget | M-OH4-2 |

### 1.4 Premier usage réel : forum Hypixel (XenForo 2)
Transmis par le coordinateur le 2026-11-25 (observations du scout et de Marius, non revérifiées par l'architecte ; liste validée dans `docs/rss-sources.md`) :
- Flux retenus : `https://hypixel.net/forums/skyblock-patch-notes.158/index.rss`, `https://hypixel.net/forums/official-announcements.4/index.rss`, `https://hypixel.net/skyblock-alpha/index.rss`.
- Le troisième mélange fils de joueurs et notes Alpha officielles : Marius ne veut garder que les articles dont l'auteur vaut « Hypixel Team ». L'auteur figure dans `dc:creator` et dans `<author>` au format « invalid@example.com (pseudo) ».
- Les flux ne contiennent que **20** articles : les articles déjà vus doivent être conservés.
- Le forum a renvoyé un **429** sur `/whats-new/` : débit prudent par hôte, respect de `Retry-After`.
- Aucun défi Cloudflare observé à ce stade ; à confirmer depuis le client Rust (S10).

Conséquences intégrées : auteur extrait et normalisé (§9.3), filtre par source (§9.6, N15), historique persistant (§9.7, N8), espacement par hôte et `Retry-After` à l'échelle de l'hôte (§8.1, §8.5), détection d'un défi (§8.6), fixture XenForo (§15.3). Les trois URL ne figurent **que** dans la base de Marius (ajoutées par l'interface, avec consentement) et dans les fixtures de test : jamais dans le code de production.

### 1.5 Usages ajoutés le 2026-12-10
- **NAS** (IP fixe `192.168.0.253`, OpenMediaVault et Nextcloud) : joignable **seulement en HTTP**, sans certificat (N5). Sondes HTTP en clair vers l'IP consentie : statut et latence, aucun corps lu.
- **Serveur Minecraft** `mc.hypixel.net` (et éventuellement un serveur du réseau local) : nom (MOTD), joueurs connectés/max, version, latence (N12 amendé, §7.5).
- **Réglages « Accès réseau »** : ajout, modification et retrait des cibles, dont les appareils du réseau local, et réglage de l'intervalle d'actualisation des flux (N13, N16 amendés).
- Marius n'utilise ni proxy ni VPN sur ce PC (N11).

---

## 2. Modèle de menace

Actifs : le PC de Marius et ses services locaux (NAS, routeur, imprimante, serveurs de développement sur `localhost`), ses données Homebase, sa vie privée (adresses consultées), plus tard ses jetons.

| # | Menace | Vecteur | Parade (section) |
|---|---|---|---|
| T1 | **XSS dans la WebView qui pilote les commandes** | Contenu externe mal affiché, dépendance npm compromise | Les commandes n'acceptent que des identifiants de cibles consenties (§5) ; ajout **ou modification d'adresse** d'une cible = dialogue natif (N1, N13) ; aucune URL passée à la requête ; débits bornés (§8) ; aucune permission `http:*`, CSP `connect-src` locale (§13). Ce que garde un XSS : lister, renommer et supprimer des cibles, modifier un filtre, choisir l'intervalle dans la liste fermée (15 min au plus souvent), déclencher des requêtes vers des cibles déjà consenties, demander un dialogue (refusable, limité, §5.4) |
| T2 | **SSRF vers le réseau local** (routeur, NAS, imprimante) | URL de flux pointant sur `192.168.x.x`, nom DNS qui résout vers une IP privée, redirection vers une IP privée | Classement de chaque IP (§6.1) au résolveur et aux littéraux, à chaque saut (§6.4) ; LAN seulement par sondes sur IP littérale consentie (§7) |
| T3 | **SSRF vers la boucle locale** (`127.0.0.1`, `::1`, `localhost`, `[::ffff:127.0.0.1]`, `0.0.0.0`, `2130706433`, `0x7f.1`) | Idem T2 | Toujours interdite, même en exception (N4) ; normalisation WHATWG des formes IPv4 exotiques par la crate `url` (§6.2) |
| T4 | **Métadonnées / link-local** (`169.254.169.254`, `fe80::/10`) | Idem T2 | Toujours interdites |
| T5 | **DNS rebinding** (TTL 0, première réponse publique puis privée) | Nom contrôlé par l'attaquant | Vérification **dans** le résolveur utilisé pour la connexion ; refus de la résolution entière si une seule adresse est interdite (§6.3) ; sondes TCP et Minecraft publiques : connexion aux adresses mêmes qui ont été vérifiées (§7.3) |
| T6 | **IPv6 détournée** (IPv4 mappée `::ffff:a.b.c.d`, compatible `::a.b.c.d`, NAT64 `64:ff9b::/96`, 6to4, Teredo, ULA) | Littéral ou réponse AAAA | Table §6.1 : classe de l'IPv4 embarquée, ou refus |
| T7 | **Flux malveillant** : redirections en boucle ou vers http, réponse énorme ou lente, `Content-Length` menteur, compression, bombe XML, imbrication profonde, milliers d'attributs, encodage invalide, HTML/JS injecté, liens `javascript:`/`data:`/`file:`, caractères de contrôle ou bidi, dates absurdes, milliers d'entrées, remplissage de l'historique | Serveur du flux | §6.4, §8, §9 : redirections bornées et revalidées, taille lue en flux, timeouts, pré-analyse, texte brut seulement, liens http(s) filtrés, textes et listes bornés, historique plafonné par source |
| T8 | **Exfiltration par URL construite** | Un XSS ajoute `https://attaquant.example/?d=<données>` et laisse Homebase l'appeler en silence | URL figée au consentement et **affichée en entier** dans le dialogue natif (§5.5) ; aucun paramètre ajouté au moment de la requête ; pas de `Referer`, pas de cookie, `User-Agent` générique |
| T9 | **Requêtes à effet de bord** sur le LAN (`GET /cgi-bin/reboot`, octets envoyés à une imprimante en impression brute) | Cible LAN dont le chemin ou le port est mal choisi | Chemin compris dans la cible consentie, modifiable seulement avec un nouveau dialogue (§5.3, §5.8) ; aucun en-tête d'authentification ni cookie ; aucune réponse lue ; ports d'impression brute 9100 à 9102 refusés pour les sondes qui envoient des octets (§6.2) ; la sonde TCP n'envoie rien |
| T10 | **Fuite de jeton** (phase 6) | Jeton attaché à une redirection ou à une cible utilisateur, journalisé, renvoyé au front, exporté | §10 |
| T11 | **Déni de service** de l'app, ou **bannissement** par un site (429, blocage d'IP) | Requêtes en rafale par un XSS ou par plusieurs sources du même hôte | Sémaphores séparés, intervalle par source (réglable dans une liste fermée, 15 min au plus souvent), espacement par hôte, `Retry-After` par hôte, recul exponentiel, une requête en vol par cible (§8.5) |
| T12 | **Données importées piégées** | Fichier JSON de configuration ou archive de sauvegarde contenant des cibles | Import JSON : les cibles ne sont **ni exportées ni importées** en v1 (N9 = b) ; archive : risque accepté (§18, R6) |
| T13 | **Serveur Minecraft malveillant** : longueur de paquet énorme ou négative, VarInt sans fin, réponse lente, JSON non objet ou très imbriqué, composants de texte récursifs, codes `§`, caractères de contrôle ou bidi, nombres absurdes, icône de plusieurs Mio | Serveur consenti (public ou LAN), ou serveur qui a changé de main | §7.5 : VarInt bornés (3 et 5 octets), longueur vérifiée **avant** toute allocation, 98 305 octets au plus, délai total, `serde_json` (profondeur 128), aplatissement borné (profondeur, nœuds, caractères), texte brut nettoyé et tronqué, icône jamais renvoyée |

Hors modèle : administrateur local malveillant (fichier `hosts`, certificat racine ajouté), compromission de Windows ou de WebView2.

---

## 3. Options étudiées

### 3.1 Où vit la liste autorisée
| Option | Verdict |
|---|---|
| A. Le front passe l'URL à chaque appel, le Rust la valide | **Rejeté** : un XSS choisit l'URL (T1, T8) ; c'est le modèle de `tauri-plugin-http` |
| B. Liste d'hôtes autorisés + URL passée par le front | **Rejeté** : un XSS choisit encore chemin et requête sur un hôte autorisé (exfiltration T8 ; effet de bord LAN T9) |
| **C. Cibles complètes (URL, ou hôte + port) stockées côté Rust, référencées par identifiant ; ajout et modification par des commandes qui valident puis demandent un consentement** | **Retenu** |

### 3.2 Consentement (N1)
| Option | Pour | Contre |
|---|---|---|
| Confirmation dans l'interface Angular | Intégré, joli | Un XSS appelle la commande directement : aucune protection |
| **Dialogue natif ouvert par le Rust** (comme les dialogues de sauvegarde) | Un script ne peut pas cliquer ; texte contrôlé par le Rust | Fenêtre système moins jolie ; stub en test |
| Natif pour le LAN seulement | Moins de dialogues | Un XSS ajoute en silence une cible publique qu'il contrôle (exfiltration T8) |

Retenu (N1 = a), étendu par N13 : le même dialogue protège toute **modification** de ce qui est contacté (hôte, port, protocole, chemin).

### 3.3 Anti-SSRF
| Option | Verdict |
|---|---|
| Résoudre soi-même, vérifier, puis mettre l'IP dans l'URL | **Rejeté** : casse SNI et vérification du certificat (nom d'hôte) |
| `resolve_to_addrs` | **Rejeté** : réglage du `ClientBuilder`, donc un client par requête (pool perdu) |
| Vérifier l'IP après connexion (`remote_addr`) | **Rejeté** : la requête est déjà partie |
| **Résolveur gardé (`dns_resolver`) + politique d'URL pure pour les IP littérales + redirections gérées à la main** | **Retenu** : la vérification porte sur les adresses mêmes de la connexion ; tout est testable sans réseau |

### 3.4 Crate de flux
| Option | Pour | Contre |
|---|---|---|
| **`feed-rs` 3.0.0** | RSS + Atom + JSON Feed, modèle unifié, `dc:creator` géré (F15), quick-xml 0.42 (corrigé), dates normalisées, aucun avis | Pas de limite de profondeur (F8 : pré-analyse à écrire) ; tire `regex`, `uuid`, `mediatype` |
| `rss` 2.1.2 + `atom_syndication` | Mainteneurs historiques | Deux modèles à unifier ; pas de JSON Feed |
| Parseur maison sur quick-xml | Contrôle total | Beaucoup de cas réels (espaces de noms, dates RFC 822 fantaisistes) : risque de bugs, coût Sonnet |

**Retenu : feed-rs 3.0.0, épinglé, sans la feature `sanitize`** (pas d'ammonia).

### 3.5 Contenu renvoyé au front (N6)
| Option | Verdict |
|---|---|
| **Texte brut borné (titre, extrait, auteur, date, lien)** | **Retenu (N6 = a)** : aucune surface HTML ; interpolation Angular seule ; CSP inchangée |
| HTML assaini par ammonia (liste blanche) + `innerHTML` côté front après DOMPurify | Rendu riche, mais deux assainisseurs à suivre (F10) et une exception à la règle « jamais `innerHTML` » |
| Images : URL distantes (`img-src https:`) | **Rejeté** : pistage, fuite d'IP, CSP élargie |
| Images téléchargées par le Rust et servies en `data:` | Possible plus tard (CSP déjà compatible), mais chaque image est une requête vers un hôte non consenti : hors v1 |

### 3.6 Conversion HTML vers texte (choix technique)
| Option | Verdict |
|---|---|
| `html2text` 0.17.4 (html5ever) | Rendu soigné ; dépendance lourde pour un extrait de 500 caractères |
| ammonia avec liste vide, puis décodage | Tire ammonia (F10) pour rien |
| **Convertisseur maison borné (automate, ~150 lignes)** | **Retenu** : la sécurité n'en dépend pas (le front interpole), seul le confort de lecture ; testable par vecteurs |

### 3.7 Compression (choix technique)
**Retenu : aucune** (pas de feature `gzip`/`brotli`/`deflate`/`zstd`, pas d'`Accept-Encoding`, comme la météo). Quelques flux toutes les 15 à 120 min ne le justifient pas ; la limite de taille porte ainsi sur les octets reçus. Si un jour activée : `read_limited` bornerait les octets **décompressés** (reqwest décompresse avant `chunk()`), donc aussi une bombe de compression.

### 3.8 Où filtrer les articles (N15)
| Option | Pour | Contre |
|---|---|---|
| **a. Côté Rust, avant l'historique** (filtre enregistré avec la source) | L'historique de 200 articles ne contient que ce que Marius veut : les notes « Hypixel Team », rares au milieu des fils de joueurs, y restent des mois | Élargir le filtre ne fait pas réapparaître les articles déjà écartés (seulement les 20 du flux courant) |
| b. Côté Rust, à la lecture (tout est stocké) | Filtre réversible | Les fils de joueurs remplissent le plafond et chassent les notes officielles (ou plafond bien plus haut) |
| c. Côté front (fonction pure dans `core/feeds`) | Le plus simple | Même défaut que b, et filtre dans la config du widget (deux widgets sur la même source peuvent diverger) |

Retenu : a (N15).

### 3.9 Débit vers un hôte partagé
Plusieurs sources sur le même hôte (trois flux hypixel.net) : un intervalle **par source** ne suffit pas (3 requêtes simultanées au démarrage). Retenu : espacement minimal **par hôte** (§8.1) et `Retry-After` appliqué à **l'hôte** entier, en plus de l'intervalle par source.

### 3.10 Sonde Minecraft (N12 amendé)
| Option | Pour | Contre |
|---|---|---|
| Crate tierce (`mc-query`, `elytra-ping`…) | Moins de code | Bornes de lecture non garanties (allocation sur une longueur annoncée), dépendances et features à auditer, résolution SRV embarquée (client DNS hors du résolveur gardé), mise à jour au rythme d'un tiers |
| **Implémentation maison bornée (`probe/minecraft.rs`, ~200 lignes)** | Aucune nouvelle crate (`tokio` `io-util` seulement) ; chaque lecture bornée avant allocation ; connexion aux adresses vérifiées par la politique publique ; testable par vecteurs d'octets | Code à écrire et à tester (protocole court et stable depuis 1.7, F18) |
| Sonde TCP seule sur le port 25565 | Déjà prévue (N12) | Ne donne ni MOTD, ni joueurs, ni version |

**Retenu : implémentation maison**, en type de cible distinct `minecraft_probe`. Faisable proprement pour le protocole moderne (1.7 et suivantes). **Non fait** : SRV (N17), ping hérité (serveurs antérieurs à 1.7, obsolètes), Bedrock (UDP, autre protocole), icône (N18).

### 3.11 Réglage de l'intervalle d'actualisation (N16 amendé ; tranché par l'architecte)
| Choix | Options | Retenu | Justification |
|---|---|---|---|
| Portée | a) **global** (tous les flux) ; b) par source | **a** | Marius l'a demandé « dans les paramètres réseau » ; les trois flux actuels partagent un hôte (l'espacement de 60 s par hôte domine de toute façon) ; un seul contrôle, aucune colonne par cible, aucune interaction à expliquer entre un réglage par source et l'espacement par hôte. Le passage à b plus tard est local (une colonne nullable, une migration) |
| Valeurs | a) **liste fixe 15 / 30 / 60 / 120 min** ; b) bornes min/max libres | **a** | Une liste se valide par égalité (`CHECK … IN`), s'affiche en liste déroulante, et rend « passer de 30 à 15 min » immédiat ; aucune valeur exotique (1 min) n'est possible, même pour un XSS. 15 min est le plancher : en dessous, trois flux sur hypixel.net approcheraient le rythme qui a valu un 429 |
| Stockage | a) **table Rust seule `net_settings`** ; b) clé dans `settings` | **a** | `settings` est écrite par `setting_set`, accessible au front sans contrôle de valeur, et partie de l'export JSON : le réglage pourrait y être mis à 1 min. Une table Rust seule, avec `CHECK` et commande dédiée bornée, suit le modèle des autres tables réseau |
| Effet | Intervalle **minimal** entre deux requêtes réseau d'une même source, appliqué par le Rust ; le front s'en sert pour cadencer ses appels | — | Les garde-fous restent prioritaires : 60 s par hôte, `Retry-After`, recul après échecs, blocage après un défi. « Actualiser » garde son minimum de 2 min, non réglable |
| Sondes | Non couvertes par ce réglage | — | Les sondes gardent leur plancher (30 s par cible, 60 s par hôte public) ; leur cadence d'affichage relève de la mini-spec du widget Statut (point ouvert, §18 R16). *Tranché par la mini-spec service-status-widget (S5)* : réglage global « Actualisation des sondes » dans Réglages › Accès réseau, liste fermée {1, 2, 5, 15} min, 2 min par défaut, clé `settings` `net.probe-interval-minutes` (rythme d'affichage côté front ; les planchers Rust restent l'autorité) |

---

## 4. Décision (résumé)

1. **Module `net` étendu** (OH1) : classement d'adresses pur (`net/address.rs`), politique d'URL pure (`net/url_policy.rs`), résolveur gardé (`net/resolver.rs`), boucle de redirections à la main sur une abstraction de transport testable (`net/fetch.rs`), **régulateur par hôte** (`net/host_gate.rs`). Un client public (météo, flux, sondes HTTP publiques) muni du résolveur gardé ; un client LAN distinct pour les sondes HTTP locales (§7, OH4).
2. **Liste autorisée** (OH2) : table `net_targets` accessible **uniquement** par commandes Rust typées (modèle `DataCtx` d'O3) ; ajout par `net_target_request` et modification d'adresse par `net_target_update`, qui valident, résolvent, puis ouvrent un **dialogue natif** de consentement ; renommage (`net_target_rename`) et retrait (`net_target_delete`) sans dialogue ; le front ne connaît que des identifiants. Page Réglages « Accès réseau » (N13).
3. **Flux** (OH3) : `feed_fetch(targetId, force)` : requête conditionnelle (ETag / Last-Modified), 4 Mio max, pré-analyse, feed-rs, sortie texte brut bornée avec auteur normalisé, **filtre par source** (`feed_filter_set`), **historique** en base (200 articles par source), recul côté Rust ; **intervalle réglable** (`net_settings_get` / `net_settings_set`, liste fermée).
4. **Sondes** (OH4, OH5) : `probe_run(targetId)` : TCP connect, HTTP GET sans lecture du corps (en clair permis vers le LAN), ou Server List Ping Minecraft (OH5) ; résultat (joignable, statut, latence, état Minecraft en texte brut) ; LAN seulement sur IP littérale consentie.
5. **Front** : dépôt `NetAccessRepository` dans `data/` (adaptateur `data/tauri/tauri-net-access.repository.ts`, jeton chargé à la demande), `core/feeds` (`FeedService`), `core/probes` (`ProbeService`), revalidation des DTO, `assertWidgetPermission(ctx, 'network')` dans les services utilisés par les widgets. Aucun `innerHTML` ni `bypassSecurityTrust*` dans `apps/web/src/app` (garde de lint).
6. **CSP inchangée**, aucune permission `http:*`, aucun plugin HTTP, aucune permission de plugin ajoutée (le dialogue est ouvert par le Rust) ; onze permissions d'app ajoutées (§13).
7. **Migration `V9__net_access.sql`** : `net_targets`, `feed_filters`, `feed_items`, `net_settings`, toutes Rust seulement (§12).

---

## 5. Politique d'hôtes et consentement

### 5.1 Deux familles d'hôtes
| Famille | Exemples | Où elle est fixée | Consentement |
|---|---|---|---|
| **Hôtes fixés au code** | Open-Meteo (phase 1), `api.github.com` (phase 6) | Énumération fermée `Endpoint` dans `src/net/mod.rs` ; URL de base constante, paramètres ajoutés par `append_pair` | Aucun (relu en revue de code) |
| **Cibles de l'utilisateur** | Flux RSS (dont hypixel.net), sondes HTTP/TCP publiques, serveurs Minecraft (dont `mc.hypixel.net`), sondes LAN (NAS `192.168.0.253`) | Table `net_targets` (§12), écrite seulement par `net_target_request`, `net_target_update`, `net_target_rename`, `net_target_delete` | Dialogue natif à l'ajout et à toute modification d'adresse (N1, N13) |

Un `Endpoint` fixe ne passe jamais par `net_targets`, et une cible utilisateur ne reçoit jamais d'en-tête d'authentification (§10).

### 5.2 Ce qu'est une cible
Une cible a une **identité** consentie : `kind` (`feed` | `http_probe` | `tcp_probe` | `minecraft_probe`), `scope` (`public` | `lan`, déduit par le Rust, jamais choisi par le front), et soit une URL normalisée complète (chemin et requête compris, fragment retiré), soit `host` + `port`. L'identité ne change **que** par `net_target_update`, qui rouvre le dialogue (§5.8). Le libellé (`label`) et, pour un flux, le filtre (§9.6) se modifient sans dialogue (ils ne changent pas ce qui est contacté).

| `kind` | `scope` possibles | Forme | Schémas | Lot |
|---|---|---|---|---|
| `feed` | `public` seulement (§7.1) | URL | `https` (N2) | OH2 (stockage), OH3 (lecture) |
| `http_probe` | `public` ou `lan` | URL | public : `https` (N2) ; LAN : `http` **ou** `https` (N5) | OH2, OH4 |
| `tcp_probe` | `public` (N12) ou `lan` | `host` + `port` | sans objet | OH2, OH4 |
| `minecraft_probe` | `public` ou `lan` | `host` + `port` | sans objet (TCP, protocole Minecraft Java) | OH5 (la migration V9 l'accepte dès OH2) |

Déduction du `scope` (pure, `url_policy.rs`) : hôte IP littérale de classe `Lan` (§6.1) → `lan` ; hôte IP littérale `Public` ou nom de domaine → `public` (le nom doit résoudre vers des adresses toutes publiques, §6.3) ; tout le reste → refus. Un **nom** qui résout vers une IP privée (`nas.local`, `box.home.arpa`) est refusé avec `private_name` ; un nom sans point (`NAS`) avec `single_label` ; le message invite à saisir l'adresse IP (N3).

### 5.3 Ajout d'une cible (`net_target_request`)
Ordre strict, dans la commande Rust :
0. `ctx.ensure_writable()?` (restauration armée → `unavailable`, T7 d'O3) ; `validate::new_id(id)` (forme UUID, sinon `invalid_input { field: "id" }`).
1. Valider l'entrée (types, longueurs, §11.2) et la politique d'URL ou d'hôte (§6.2) ; déduire le `scope`. Échec → erreur, aucun dialogue.
2. Refuser un doublon d'identité (§12) ou d'identifiant → `already_exists { id }` (id de la cible existante) ; 50 cibles déjà présentes → `limit_reached`. Aucun dialogue.
3. Prendre le verrou de dialogue (§5.4) ; refus récent → `dialog_busy` ; fenêtre principale non visible ou réduite → `window_hidden` (un dialogue ne surgit jamais depuis la zone de notification).
4. Ouvrir le **dialogue natif** (dans `spawn_blocking`, parent = fenêtre principale) avec un texte construit par une fonction pure (§5.5), qui ne dépend d'aucune résolution. Refus → `declined`.
5. Après « Autoriser » seulement, pour une cible publique désignée par un nom : le résoudre par le résolveur gardé (§6.3), sans se connecter, sous un délai de 5 s. Échec DNS ou délai → `dns` ; adresse interdite → `private_name` si toutes les adresses sont de classe `Lan`, sinon `forbidden_address` ; rien n'est inséré. (Information au moment de l'ajout ; la vérification qui fait foi est celle de chaque connexion.)
6. Dans une transaction `BEGIN IMMEDIATE` : relire l'état réel de restauration (`unavailable`), revérifier la limite et le doublon (`already_exists`), insérer la ligne (`consented_at` = `created_at` = `updated_at` = `ctx.now()`), relire et renvoyer la cible.

*Amendement du 2026-12-10 (revue OH2a, I1)* : la résolution venait avant le verrou et le dialogue. Un script pouvait donc envoyer en boucle des requêtes DNS vers un domaine de son choix (`<donnée>.attaquant.example`) sans aucun clic, même fenêtre cachée : une exfiltration par DNS alors que la CSP bloque toute autre sortie. Désormais, aucune requête DNS ne part sans un clic sur « Autoriser ».

### 5.4 Verrou et anti-harcèlement
- Un seul dialogue de consentement à la fois, ajout et modification confondus (`tokio::sync::Mutex`, `try_lock`) : sinon `dialog_busy`.
- *Amendement (spec restore-native-confirm, 2026-12-29)* : le verrou et la pause de 10 s après un refus sont partagés avec les lanceurs d'applications et avec la confirmation de restauration (`ConsentGate` unique) ; un dialogue de restauration ouvert fait répondre `dialog_busy` aux demandes réseau.
- Après un refus, toute nouvelle demande (ajout ou modification) est refusée pendant 10 s (`dialog_busy { retryAfterMs }`) : un script ne peut pas enchaîner les dialogues pour arracher un clic. Si l'horloge a reculé depuis le refus, le délai repart de l'instant présent. Dialogue déjà ouvert : `dialog_busy { retryAfterMs: 1000 }`.
- **Bouton par défaut : « Annuler »** (amendement du 2026-12-10, revue OH2a, I2 ; **N19 décidé le 2026-12-11, option A**). Avec tauri-plugin-dialog 2.8.4 / rfd, le premier bouton personnalisé reçoit le focus et inverser les deux boutons ferait passer Échap et la croix pour « Autoriser » : ce seul dialogue n'utilise donc plus le plugin mais `TaskDialogIndirect` (comctl32 v6, `windows-sys`, fichier `net/targets/task_dialog.rs`), appelé sur le fil principal, la fenêtre `main` comme propriétaire, `TDF_ALLOW_DIALOG_CANCELLATION` (sans liens hypertexte), « Annuler » (id 1002) bouton par défaut. Échap et la croix renvoient IDCANCEL. Le consentement n'est retenu que si l'appel réussit (`S_OK`) ET que le bouton pressé est « Autoriser » (id 1001). Toute autre issue vaut refus : Entrée, Échap, la croix, une erreur, un panic, une fenêtre ou un HWND indisponible, un titre ou un corps contenant un NUL. Le dialogue est affiché sur le fil principal (modal pour la fenêtre `main`, propriétaire) ; conséquence assumée : tant qu'il est ouvert, la boucle d'événements est occupée (menu du tray, instance unique, etc. attendent la réponse).
- Au plus 50 cibles au total, libellé de 100 unités UTF-16 au plus.

### 5.5 Textes du dialogue (FR, fonctions pures testées)
Titre « Homebase : accès réseau ». Boutons « Autoriser » / « Annuler ». L'hôte est affiché **en ASCII** (forme punycode `xn--…` d'un nom internationalisé, contre les homographes), suivi entre parenthèses de la forme Unicode si elle diffère. L'URL est affichée **en entier** (≤ 2048 caractères, déjà bornée), sur sa propre ligne.

- `feed` : « Autoriser Homebase à lire régulièrement ce flux ?\n\nSite : {host}\nAdresse : {url}\n\nHomebase le consultera au plus souvent toutes les 15 minutes (fréquence réglable dans Réglages, Accès réseau). Vous pourrez retirer cet accès dans Réglages. » (15 = plus petite valeur de la liste §8.7 : le texte reste vrai quel que soit le réglage futur.)
- `http_probe` public : « Autoriser Homebase à vérifier régulièrement que ce service répond ?\n\nSite : {host}\nAdresse : {url}\n\nSeuls le code et le temps de réponse sont relevés. »
- `tcp_probe` public : « Autoriser Homebase à vérifier régulièrement que ce service répond ?\n\nHôte : {host}\nPort : {port}\n\nHomebase ouvre seulement une connexion, sans rien envoyer. »
- `http_probe` ou `tcp_probe` LAN : « Autoriser Homebase à sonder un appareil de votre réseau local ?\n\nAdresse : {ip}\nPort : {port}\nProtocole : {TCP | HTTP (non chiffré) | HTTPS}[\nChemin : {path, suivi de la requête `?…` éventuelle}]\n\nHomebase vérifie seulement que l'appareil répond ; aucune donnée n'est lue ni envoyée. N'autorisez que vos propres appareils. »
- `minecraft_probe` (OH5) : « Autoriser Homebase à interroger régulièrement ce serveur Minecraft ?\n\n{Serveur : {host} | Adresse (réseau local) : {ip}}\nPort : {port}\n\nHomebase demande seulement l'état public du serveur (description, joueurs connectés, version), comme la liste des serveurs du jeu. »
- Modification (§5.8) : le corps du genre et du scope **nouveaux** est précédé de « Modifier l'accès « {label} » ?\n\nAvant : {identité actuelle sur une ligne : URL, ou hôte:port et protocole}\n\nAprès :\n » ; titre et boutons inchangés.

### 5.6 Révocation
`net_target_delete(id)` (sans dialogue : réduire la surface ne demande pas de consentement) : `ensure_writable`, puis suppression de la ligne, de son filtre et de son historique (`ON DELETE CASCADE`, clés étrangères actives : F16), vidage de l'état mémoire de la cible ; une requête en vol se termine mais son résultat n'est ni enregistré ni mis en cache. Les préférences rattachées dans les tables des widgets suivent les mini-specs (les configurations de widgets qui citent l'identifiant affichent « source absente »). La page Réglages « Accès réseau » liste les cibles et permet de les retirer (N13, §5.7).

### 5.7 Page Réglages « Accès réseau » (N13 amendé)
Section `features/settings/net-access-settings.component.ts`, ajoutée à `settings.page.ts`, tokens et patterns de `docs/DESIGN.md` (carte Box, bordures, pas d'ombre). Contenu :
- **Liste** des cibles (`net_target_list`, ordre de création) : libellé ; genre (Flux, Page web, Port TCP, Serveur Minecraft) ; adresse (URL, ou `hôte:port`, ou `IP:port · protocole` pour le LAN) ; badge « Réseau local » ; « Autorisé le {date} » (format de l'utilisateur, `TimeDisplay`) ; actions « Modifier » et « Retirer » (confirmation dans l'interface : retirer réduit la surface, aucun dialogue natif).
- **Ajouter** : formulaire en deux modes.
  - « Site ou service Internet » : type (Flux RSS/Atom → `feed` + URL ; Page web → `http_probe` + URL ; Port TCP → `tcp_probe` + hôte + port ; Serveur Minecraft → `minecraft_probe` + hôte + port prérempli à 25565, **OH5**), libellé facultatif.
  - « Appareil du réseau local » : adresse IP, port, protocole (HTTP, HTTPS, TCP ; Minecraft en OH5), chemin (HTTP et HTTPS seulement, défaut `/`), libellé facultatif. Le front construit l'entrée par une fonction pure (`net-target-form.ts`) : HTTP(S) → `{ kind: 'http_probe', url: '<proto>://<ip ou [ipv6]>:<port><chemin>' }` ; TCP → `{ kind: 'tcp_probe', host: ip, port }`. Le Rust revalide tout et déduit le scope : le front ne décide rien.
  - « Enregistrer » appelle `net_target_request` : le dialogue Windows s'ouvre ; erreurs affichées par clé i18n (§15.5).
- **Modifier** : même formulaire prérempli (analyse inverse pure de la cible). Si seul le libellé change → `net_target_rename` (aucun dialogue) ; sinon → `net_target_update` (dialogue). Le genre `feed` ne peut pas devenir une sonde ni l'inverse (choix désactivé ; le Rust refuse aussi : `wrong_kind`).
- **Actualisation des flux** (OH3) : liste déroulante « Toutes les 15 min / 30 min / 1 h / 2 h » (`net_settings_get` / `net_settings_set`), texte d'aide « Homebase espace toujours d'au moins une minute deux demandes au même site et respecte les demandes d'attente des sites. »
- Hors Tauri : section affichée avec `unavailable`, aucun appel.

### 5.8 Modification d'une cible (`net_target_update`, N13)
Entrée : `{ id, input: NetTargetInput }` (identité complète voulue, libellé facultatif). Ordre strict :
0. `ensure_writable` ; cible `id` relue et revalidée (absente ou invalide → `not_found`).
1. Valider `input` comme à l'ajout (§5.3, étape 1).
2. Famille : `feed` reste `feed` ; une sonde (`http_probe`, `tcp_probe`, `minecraft_probe`) peut devenir une autre sonde ; sinon `wrong_kind`.
3. **Identité inchangée** (même `kind`, URL normalisée, hôte, port) : aucun dialogue ; le libellé fourni est appliqué (comme `net_target_rename`) ; la cible est renvoyée.
4. Identité changée : doublon d'une **autre** cible → `already_exists { id }` ; verrou, refus récent, fenêtre visible, dialogue de modification (§5.5) ; refus → `declined`, rien ne change ; après « Autoriser », étape 5 de §5.3 (résolution d'information, sous 5 s ; échec → erreur, rien ne change).
5. Transaction `BEGIN IMMEDIATE` : relire l'état réel de restauration, revérifier que la cible existe toujours (`not_found`) et le doublon ; mettre à jour `kind`, `scope`, `url`, `host`, `port`, `label` (si fourni), `consented_at` = `updated_at` = `ctx.now()` ; l'**identifiant est conservé** (les widgets qui le citent continuent de fonctionner). Pour un flux, le **filtre et l'historique sont conservés** (les articles déjà vus restent visibles ; un nouveau départ = retirer puis ajouter). L'état mémoire de la cible (validateurs, recul, cache de sonde) est vidé.
6. Une requête en vol sur l'ancienne identité se termine ; son résultat n'est ni enregistré ni mis en cache (la fusion vérifie, dans sa transaction, que l'URL de la cible est toujours celle qui a été requêtée).

---

## 6. Anti-SSRF

### 6.1 Classement des adresses (`net/address.rs`, pur)
```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AddressClass { Public, Lan, Forbidden }
pub fn classify(ip: std::net::IpAddr) -> AddressClass;
```
Évaluation dans l'ordre des tableaux ; la première ligne qui correspond l'emporte.

**IPv4**
| Plage | Classe | Motif |
|---|---|---|
| `0.0.0.0/8` | Forbidden | « ce réseau » (`0.0.0.0` atteint la machine locale sous plusieurs OS) |
| `127.0.0.0/8` | Forbidden | boucle locale (N4) |
| `169.254.0.0/16` | Forbidden | link-local, métadonnées cloud |
| `224.0.0.0/4` | Forbidden | multicast |
| `240.0.0.0/4` (dont `255.255.255.255`) | Forbidden | réservé, diffusion |
| `192.0.0.0/24`, `192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`, `192.88.99.0/24`, `198.18.0.0/15` | Forbidden | protocoles IETF, documentation, relais 6to4, bancs d'essai |
| `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` | Lan | RFC 1918 (dont le NAS `192.168.0.253`) |
| `100.64.0.0/10` | Lan | CGNAT ; aussi les adresses Tailscale (un NAS joint par VPN reste une exception LAN) |
| tout le reste | Public | |

**IPv6**
| Plage | Classe |
|---|---|
| `::/128` (non spécifiée), `::1/128` (boucle) | Forbidden |
| `::ffff:0:0/96` (IPv4 mappée) | classe de l'IPv4 embarquée |
| `::/96` (IPv4 compatible, obsolète) | Forbidden |
| `64:ff9b::/96` (NAT64 bien connu) | Public si l'IPv4 embarquée est Public, sinon Forbidden (RFC 6052 : jamais vers une IPv4 privée) |
| `64:ff9b:1::/48` (NAT64 local) | Forbidden |
| `100::/64` (rejet) | Forbidden |
| `2001::/23` (protocoles IETF, dont Teredo `2001::/32`) | Forbidden |
| `2001:db8::/32`, `3fff::/20` (documentation) | Forbidden |
| `2002::/16` (6to4) | Forbidden (obsolète ; évite de décoder l'IPv4 embarquée) |
| `5f00::/16` (SRv6) | Forbidden |
| `fc00::/7` (ULA) | Lan |
| `fe80::/10` (link-local), `fec0::/10` (site-local obsolète), `ff00::/8` (multicast) | Forbidden |
| `2000::/3` restant | Public |
| tout le reste (non attribué) | Forbidden |

Ni `Ipv4Addr::is_global` (instable) ni crate : masques écrits à la main, une constante par plage, testés par vecteurs (CA-OH1-1).

### 6.2 Politique d'URL et d'hôte (`net/url_policy.rs`, pur)
```rust
pub const URL_MAX_LEN: usize = 2048;
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetScope { Public, Lan }
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UrlPolicyError {
    Invalid, Scheme, Credentials, TooLong, Port, LocalName, SingleLabel, ForbiddenAddress, LanNotAllowed,
}
/// URL normalisée par la crate `url` (WHATWG), après trim ; fragment retiré.
pub fn parse_target_url(raw: &str) -> Result<reqwest::Url, UrlPolicyError>;
/// Cible publique (flux, sonde HTTP publique, chaque saut de redirection).
pub fn check_public_url(url: &reqwest::Url) -> Result<(), UrlPolicyError>;
/// Sonde HTTP LAN : hôte IP littérale de classe Lan, http ou https.
pub fn check_lan_url(url: &reqwest::Url) -> Result<(), UrlPolicyError>;
/// Scope d'une URL de sonde : Lan si littéral Lan et check_lan_url passe ; sinon Public si check_public_url passe.
pub fn probe_url_scope(url: &reqwest::Url) -> Result<TargetScope, UrlPolicyError>;
/// Sonde TCP : hôte (nom ASCII ou IP littérale) + port 1..=65535.
pub fn check_tcp_target(host: &str, port: u16) -> Result<(TcpHost, TargetScope), UrlPolicyError>;
/// Sonde Minecraft (OH5) : check_tcp_target, puis is_bad_port(port) → Port.
pub fn check_minecraft_target(host: &str, port: u16) -> Result<(TcpHost, TargetScope), UrlPolicyError>;
pub enum TcpHost { Ip(std::net::IpAddr), Name(String) }
/// Liste des « bad ports » de la norme Fetch (WHATWG), plus 9100, 9101 et 9102 (impression brute :
/// tout octet reçu est imprimé).
pub fn is_bad_port(port: u16) -> bool;
/// Clé du régulateur par hôte (§8.5) : hôte ASCII en minuscules, sans point final.
pub fn host_key(url: &reqwest::Url) -> String;
/// Même clé pour une cible hôte + port (TCP, Minecraft).
pub fn tcp_host_key(host: &TcpHost) -> String;
```
Règles de `check_public_url`, dans l'ordre :
1. Longueur de `as_str()` ≤ 2048 (`TooLong`).
2. Schéma `https` (N2 ; `Scheme`).
3. Ni `username` ni `password` (`Credentials`).
4. Port explicite pour lequel `is_bad_port` est vrai → `Port` ; le port par défaut et les autres ports sont acceptés.
5. Hôte :
   - `Host::Ipv4` / `Host::Ipv6` : `classify` doit donner `Public` (`ForbiddenAddress`). La crate `url` ramène `2130706433`, `0x7f.1`, `127.1`, `0177.0.0.1` à `127.0.0.1` : un test le verrouille.
   - `Host::Domain` (ASCII, punycode) : refus de `localhost` et `*.localhost`, avec ou sans point final (`LocalName`) ; refus d'un nom sans point (`SingleLabel` : résolu par LLMNR/NetBIOS vers le réseau local) ; longueur ≤ 253.
6. Aucune autre règle sur le chemin ou la requête (bornés par la longueur).

`check_lan_url` : schéma `http` **ou** `https` (le HTTP en clair est voulu pour le NAS de Marius, N5), sans identifiants, hôte **IP littérale** de classe `Lan` (nom → `LanNotAllowed`, IP non `Lan` → `ForbiddenAddress`), `is_bad_port` refusé, longueur ≤ 2048. `check_tcp_target` : port 1..=65535 (pas de liste de ports refusés : connexion seule, rien n'est envoyé) ; hôte IP littérale (`Lan` → LAN, `Public` → public, sinon `ForbiddenAddress`) ou nom ASCII (règles du point 5, puis résolution publique au moment de la sonde). `check_minecraft_target` : comme `check_tcp_target`, plus `is_bad_port` (la sonde envoie des octets).

### 6.3 Résolveur gardé (`net/resolver.rs`)
```rust
pub struct GuardedResolver;   // résolution publique seulement
impl reqwest::dns::Resolve for GuardedResolver { fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving; }
pub struct DenyAllResolver;   // client LAN : refuse tout nom (OH4)
/// Pur : vide → NotFound ; UNE adresse non Public → Forbidden (pas de filtrage partiel).
pub fn check_resolved(addrs: &[std::net::SocketAddr]) -> Result<(), ResolveError>;
/// Sondes TCP et Minecraft publiques, et étape 3 de §5.3 : même règle, renvoie les adresses vérifiées.
pub async fn resolve_public(host: &str, port: u16) -> Result<Vec<std::net::SocketAddr>, ResolveError>;
#[derive(Debug)]
pub enum ResolveError { NotFound, Forbidden { all_lan: bool }, LocalName }   // impl std::error::Error + Display
```
- `resolve` : refuse d'abord `localhost`/`*.localhost` (`LocalName`), puis `tokio::net::lookup_host((name, 0))`, collecte, `check_resolved`, renvoie les adresses **inchangées**. reqwest se connecte alors à ces adresses (Happy Eyeballs sur la liste) : pas de seconde résolution, pas de fenêtre de rebinding.
- **Tout ou rien** : une réponse qui mêle public et privé est refusée (cas légitime rare ; il se règle par une sonde LAN).
- Aucune requête SRV ni autre type d'enregistrement (N17) : seulement A/AAAA par le résolveur du système.
- Le pool de connexions réutilise des connexions déjà vérifiées ; `pool_idle_timeout` reste à 90 s.
- Journalisation : genre d'erreur seulement, jamais le nom ni l'adresse.
- `ResolveError` traverse reqwest comme source de l'erreur ; `classify` (dans `net/mod.rs`) parcourt la chaîne `source()` et la classe en `ForbiddenAddress` / `LocalName` / `Dns` (S3). Si S3 est fausse : s'arrêter et rapporter (repli : appeler `resolve_public` avant l'envoi pour obtenir l'erreur typée, le résolveur gardé restant la barrière).

### 6.4 Redirections (`net/fetch.rs`)
Le client garde `Policy::none()` ; la boucle est écrite à la main pour revalider chaque saut avec la même politique :
```
url ← URL de la cible ; sauts ← 0
boucle :
  check_public_url(url)                          (littéraux, schéma, ports, noms locaux)
  réponse ← transport.send(GET url, en-têtes)    (le résolveur gardé s'applique aux noms)
  si statut ∈ {301, 302, 303, 307, 308} :
     si sauts = MAX_REDIRECTS (3) → TooManyRedirects
     Location absente, > 2048 octets, non UTF-8 ou non résoluble par url.join → InvalidRedirect
     suivante ← url.join(Location) ; fragment retiré
     url en https et suivante en http → InsecureRedirect
     url ← suivante ; sauts += 1 ; continuer (corps de la 3xx jamais lu)
  sinon sortir avec la réponse et l'URL finale
```
- Changement d'hôte permis s'il passe la politique (N7) ; l'URL stockée n'est **jamais** réécrite automatiquement (un 301 n'élargit pas le consentement ; Marius peut la modifier dans Réglages, avec dialogue). L'hôte final est renvoyé au front (`finalHost`) pour signaler un déménagement. Le régulateur par hôte (§8.5) porte sur l'hôte **de la cible** (un saut vers un autre hôte n'est pas régulé séparément : 3 sauts au plus).
- Méthode toujours `GET`, mêmes en-têtes à chaque saut ; aucun en-tête d'authentification ne transite par cette boucle (§10).
- Sondes : **aucune** redirection suivie (une 3xx est une réponse, donc « joignable »).

### 6.5 Proxy, cookies, TLS, en-têtes
- `no_proxy()` conservé (un proxy résoudrait le nom à notre place, hors du résolveur gardé) : N11, Marius a confirmé n'utiliser ni proxy ni VPN (S7).
- Pas de feature `cookies` : aucun magasin de cookies. Pas de `Referer`. Pas de HTTP/2 (feature absente), pas de compression (§3.7).
- TLS : `native-tls`, TLS ≥ 1.2, vérification du certificat **toujours active**, client public comme client LAN ; **aucun client TLS affaibli** (N5). Un appareil du LAN sans certificat valide se sonde en HTTP en clair (cas du NAS de Marius) ou en TCP.
- `User-Agent` : `Homebase/<version>` (inchangé ; aucune donnée personnelle, aucune URL de dépôt ni adresse de contact). Il n'est **jamais** remplacé par celui d'un navigateur pour passer un filtrage (§8.6).

---

## 7. Exception réseau local (NAS) et sondes

### 7.1 Principe
L'exception n'assouplit pas la politique publique : les cibles `scope = lan` ne sont joignables que par `probe_run`, et seulement vers **l'IP littérale consentie** de la cible (client HTTP LAN distinct, ou connexion TCP directe vers la `SocketAddr` littérale).
- Cible LAN = IP littérale de classe `Lan` (RFC 1918, CGNAT/Tailscale, ULA) + port + protocole (`tcp`, `http`, `https`, `minecraft`) [+ chemin pour HTTP(S)]. Pas de nom d'hôte (N3) : rien à résoudre, donc ni rebinding ni dépendance au DNS local. Marius a fixé l'IP du NAS (`192.168.0.253`).
- Jamais pour un flux (un flux servi par le NAS n'est pas prévu ; à rouvrir par amendement si besoin).
- Boucle locale, link-local, multicast : refusés même en exception (N4).

### 7.2 Client LAN (sondes HTTP)
Construit comme le client public, sauf :
```rust
reqwest::Client::builder()
    .https_only(false)                       // http permis pour une cible LAN (N5)
    .redirect(reqwest::redirect::Policy::none())
    .dns_resolver(DenyAllResolver)           // aucune résolution : la cible est une IP littérale
    .connect_timeout(PROBE_CONNECT_TIMEOUT)  // 3 s
    .timeout(PROBE_TOTAL_TIMEOUT)            // 5 s
    .user_agent(USER_AGENT)
    .no_proxy()
    .referer(false)
    .tls_version_min(reqwest::tls::Version::TLS_1_2)
    .tls_backend_native()
    .build()
```
`DenyAllResolver` refuse tout nom : même une erreur de programmation ne peut pas faire résoudre un nom par ce client. Avant chaque envoi : `check_lan_url(url)` **et** égalité stricte entre l'URL envoyée et l'URL stockée de la cible.

### 7.3 Sonde TCP (`probe/tcp.rs`)
- Adresse : LAN → `SocketAddr` de l'IP littérale ; public → `resolve_public(host, port)` (premier `SocketAddr`, puis le suivant en cas d'échec, 2 essais au plus).
- `tokio::time::timeout(3 s, TcpStream::connect(addr))` ; succès → fermeture immédiate (`drop`), rien n'est écrit ni lu.
- Résultat : joignable ou non, latence = durée du `connect` (ms, `std::time::Instant`), genre d'échec (`refused`, `timeout`, `unreachable`, `dns`, `forbidden_address`, `network`).
- `connect_with_timeout(addr: SocketAddr, timeout)` est la seule fonction qui ouvre une connexion TCP brute ; elle est réutilisée par la sonde Minecraft (§7.5) et ne reçoit que des adresses déjà validées.

### 7.4 Sonde HTTP (`probe/http.rs`)
- `GET` (pas `HEAD`, mal géré par certains serveurs), `Accept: */*`, aucune redirection, aucun en-tête d'authentification.
- Dès les en-têtes reçus : relever le statut, mesurer la latence (jusqu'aux en-têtes), **abandonner la réponse sans lire le corps** (`drop`).
- Résultat : `reachable = true` dès qu'une réponse HTTP arrive, quel que soit le statut ; `httpStatus` renvoyé. Le classement « en ligne / dégradé / hors ligne » est une règle d'affichage du widget (proposition pour sa mini-spec : 2xx-3xx en ligne ; 401/403 en ligne « protégé » ; autres 4xx et 5xx dégradé ; pas de réponse hors ligne). *Tranché (service-status-widget S3)* : 2xx à 4xx en ligne (code affiché), 5xx et 1xx dégradé.
- **HTTP en clair vers le LAN** (N5) : permis et prévu (NAS : OpenMediaVault en `http://192.168.0.253/`, Nextcloud sur son port ou son chemin). Rien n'est envoyé d'autre qu'un `GET` sans identifiant ni cookie, rien n'est lu au-delà des en-têtes : l'absence de chiffrement n'expose aucune donnée. HTTP en clair vers une cible **publique** : refusé (N2).
- HTTPS LAN : certificat vérifié (N5) ; un certificat auto-signé donne `failure: "tls"` ; l'interface conseille la sonde HTTP ou TCP.
- Les sondes publiques passent aussi par le régulateur par hôte (§8.5).

*Précisions du 2026-12-10 (revue OH4a)* :
- **Accès aux transports.** Ils restent privés au module `net` : la sonde HTTP passe par `NetClient::probe_http`. Cette méthode choisit le client selon le scope, exige l'URL stockée, applique `check_lan_url` ou `check_public_url` ; le permis des sondes est tenu une fois, par `probe::run`, pour HTTP comme pour TCP. Aucun module hors de `src/net/` ne touche `public_client` ni `lan_client` (garde de §13).
- **Sans réutilisation de connexion.** Le client LAN est construit avec `pool_max_idle_per_host(0)`, pour que chaque sonde mesure une vraie connexion. Une sonde HTTP publique utilise le client public, dont le `connect_timeout` vaut 5 s et non 3 s. Le délai total reste borné par `PROBE_TOTAL_TIMEOUT`.
- **Classement des échecs.**
  - `tls` : seulement quand aucune `io::Error` ne figure dans la chaîne d'erreur d'une connexion `https`. Un vrai échec TLS sous schannel (certificat auto-signé, nom différent de l'IP) n'en expose jamais.
  - `refused` : `ConnectionRefused`.
  - `unreachable` : `HostUnreachable`, `NetworkUnreachable`, `NetworkDown`.
  - `timeout` : délai dépassé.
  - Tout autre cas, par exemple un pare-feu (`PermissionDenied`), donne `network` et non `tls`.
  - Sur Windows, un port fermé sur la boucle locale ou le LAN répond `refused` après environ 2 s, car le SYN est réessayé.
- **Cible modifiée pendant la sonde ou l'attente.**
  - Cible supprimée : `not_found`, et l'état est oublié.
  - Cible ré-adressée : `throttled { retryAfterMs: 1000 }`.
  - Dans les deux cas, aucun résultat de l'ancienne identité n'est renvoyé ni mis en cache.
- **Statuts et blocage de l'hôte.**
  - Défi sur une cible publique : `reachable: false`, `failure: "blocked"`, hôte bloqué 1 h.
  - 429 ou 503 sur une cible publique : `reachable: true` avec le statut, et l'hôte est bloqué pendant `Retry-After` (15 min par défaut). Ce blocage touche aussi les flux du même hôte : c'est voulu, on respecte le site.
  - Si le régulateur refuse un créneau, la sonde renvoie son dernier résultat (`fromCache: true`, `checkedAt` donne son ancienneté), sinon `throttled`.
- **Restauration en attente.** `probe_run` n'écrit rien et reste permis (L47).
- **Cache.** Il est rattaché à l'identité de la cible et vidé paresseusement, à la première sonde dont l'identité diffère, comme pour les flux.
- **Clé du régulateur.** Elle retire les crochets IPv6, pour qu'une même IP sondée en HTTP et en TCP partage sa clé.

### 7.5 Sonde Minecraft (`probe/minecraft.rs`, OH5 ; N12 amendé, N17, N18)
**Portée** : Minecraft **Java Edition**, protocole d'état moderne (1.7 et suivantes, F18). Cible `minecraft_probe` = hôte (nom public ou IP littérale publique ou LAN) + port (le formulaire propose 25565). Même politique d'hôtes que la sonde TCP (`check_minecraft_target`, §6.2), même anti-SSRF : public → `resolve_public` puis connexion à une adresse vérifiée ; LAN → IP littérale seulement. **Aucune résolution SRV** (N17 = a recommandé).

**Échange** (fonction `async fn ping(stream, host, port, clock) -> Result<McStatus, McError>`, générique sur `AsyncRead + AsyncWrite + Unpin` pour être testée sur un flux en mémoire, `tokio::io::duplex`) :
1. Connexion : `probe::tcp::connect_with_timeout(addr, 3 s)` ; la latence de connexion est mesurée.
2. Envoi, en une écriture : **Handshake** `[len][0x00][VarInt −1][String host][u16 port, gros-boutiste][VarInt 1]` puis **Status Request** `[0x01][0x00]`. `host` = l'hôte consenti tel que stocké (nom ASCII, ou IP littérale sans crochets) ; `port` = le port consenti. Rien d'autre (aucune donnée de Marius).
3. Lecture de la **Status Response**, chaque champ borné **avant** toute allocation :
   - longueur du paquet : VarInt de **3 octets au plus**, valeur 1..=`MC_MAX_PACKET_BYTES` (98 305 = 1 + 3 + 32 767 × 3, F19) ; sinon `invalid_response` ;
   - le paquet est lu en entier par `read_exact` dans un tampon de cette longueur (allouée après le contrôle) ;
   - dans le tampon : id VarInt (5 octets au plus) = `0x00` ; longueur de chaîne VarInt (5 octets au plus), 0..=98 301 et ≤ octets restants ; octets UTF-8 valides (S13) ; aucun octet restant après la chaîne ; sinon `invalid_response`.
4. **Ping** `[0x09][0x01][i64 gros-boutiste]` (charge = instant courant en ms de l'horloge injectée), puis **Pong** : longueur VarInt = 9, id `0x01`, même `i64` ; latence = durée envoi du ping → réception du pong (`Instant`). Délai propre `MC_PONG_TIMEOUT` (2 s). Pong absent, différent ou en retard : **non bloquant** ; l'état est renvoyé avec `latencyMs` = durée de la connexion TCP.
5. Fermeture (`drop`) ; rien n'est lu après le pong.
- Délai total des étapes 1 à 3 : `PROBE_TOTAL_TIMEOUT` (5 s, `tokio::time::timeout` sur l'ensemble) ; dépassé → `timeout`.

**Analyse du JSON** (`probe/minecraft_status.rs`, pur) :
- `serde_json::from_str::<serde_json::Value>` (profondeur limitée à 128 par serde_json) ; racine non objet → `invalid_response`. Tout champ absent ou de mauvais type → `null` (lecture tolérante, aucun rejet).
- `versionName` : `version.name` (chaîne), codes `§` retirés, `clean_text(…, 100)`.
- `playersOnline`, `playersMax` : `players.online`, `players.max` si entiers JSON dans 0..=2 147 483 647, sinon `null`.
- `motdLines` : `description` aplatie (ci-dessous), codes `§` retirés, découpée sur `\n` (et `\r\n`), chaque ligne passée à `clean_text(…, 120)`, lignes vides retirées, **4 lignes au plus**.
- **Ignorés, jamais renvoyés** (N18) : `favicon` (image), `players.sample` (noms d'autres joueurs), `version.protocol`, `enforcesSecureChat`, `previewsChat`, `modinfo`, `forgeData` et tout autre champ.

**Aplatissement d'un composant de texte** (`flatten_component(value, depth, budget)`, F20) :
- chaîne → son texte ; liste → aplatissement de chaque élément, dans l'ordre ; objet → `text` si c'est une chaîne, sinon `translate` (on prend `fallback` s'il est une chaîne, sinon rien : jamais la clé de traduction), puis chaque élément de `extra` (liste) ; `score`, `selector`, `keybind`, `nbt` et les styles (`color`, `bold`, `clickEvent`, `hoverEvent`…) ignorés ; nombres, booléens, `null` ignorés.
- Bornes : profondeur ≤ `MC_TEXT_MAX_DEPTH` (16 ; au-delà, sous-arbre ignoré), nœuds visités ≤ `MC_TEXT_MAX_NODES` (1 000), texte accumulé ≤ `MC_TEXT_MAX_CHARS` (2 000 points de code ; au-delà, arrêt). Récursion bornée par la profondeur (16 appels au plus) : aucun risque de pile.
- `strip_section_codes(s)` : retire chaque `§` **et** le caractère qui le suit (`§` final seul : retiré). Les codes `&` ne sont pas interprétés (ce ne sont pas des codes du protocole).
- Exemples : `"§aHypixel Network §c[1.8-1.21]\n§6§lSKYBLOCK"` → `["Hypixel Network [1.8-1.21]", "SKYBLOCK"]` ; `{"text":"A","extra":[{"text":"B","color":"red"},"C"]}` → `["ABC"]` ; `[{"text":"x"},{"translate":"k","fallback":"y"}]` → `["xy"]` ; `{"translate":"multiplayer.x"}` → `[]`.

**Résultat** : `reachable = true` seulement si une Status Response valide a été analysée ; connexion impossible → `failure` de la sonde TCP ; connecté mais réponse absente, malformée, trop grande ou serveur non Minecraft → `reachable: false`, `failure: "invalid_response"` ; délai → `"timeout"`. `httpStatus: null`. Champ `minecraft` du `ProbeResult` (§11.3) renseigné seulement si `reachable`.

**Débit** : comme les autres sondes (30 s par cible, sémaphore des sondes, `HostGate` 60 s pour une cible publique, clé `tcp_host_key`) : `mc.hypixel.net` reçoit au plus une demande d'état par minute, comme une liste de serveurs ouverte.

*Précisions du 2026-12-11 (revue OH5a)* :
- L'échange (`exchange_status` ; `ping()` ne sert plus que d'aide de test) renvoie `(McStatus, Option<u64>)` : l'état et la latence du pong. Sans pong valide, `latencyMs` vaut la latence de connexion.
- Le budget de 5 s des étapes 1 à 3 commence **avant** la résolution DNS : résolution, connexion, handshake et état sont bornés par une seule échéance (`timeout_at`). Le pong a ses 2 s à part. La borne globale de `probe_run` pour Minecraft vaut donc exactement 5 s + 2 s.
- Une connexion réinitialisée avant ou pendant l'envoi du handshake donne `failure: "network"`, une valeur valide de §11.3.

**Pas faisable proprement, donc exclu** : SRV sans nouvelle dépendance DNS (N17) ; serveurs antérieurs à 1.7 (ping hérité ; ils échouent en `invalid_response`) ; Bedrock (UDP/RakNet) ; icône (possible techniquement, écartée par N18).

---

## 8. Limites, débit et comportement réseau

### 8.1 Constantes
| Constante | Valeur | Portée |
|---|---|---|
| `CONNECT_TIMEOUT` / `TOTAL_TIMEOUT` | 5 s / 10 s (inchangés) | client public, météo |
| `FEED_TOTAL_TIMEOUT` | 15 s par requête (`RequestBuilder::timeout`) | flux |
| `FEED_DEADLINE` | 30 s pour toute la chaîne de redirections (`tokio::time::timeout`), attente du régulateur non comprise | flux |
| `PROBE_CONNECT_TIMEOUT` / `PROBE_TOTAL_TIMEOUT` | 3 s / 5 s | sondes (Minecraft : connexion + handshake + état) |
| `MC_PONG_TIMEOUT` | 2 s, après la réponse d'état ; dépassé → latence de connexion | Minecraft |
| `MC_MAX_PACKET_BYTES` | 98 305 octets (longueur VarInt ≤ 3 octets ; autres VarInt ≤ 5) | Minecraft |
| `MC_TEXT_MAX_DEPTH` / `MC_TEXT_MAX_NODES` / `MC_TEXT_MAX_CHARS` | 16 / 1 000 / 2 000 | Minecraft |
| `MC_MOTD_MAX_LINES` / `MC_MOTD_LINE_MAX_CHARS` / `MC_VERSION_MAX_CHARS` | 4 / 120 / 100 | Minecraft |
| `MC_PROTOCOL_VERSION` | −1 (« inconnue », F18) | Minecraft |
| `MAX_REDIRECTS` | 3 | flux |
| `FEED_MAX_BYTES` | 4 Mio, lus en flux (`read_limited`) ; `Content-Length` annoncé au-delà refusé avant lecture | flux |
| `MAX_CONCURRENT_REQUESTS` | 4 (inchangé, partagé météo + flux) | client public |
| `MAX_CONCURRENT_PROBES` | 4 (sémaphore distinct, toutes sondes : une sonde LAN qui pend ne bloque pas les flux) | sondes |
| **Intervalle des flux** | réglage global `net_settings.feed_interval_minutes` ∈ **{15, 30, 60, 120}** min, **défaut 30** (N16 amendé, §8.7) ; minimum entre deux requêtes réseau d'une même source | flux |
| `FEED_FORCE_MIN_INTERVAL` | **2 min** (bouton « Actualiser », `force: true`) ; non réglable | flux |
| `HOST_MIN_SPACING` | **60 s** entre deux requêtes réseau vers le même hôte, toutes cibles confondues (flux et sondes publiques ; pas la météo, à hôte fixe) ; prioritaire sur le réglage | public |
| `HOST_MAX_WAIT` | 150 s : au-delà, `throttled` plutôt qu'attendre | public |
| `PROBE_MIN_INTERVAL` | 30 s par cible (le régulateur par hôte s'applique aussi aux sondes publiques) | sondes |
| `BACKOFF` | après n échecs consécutifs d'une source : min(2^(n-1) × 5 min, 2 h) ; `force` ne l'annule pas ; prioritaire sur le réglage | flux |
| `RETRY_AFTER` | 429 ou 503 : `Retry-After` en secondes entières borné à [60 s, 6 h] ; absent, en date HTTP ou illisible → **15 min** ; appliqué à **l'hôte** ; prioritaire sur le réglage | public |
| `CHALLENGE_BACKOFF` | 1 h pour l'hôte (§8.6) | public |
| `MAX_TARGETS` | 50 | liste autorisée |

### 8.2 Types de contenu acceptés (flux)
`Accept: application/rss+xml, application/atom+xml, application/feed+json, application/xml;q=0.9, text/xml;q=0.9`. Acceptés (partie avant `;`, casse ignorée) : `application/rss+xml`, `application/atom+xml`, `application/rdf+xml`, `application/xml`, `text/xml`, `application/feed+json`, `application/json`. `text/html` → `not_a_feed` (cas typique : l'URL du site au lieu de celle du flux ; pas d'autodécouverte, N10), sauf défi détecté (§8.6). Absent ou autre → `invalid_response`.

### 8.3 Requêtes conditionnelles
- Validateurs `ETag` et `Last-Modified` de la dernière réponse 200 gardés **en mémoire**, renvoyés en `If-None-Match` / `If-Modified-Since` (valeur reprise telle quelle si ≤ 256 octets d'ASCII visible, sinon ignorée). Ils sont perdus au redémarrage (une requête complète par source au lancement, sans conséquence : l'historique est en base).
- 304 : l'historique n'est pas modifié ; la réponse est construite depuis l'historique avec `notModified: true`. Un validateur n'est envoyé que si un état mémoire existe ; un 304 reçu sans validateur envoyé est traité comme `invalid_response`.

### 8.4 Hors ligne, veille, changement d'heure
- Aucune détection « hors ligne » côté Rust : DNS ou connexion en échec → `dns`/`network`, délai → `timeout` ; le recul évite les rafales.
- `feed_fetch` en échec réseau ne renvoie pas l'historique : le front garde le dernier instantané reçu ; au démarrage hors ligne, il peut afficher l'historique par `feed_items` (§11.1), qui ne fait aucune requête.
- Intervalles mesurés sur l'horloge injectée (`time::clock::Clock`, UTC) : un recul de l'horloge (instant courant antérieur au dernier essai) rend l'intervalle **écoulé** (pas de blocage) ; une sortie de veille aussi. Changement d'heure sans effet (instants UTC, `Retry-After` en secondes).

### 8.5 Régulateur par hôte, concurrence et doublons (`net/host_gate.rs`)
```rust
pub struct HostGate { /* Mutex<HashMap<String, HostState { next_slot_at, blocked_until }>> */ }
impl HostGate {
    /// Réserve le prochain créneau de l'hôte : Ok(attente) si ≤ HOST_MAX_WAIT et hôte non bloqué,
    /// Err(retry_after_ms) sinon. La réservation avance next_slot_at de HOST_MIN_SPACING.
    pub fn reserve(&self, host: &str, now: Timestamp) -> Result<std::time::Duration, u64>;
    /// 429/503 (Retry-After) ou défi : bloque l'hôte jusqu'à now + durée (jamais en arrière).
    pub fn block(&self, host: &str, until: Timestamp);
}
```
- Ordre dans `feed_fetch` : `ensure_writable` → verrou de la cible → intervalle (réglage courant, ou 2 min si `force`) et recul de la source → `HostGate::reserve` (attente par `tokio::time::sleep` si besoin, au plus 150 s) → requête. Au démarrage, les trois flux hypixel.net partent donc à 0, 60 et 120 s.
- Une requête en vol par cible : `tokio::sync::Mutex` par identifiant ; un second appel attend, puis trouve l'état frais et répond sans requête.
- État mémoire par cible : `{ etag, last_modified, last_attempt_at, failures }`, vidé à la suppression et à la modification d'identité ; perdu à l'arrêt de l'app. L'historique, lui, est en base (§9.7). La prochaine requête permise se **calcule** à chaque appel (`last_attempt_at` + intervalle courant, ou recul) : un changement du réglage prend effet immédiatement, sans état à recalculer.
- Pendant l'intervalle, le recul ou un blocage d'hôte : réponse construite depuis l'historique (`fromCache: true`) s'il contient au moins un article ou si un appel a déjà réussi depuis le démarrage ; sinon `throttled { retryAfterMs }`.
- *Précisions du 2026-12-10 (revue OH3b1)* :
  - **Recul.** Quand des échecs sont en cours, c'est le recul qui fixe l'attente, à la place de l'intervalle ; sans échec, c'est l'intervalle. Avec `force`, l'attente vaut `max(2 min, recul)`. Exemple : après un démarrage hors ligne, une nouvelle tentative est permise au bout de 5 min, même avec un réglage de 30 min.
  - **Revérification après l'attente du régulateur.** `reserve` ne décide qu'une fois, puis la tâche peut dormir jusqu'à 150 s. Au réveil, et avant l'envoi, on revérifie trois choses :
    - l'état de restauration, relu en direct : `unavailable` ;
    - la cible relue : supprimée → `not_found` ; URL changée → historique, sans requête ;
    - `HostGate::blocked_for`, en lecture seule : hôte bloqué entre-temps → réponse comme ci-dessus, sans requête.
    Sans cela, avec les trois flux hypixel.net, un défi ou un 429 reçu par le premier n'aurait pas empêché les deux suivants de frapper l'hôte à 60 et 120 s.
  - **Restauration avant la fusion.** L'état de restauration est relu aussi juste avant la fusion.
  - **Cible ré-adressée pendant une requête.** Rien n'est enregistré et l'historique de la cible est renvoyé (`fromCache: true`), y compris sur un 304. Seule une cible supprimée donne `not_found` (L19).
  - **Lecture de l'historique.** Une ligne dont `published_at` sort de la fenêtre de §9.3 est ignorée.

### 8.6 Défi anti-robot (Cloudflare) et blocages
- Détection (pure, testée) : en-tête `cf-mitigated: challenge`, **ou** statut 403/429/503 avec `Content-Type: text/html` et en-tête `server: cloudflare`. → erreur `blocked`, hôte bloqué `CHALLENGE_BACKOFF` (1 h).
- **Jamais de contournement** : pas de `User-Agent` de navigateur, pas d'exécution de JavaScript, pas de cookie de défi, pas de service tiers. Si S10 se révèle fausse pour Hypixel, la suite (renoncer, ou demander au site un accès) est une décision produit à remonter, pas une adaptation de l'implementer.
- Le corps d'une réponse de défi n'est pas lu.

### 8.7 Réglage de l'intervalle d'actualisation (`net/settings.rs`, OH3 ; N16 amendé)
- Stockage : table Rust seule `net_settings` (une ligne au plus, `id = 1`, §12) ; ligne absente → **30 min**. Valeur relue en revalidant la liste (valeur hors liste en base → 30, journal : genre seulement).
- `net_settings_get()` → `{ feedIntervalMinutes }` ; `net_settings_set({ feedIntervalMinutes })` : `ensure_writable`, valeur ∈ {15, 30, 60, 120} sinon `invalid_input { field: "feedIntervalMinutes" }` ; `INSERT … ON CONFLICT (id) DO UPDATE` ; sans dialogue (la liste fermée borne le débit ; les garde-fous par hôte restent).
- Un cache mémoire (`NetSettingsState`, géré par Tauri) est chargé à la première lecture et mis à jour par `net_settings_set` ; une restauration de sauvegarde passe par un redémarrage (cache neuf).
- Le front lit le réglage pour cadencer les appels `feed_fetch(force: false)` des widgets ; le Rust reste l'autorité (un appel plus tôt reçoit l'historique, `fromCache: true`).
- Non exporté dans la configuration JSON (N9 = b, comme les cibles) ; inclus dans les sauvegardes de la base.

---

## 9. Flux RSS/Atom : parsing, assainissement, filtre, historique (côté Rust)

### 9.1 Chaîne
`read_limited` (4 Mio) → détection du format (premier caractère non blanc après un BOM éventuel : `<` → XML, `{` → JSON, autre → `invalid_response`) → **pré-analyse XML** (§9.2) → `feed-rs` (dans `spawn_blocking` : travail CPU) → réduction aux articles (§9.3) → texte nettoyé (§9.4) → **filtre** de la source (§9.6) → **fusion dans l'historique** (§9.7) → lecture de l'historique filtré → DTO.

### 9.2 Pré-analyse XML (`feed/prescan.rs`, obligatoire, F8)
Passe en flux avec `quick_xml::Reader` (pas `NsReader`, pas de résolution d'espaces de noms), sans construire d'arbre :
| Contrôle | Limite | Erreur |
|---|---|---|
| Profondeur d'éléments | ≤ 64 | `invalid_response` |
| Nombre d'éléments | ≤ 100 000 | `invalid_response` |
| Attributs par élément | ≤ 64 (itération avec `with_checks(false)` : on compte, sans contrôle de doublon) | `invalid_response` |
| `DOCTYPE` avec sous-ensemble interne (`[` dans le contenu du DOCTYPE) | refusé (déclarations d'entités) | `invalid_response` |
| `DOCTYPE` externe simple (RSS 0.91 Netscape) | accepté (ignoré par feed-rs) | |
| Erreur de syntaxe XML | | `invalid_response` |

| Déclaration `<?xml …?>` précédée d'autre chose que des blancs ASCII (espace, `	`, ``, `
` : défaut courant des flux PHP, toléré), seconde déclaration, ou déclaration qui finit au-delà des 64 premiers octets du document | refusée | `invalid_response` |

JSON Feed : pas de pré-analyse (limite de récursion de `serde_json` = 128, taille déjà bornée). Un `id` numérique (`"id": 5`) fait refuser tout le flux (feed-rs le type en chaîne) : limite connue, acceptée.

*Amendement du 2026-12-10 (revue OH3a, B1)* : quick-xml (`DecodingReader::set_encoding`) panique sur une déclaration d'encodage tardive. feed-rs 3.0.0 panique aussi sur certains auteurs « adresse + caractère multi-octets » (`Person::parse` découpe les octets au milieu d'un caractère), y compris dans `dc:creator`. D'où la règle ci-dessus, et `catch_unwind` autour de la pré-analyse et de `feed_rs::parser::parse` : un panic donne `invalid_response`. Le profil de compilation doit rester en `panic = "unwind"`, ce qu'un test vérifie.

### 9.3 Articles produits
Champs (tous en texte nettoyé §9.4, bornés) :

| Champ | Source feed-rs | Règle |
|---|---|---|
| `title` (du flux) | `feed.title` | ≤ 200 caractères, `null` si vide |
| `siteUrl` | premier lien du flux de `rel` absent ou `alternate` | règle des liens ci-dessous, sinon `null` |
| `id` | `entry.id` (générateur d'identifiants de feed-rs remplacé par une chaîne vide) | **SHA-256 hexadécimal tronqué à 32 caractères** de l'identifiant brut (jamais l'identifiant lui-même). Si le flux n'en fournit pas : `"link\0"` + premier lien brut ; sinon `"content\0"` + titre + `"\0"` + date brute + `"\0"` + résumé ou contenu ; entrée entièrement vide → ignorée. Doublons dans un même flux : le premier gagne. *(Amendement du 2026-12-10, revue OH3a, I1 : feed-rs invente sinon un UUID aléatoire, ou un hachage du lien **et du titre**. Chaque récupération aurait alors réinséré l'article, et un titre corrigé aurait créé un nouvel article, contrairement à L30.)* |
| `title` | `entry.title` | ≤ 300 caractères ; `null` si vide (le front affiche « Sans titre ») |
| `url` | lien de `rel` absent ou `alternate`, sinon premier lien (S8) | règle des liens |
| `publishedAt` | `published`, sinon `updated` | `format_instant` UTC ; `null` si avant `1990-01-01` ou après maintenant + 2 jours |
| `excerpt` | `summary`, sinon `content` | converti (§9.4), ≤ 500 caractères (coupé sur une fin de mot, suivi de « … ») |
| `author` | `entry.authors` (F15) | **règle de l'auteur** ci-dessous, ≤ 100 caractères |

**Règle de l'auteur** (`feed/author.rs`, pure) :
1. Candidats dans l'ordre : le premier `Person` de rôle `creator` (`dc:creator`), puis le premier de rôle `author` (RSS `<author>`, Atom `<author>`), puis le premier `Person` quelconque.
2. Pour un candidat, texte brut = `name` (et `email` s'il est séparé et que `name` est vide).
3. Normalisation : si le texte a la forme `<adresse> (<nom>)` (adresse = suite sans espace contenant `@`, parenthèses finales), garder `<nom>` ; si le texte n'est qu'une adresse (contient `@`, sans espace), le candidat est **vide** ; tout autre jeton qui ressemble à une adresse (parenthèses comprises, par exemple « Jane (jane@example.com) ») est retiré : aucune adresse électronique n'est renvoyée au front ; puis `html_to_text` (les entités sont fréquentes dans `dc:creator`) et `clean_text`. feed-rs découpe déjà « adresse (nom) » en `email` + `name` « (nom) » : la forme d'origine est recomposée avant cette règle.
4. Premier candidat non vide → `author` ; aucun → `null`.
Exemples : `dc:creator` « Hypixel Team » → « Hypixel Team » ; `<author>` seul « invalid@example.com (Hypixel Team) » → « Hypixel Team » ; « jdoe@example.com » seul → `null`.

- Au plus 100 entrées lues dans l'ordre du document.
- Ignorés volontairement : contenu complet, images, médias (enclosures, MediaRSS), catégories, commentaires.

**Règle des liens** (`feed/links.rs`, pure) : résolution relative contre l'URL **finale** du flux ; puis `parse_target_url` ; schéma `http` ou `https` seulement (`javascript:`, `data:`, `file:`, `mailto:`… → `null`) ; sans identifiants ; ≤ 2048 ; hôte IP littérale non `Public`, ou nom `localhost`/`*.localhost`/sans point → `null` (un clic ne doit pas viser le routeur) ; ports de `is_bad_port` → `null`. Fonction dédiée `check_link_url` dans `url_policy.rs`. Un lien `http` reste en `http`. feed-rs résout d'abord les liens relatifs contre un éventuel `xml:base` du document ; le résultat repasse par cette règle, donc un `xml:base` vers le réseau local donne `null`. Le front ouvre ces liens par `UrlOpener` (permission `open-url`), qui revalide (`parseWebUrl`).

### 9.4 Nettoyage du texte (`feed/text.rs`, pur ; réutilisé par la sonde Minecraft)
- `html_to_text(input: &str) -> String` : automate en une passe, sans récursion. Contenu de `script`, `style`, `template`, `noscript`, `iframe`, `object`, `svg`, `math` supprimé ; balises retirées ; `br`, `p`, `div`, `li`, `tr`, `h1` à `h6` → espace ; balise non fermée en fin de texte → retirée jusqu'à la fin ; `<script/>` auto-fermant : seule la balise est retirée (le texte qui suit reste du texte) ; blancs ASCII (`\t`, `\n`, `\r`, VT, FF), littéraux ou issus d'une référence numérique, → espace ; entités décodées : 5 entités XML, références numériques décimales et hexadécimales (valeur 0, surrogate ou > U+10FFFF → U+FFFD), table fermée d'entités HTML courantes (`nbsp`, `eacute`, `egrave`, `ecirc`, `agrave`, `acirc`, `ccedil`, `ocirc`, `ucirc`, `ugrave`, `icirc`, `iuml`, `euml`, `rsquo`, `lsquo`, `ldquo`, `rdquo`, `laquo`, `raquo`, `hellip`, `mdash`, `ndash`, `euro`, `copy`, `reg`, `trade`, `deg`, `middot`, `bull`) ; entité inconnue → laissée telle quelle.
- `pub fn clean_text(input: &str, max_chars: usize) -> Option<String>` (appliqué à **tous** les champs texte, y compris après `html_to_text`, et aux textes Minecraft) : suppression des caractères de contrôle (`char::is_control`), des formatages bidirectionnels (U+202A à U+202E, U+2066 à U+2069), de U+200B à U+200F, U+2028, U+2029, U+FEFF, U+061C, U+00AD, U+2060 à U+2064, U+FFF9 à U+FFFB, U+E0000 à U+E007F (revue OH3a, M2) ; tout espace Unicode (`char::is_whitespace`, dont U+00A0) remplacé par une espace, suites réduites à une ; `trim` ; vide → `None` ; troncature en points de code, à la dernière espace si elle est dans les 20 derniers caractères, suivie de « … » (le total reste ≤ `max_chars`). (Les sauts de ligne sont des caractères de contrôle : la sonde Minecraft découpe ses lignes **avant** d'appeler `clean_text`.)
- Le choix texte brut / HTML est N6 (a, texte brut). La sortie peut contenir `<` : un contenu doublement échappé (`&amp;lt;script&amp;gt;`) donne le **texte** `<script>`. Ce qui protège, c'est l'interpolation en texte, jamais un filtrage de la sortie ; aucune sortie de ce module ne doit aller dans un contexte HTML, notifications comprises. **Invariant** : le front n'utilise jamais `innerHTML`, `[innerHTML]`, `outerHTML`, `insertAdjacentHTML` ni `DomSanitizer.bypassSecurityTrust*` (garde CA-OH3-8).

### 9.5 Contrainte CSP
Aucune image ni ressource distante : `img-src 'self' data:` et `connect-src` inchangés. Les favicons des sites et l'icône des serveurs Minecraft ne sont pas affichées (icône locale générique).

### 9.6 Filtre par source (`feed/filter.rs`, pur ; N15)
```rust
pub struct FeedFilter {
    /// Vide = tous les auteurs. Comparaison après normalisation (§9.3) : trim, insensible à la casse (Unicode simple : to_lowercase).
    pub authors: Vec<String>,          // 0 à 10 entrées, 1 à 100 caractères chacune, sans contrôle ni bidi
    /// Vide = aucun critère de titre. Article retenu si son titre CONTIENT l'un des fragments (insensible à la casse).
    pub title_contains: Vec<String>,   // 0 à 10 entrées, 1 à 100 caractères chacune
}
pub fn matches(filter: &FeedFilter, item: &FeedItem) -> bool;
```
- Règle : (`authors` vide **ou** `author` non nul et égal à l'un d'eux) **et** (`title_contains` vide **ou** `title` non nul contenant l'un d'eux). Un article sans auteur est écarté dès qu'un filtre d'auteur existe.
- Fragments de titre en **sous-chaîne**, pas en expression régulière (lisible pour Marius, aucun risque de motif pathologique, aucun échappement à expliquer).
- Le filtre est enregistré avec la source (§12, `feed_filters`), modifié par `feed_filter_set` (sans dialogue : il ne change pas ce qui est contacté). Il s'applique **avant** l'enregistrement dans l'historique et **à la lecture** : un article écarté n'entre pas dans l'historique (N15) ; un filtre resserré masque aussi les articles déjà enregistrés qui ne passent plus (ils restent en base jusqu'à l'élagage, et réapparaissent si le filtre est rétabli).
- Exemple Hypixel : `skyblock-alpha` → `{ authors: ["Hypixel Team"], titleContains: [] }` ; les deux autres flux sans filtre.

### 9.7 Historique (`feed/history.rs` + stockage, N8)
- Table Rust seulement `feed_items` (§12) : un article par `(target_id, item_id)`.
- Fusion après chaque 200, dans **une** transaction `BEGIN IMMEDIATE` : vérifier que la cible existe **et que son URL est toujours celle qui a été requêtée** (sinon : rien n'est écrit, §5.8) ; pour chaque article retenu par le filtre, insertion s'il est nouveau (`first_seen_at` = maintenant), sinon mise à jour de `title`, `url`, `published_at`, `excerpt`, `author`, `last_seen_at` (le serveur a pu corriger un titre) ; `first_seen_at` conservé. Un article disparu du flux **reste** dans l'historique.
- Élagage : au plus **200** articles par source ; au-delà, suppression des plus anciens par `COALESCE(published_at, first_seen_at)` puis `first_seen_at`. Fusion et élagage dans la même transaction.
- Lecture : articles de la source qui passent le filtre courant, triés par `COALESCE(published_at, first_seen_at)` décroissant, puis `first_seen_at` décroissant ; **50** renvoyés.
- Revalidation à la lecture : chaque ligne relue repasse les bornes de §9.3 et `clean_text` ; ligne invalide → ignorée.
- Pas d'état lu/non lu (tranché : rss-widget W9) ; pas d'export JSON de l'historique (contenu public, reconstructible) ; inclus dans les sauvegardes de la base (comme toute table).

---

## 10. Secrets (principes validés par Marius, N14 ; implémentation en phase 6)

- Stockage : **gestionnaire d'identifiants Windows**, côté Rust seulement (crate `keyring` 4.x avec le magasin Windows, ou API Win32 `CredWriteW`/`CredReadW` directe : choix de crate reporté à la spec GitHub, N14). Nom de cible `homebase/<usage>` (ex. `homebase/github`). Jamais en base, jamais dans `settings`, jamais dans les exports (le coffre est hors du dossier de données), jamais dans les journaux.
- Saisie : un champ de l'interface transmet le jeton **une fois** à `secret_set(kind, value)` ; aucune commande ne le relit (`secret_status(kind) → { present: bool }`, `secret_delete(kind)`). Risque accepté : le jeton transite par la WebView au moment de la saisie.
- Usage : attaché **uniquement** à un `Endpoint` fixe (ex. `GitHubApi`, hôte `api.github.com`), appelé sans redirection (`Policy::none()`, une 3xx = erreur) ; jamais à une cible de `net_targets` ; jamais dans une URL (en-tête `Authorization` seulement) ; valeur d'en-tête marquée sensible (`HeaderValue::set_sensitive(true)`).
- Erreurs : `401`/`403` → `unauthorized` sans détail ; le jeton n'apparaît dans aucune erreur ni charge renvoyée.
- Permission de widget `secrets` : à ajouter à l'ADR-001 §3.8 par amendement au moment de GitHub (point ouvert 3 de l'ADR-001).

---

## 11. Contrat IPC (figé avant tout lot ; ne change pas sans amender cette spec)

Erreurs : objet `{ "kind": <snake_case>, … }` (champs en camelCase), comme `DataError` et `WeatherError`. Toutes les commandes sont `async`. Chaque commande prend `backup: State<'_, BackupState>` pour construire son `DataCtx` (`DataCtx::from_backup`, F16) plus les états réseau dont elle a besoin (`NetClient`, `FeedState`, `ProbeState`, `NetSettingsState`, verrou de consentement).

### 11.1 Commandes
| Commande | Arguments (JS) | Succès | Écrit ? | Lot |
|---|---|---|---|---|
| `net_target_list` | `{}` | `NetTarget[]` (ordre `created_at` croissant, puis `id`) | non | OH2 |
| `net_target_request` | `{ id: string, input: NetTargetInput }` | `NetTarget` créée (après dialogue) | oui | OH2 |
| `net_target_update` | `{ id: string, input: NetTargetInput }` | `NetTarget` modifiée (dialogue si l'identité change, §5.8) | oui | OH2 |
| `net_target_rename` | `{ id: string, label: string }` | `NetTarget` | oui | OH2 |
| `net_target_delete` | `{ id: string }` | `null` (idempotent : absente → `null`) | oui | OH2 |
| `net_settings_get` | `{}` | `NetSettings` | non | OH3 |
| `net_settings_set` | `{ settings: NetSettings }` | `NetSettings` enregistré | oui | OH3 |
| `feed_fetch` | `{ targetId: string, force: boolean }` | `FeedSnapshot` | oui (historique) | OH3 |
| `feed_items` | `{ targetId: string }` | `FeedSnapshot` construit depuis l'historique, **sans requête réseau** (`fromCache: true`) | non | OH3 |
| `feed_filter_set` | `{ targetId: string, filter: FeedFilter \| null }` | `FeedFilter \| null` enregistré (`null` = aucun filtre) | oui | OH3 |
| `probe_run` | `{ targetId: string }` | `ProbeResult` | non | OH4 (TCP, HTTP), OH5 (Minecraft) |

« Écrit » = appelle `ctx.ensure_writable()` **en premier** (restauration armée → `unavailable`, avant tout accès disque ou réseau). N9 = b : pas de `net_target_consent` en v1 (§12).

### 11.2 Entrées
```ts
type NetTargetInput =
  | { kind: 'feed'; url: string; label?: string }
  | { kind: 'http_probe'; url: string; label?: string }
  | { kind: 'tcp_probe'; host: string; port: number; label?: string }
  | { kind: 'minecraft_probe'; host: string; port: number; label?: string };   // OH5
interface FeedFilter { authors: string[]; titleContains: string[] }
interface NetSettings { feedIntervalMinutes: 15 | 30 | 60 | 120 }
```
- `id` de `net_target_request` : UUID v4 en minuscules généré par le front (convention O3, ADR-002 §3.3), `validate::new_id` → sinon `invalid_input { field: "id" }`. `id` des autres commandes et `targetId` : aucune validation de forme préalable ; un identifiant mal formé ne désigne aucune ligne (`not_found`, ou `null` pour `net_target_delete`), comme les commandes de données.
- `url` : ≤ 2048 caractères après `trim`, politique §6.2 ; `host` : 1 à 253 caractères ; `port` : entier 1..65535 (un nombre non entier est refusé par la désérialisation : chaîne ``invalid args ` `` → `invalid_input` côté front) ; `label` : `validate::trimmed_text(label, 100, "label")` (`hb_trim`, 1 à 100 unités UTF-16), sans caractère de contrôle ni bidi ; absent → hôte affiché (ASCII ; pour une URL LAN : `IP:port`).
- `minecraft_probe` est refusé (`invalid_input { field: "input" }`) tant qu'OH5 n'est pas livré.
- `FeedFilter` : bornes §9.6 après `trim` ; doublons (insensibles à la casse) retirés ; deux listes vides équivalent à `null`.
- `NetSettings.feedIntervalMinutes` : 15, 30, 60 ou 120, sinon `invalid_input { field: "feedIntervalMinutes" }`.
- Clés inconnues refusées (`deny_unknown_fields`, S9) : un `scope` envoyé par le front donne `invalid_input`.

### 11.3 Sorties (clés camelCase exactes)
```jsonc
// NetTarget
{ "id": "…uuid…", "kind": "feed", "scope": "public", "label": "SkyBlock Alpha",
  "url": "https://hypixel.net/skyblock-alpha/index.rss", "host": "hypixel.net", "port": null,
  "consentedAt": "2026-12-10T10:00:00.000Z", "createdAt": "…", "updatedAt": "…" }
// NetTarget LAN (NAS)
{ "id": "…", "kind": "http_probe", "scope": "lan", "label": "OpenMediaVault",
  "url": "http://192.168.0.253/", "host": "192.168.0.253", "port": null, "consentedAt": "…", … }

// NetSettings
{ "feedIntervalMinutes": 30 }

// FeedSnapshot
{ "targetId": "…", "fetchedAt": "2026-12-10T10:00:00.000Z", "fromCache": false, "notModified": false,
  "finalHost": "hypixel.net", "title": "SkyBlock Alpha", "siteUrl": "https://hypixel.net/skyblock-alpha/",
  "filter": { "authors": ["Hypixel Team"], "titleContains": [] },
  "items": [ { "id": "3f2a…(32 hex)", "title": "…", "url": "https://hypixel.net/threads/…", "publishedAt": "…Z",
               "firstSeenAt": "…Z", "excerpt": "…", "author": "Hypixel Team" } ] }

// ProbeResult (HTTP)
{ "targetId": "…", "checkedAt": "…Z", "fromCache": false, "reachable": true,
  "latencyMs": 2, "httpStatus": 200, "failure": null, "minecraft": null }
// ProbeResult (Minecraft, OH5)
{ "targetId": "…", "checkedAt": "…Z", "fromCache": false, "reachable": true,
  "latencyMs": 118, "httpStatus": null, "failure": null,
  "minecraft": { "motdLines": ["Hypixel Network [1.8-1.21]", "SKYBLOCK …"],
                 "versionName": "Requires MC 1.8 / 1.21", "playersOnline": 31245, "playersMax": 200000 } }
```
- `NetTarget.url` : présent pour `feed` et `http_probe`, `null` pour `tcp_probe` et `minecraft_probe` ; `port` : nombre pour `tcp_probe` et `minecraft_probe`, `null` sinon ; `consentedAt` : toujours un instant en v1 (N9 = b). L'URL d'une cible est une donnée saisie par Marius, pas un secret.
- `FeedSnapshot` : `fetchedAt` = instant du dernier succès réseau de la source (ou `null` si aucun depuis le démarrage, pour `feed_items`) ; `title`, `siteUrl`, `finalHost` : ceux du dernier succès depuis le démarrage, sinon `null` ; `items` : 0 à 50 articles de l'historique filtré (§9.7).
- `ProbeResult.failure` : `null` si joignable, sinon `"refused" | "timeout" | "unreachable" | "dns" | "tls" | "forbidden_address" | "blocked" | "network" | "invalid_response"` (`invalid_response` : Minecraft seulement). **Une cible injoignable n'est pas une erreur** : `probe_run` résout normalement avec `reachable: false`. `httpStatus` : `null` pour une sonde TCP ou Minecraft ou sans réponse. `latencyMs` : entier ≥ 0, `null` si injoignable. `minecraft` : `null` sauf `minecraft_probe` joignable ; `motdLines` : 0 à 4 chaînes de 1 à 120 caractères ; `versionName` : chaîne de 1 à 100 caractères ou `null` ; `playersOnline`, `playersMax` : entiers 0..=2 147 483 647 ou `null`. Aucune image, aucun nom de joueur (N18).

### 11.4 Erreurs (rejet de `invoke`)
Une seule énumération Rust `NetCommandError` (`src/net/command_error.rs`, `#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]`), avec `From<DataError>` : `InvalidInput { field }` → `invalid_input` ; `NotFound` → `not_found` ; `LimitReached` → `limit_reached` ; `Busy` → `busy` ; `Unavailable` → `unavailable` ; `Conflict`, `Constraint`, `Forbidden`, `CorruptData`, `Database` → `storage` (un conflit d'index unique à l'insertion est d'abord relu et rendu en `already_exists`).

| `kind` | Champs | Commandes | Sens |
|---|---|---|---|
| `invalid_input` | `field` | toutes | Entrée refusée (forme, longueur, clé inconnue, valeur hors liste) |
| `forbidden_url` | `reason`: `invalid` \| `scheme` \| `credentials` \| `too_long` \| `port` \| `local_name` \| `single_label` \| `lan_not_allowed` | request, update | Politique d'URL ou d'hôte (§6.2) |
| `forbidden_address` | — | request, update, fetch | IP littérale ou résolue interdite (§6.1) |
| `private_name` | — | request, update | Nom qui résout vers le réseau local : saisir l'IP (N3) |
| `dns` | — | request, update, fetch | Nom introuvable |
| `already_exists` | `id` | request, update | Doublon d'identité (ou d'identifiant) ; `id` = cible existante |
| `limit_reached` | — | request | 50 cibles |
| `declined` | — | request, update | Refus dans le dialogue |
| `dialog_busy` | `retryAfterMs` | request, update | Dialogue déjà ouvert (`retryAfterMs: 1000`), ou refus récent (temps restant sur 10 s) (§5.4) |
| `window_hidden` | — | request, update | Fenêtre principale cachée |
| `not_found` | — | update, rename, fetch, items, filter, run | Cible absente (ou ligne invalide à la relecture, §12) |
| `wrong_kind` | — | update, fetch, items, filter, run | Commande de flux sur une sonde, ou l'inverse ; modification qui change de famille |
| `client_unavailable` | — | fetch, run | Client HTTP non construit |
| `network`, `timeout` | — | fetch | Connexion, TLS, lecture ; délai |
| `upstream_status` | `status`, `retryAfterMs?` | fetch | Statut hors 2xx et 304 (`retryAfterMs` pour 429/503) |
| `blocked` | `retryAfterMs` | fetch | Défi anti-robot détecté (§8.6) |
| `too_many_redirects`, `insecure_redirect` | — | fetch | §6.4 |
| `too_large` | — | fetch | > 4 Mio |
| `not_a_feed` | — | fetch | `text/html` |
| `invalid_response` | — | fetch | Content-Type, redirection illisible, pré-analyse, parsing, 304 inattendu |
| `throttled` | `retryAfterMs` | fetch, run | Intervalle, recul ou blocage d'hôte, sans historique ni résultat à renvoyer |
| `busy` | — | toutes celles qui touchent la base | Base occupée au-delà de 5 s (`DataError::Busy`) |
| `unavailable` | — | écritures (§11.1), et toutes si la base est introuvable | Restauration armée (T7) ou fichier de base absent |
| `storage` | — | toutes celles qui touchent la base | Autre erreur SQLite (journalisée par son code seulement) |

**Front** (F17) : les erreurs réseau ne passent **pas** par `invokeCommand` (qui les écraserait en `unknown`). Chaque adaptateur a sa traduction, fermée : `kind` connu de la table ci-dessus → même `kind` ; chaîne ``invalid args ` `` → `invalid_input` ; hors Tauri → `unavailable` ; autre → `unknown`. Classes : `NetAccessError` (`data/net-access.ts`), `FeedError` (`core/feeds/feed-error.ts`), `ProbeError` (`core/probes/probe-error.ts`) ; une réponse de forme inattendue → `corrupt_data` (dépôt) ou `invalid_response` (services), comme `wire.ts` et la météo.

---

## 12. Persistance (modèle O3 ; couplages §20 résolus)

Quatre tables, **Rust seulement** (aucun SQL front : garde générale `data/front-sql-guard.spec.ts` ; accès Rust par `DataCtx`, `with_conn!`, `BEGIN IMMEDIATE` pour toute écriture de plusieurs instructions ou lecture suivie d'une écriture dépendante), dans **une** migration, **`V9__net_access.sql`** (V8 est la dernière, F6). Texte figé en revue ; style de V8. `INSTANT(c)` ci-dessous désigne **exactement** le `CHECK` de `created_at` dans V8 (`c GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'`), écrit en entier dans le fichier, **suivi de `AND instr(c, char(0)) = 0`** (amendement du 2026-12-10, revue OH2a, I3 : `length()` et `GLOB` s'arrêtent au premier caractère NUL ; sans ces gardes, un texte `'a'||char(0)||…` de 100 000 caractères passait les `CHECK`. Les bornes de longueur des textes sont doublées par `length(CAST(x AS BLOB))`, en octets : 4 × la borne en caractères pour les textes libres, la borne elle-même pour `url` et `host` de `net_targets`, déjà ASCII).
```sql
-- V9__net_access : accès réseau sortants (spec http-client) : cibles consenties, filtres et
-- historique des flux, réglage d'actualisation.
-- Ces tables ne sont lues et écrites QUE par les commandes Rust des modules net, feed et probe :
-- aucun SQL côté front.
-- net_targets.kind : 'feed' (URL https publique), 'http_probe' (URL), 'tcp_probe' et
-- 'minecraft_probe' (host + port). scope déduit par Rust ('lan' = IP littérale privée).
-- consented_at : NULL réservé à un futur import « à confirmer » (N9 = a) ; toujours renseigné en v1.
-- net_settings : une ligne au plus (id = 1) ; absente = 30 minutes.
-- Immuable dès son premier lancement sur une base, même de développement. Pas de BEGIN/COMMIT
-- ni de PRAGMA ici : sqlx exécute chaque migration dans une transaction.

CREATE TABLE net_targets (
  id           TEXT    NOT NULL PRIMARY KEY
               CHECK (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*' AND instr(id, char(0)) = 0),
  kind         TEXT    NOT NULL
               CHECK (kind IN ('feed', 'http_probe', 'tcp_probe', 'minecraft_probe')),
  scope        TEXT    NOT NULL CHECK (scope IN ('public', 'lan')),
  url          TEXT    NULL CHECK (url IS NULL OR (length(url) BETWEEN 1 AND 2048 AND length(CAST(url AS BLOB)) <= 2048)),
  host         TEXT    NOT NULL CHECK (length(host) BETWEEN 1 AND 253 AND length(CAST(host AS BLOB)) <= 253),
  port         INTEGER NULL CHECK (port IS NULL OR port BETWEEN 1 AND 65535),
  label        TEXT    NOT NULL
               CHECK (length(trim(label)) >= 1 AND length(label) <= 100
                      AND length(CAST(label AS BLOB)) <= 400),
  consented_at TEXT    NULL CHECK (consented_at IS NULL OR INSTANT(consented_at)),
  created_at   TEXT    NOT NULL CHECK (INSTANT(created_at)),
  updated_at   TEXT    NOT NULL CHECK (INSTANT(updated_at)),
  CHECK ((kind IN ('tcp_probe', 'minecraft_probe')) = (url IS NULL)),
  CHECK ((kind IN ('tcp_probe', 'minecraft_probe')) = (port IS NOT NULL)),
  CHECK (NOT (kind = 'feed' AND scope = 'lan'))
) STRICT;

CREATE UNIQUE INDEX net_targets_identity_idx
  ON net_targets (kind, COALESCE(url, ''), host, COALESCE(port, 0));

CREATE TABLE feed_filters (
  target_id      TEXT NOT NULL PRIMARY KEY
                 REFERENCES net_targets (id) ON DELETE CASCADE,
  authors        TEXT NOT NULL CHECK (json_valid(authors) AND json_type(authors) = 'array'),
  title_contains TEXT NOT NULL
                 CHECK (json_valid(title_contains) AND json_type(title_contains) = 'array'),
  updated_at     TEXT NOT NULL CHECK (INSTANT(updated_at))
) STRICT;

CREATE TABLE feed_items (
  target_id     TEXT NOT NULL REFERENCES net_targets (id) ON DELETE CASCADE,
  item_id       TEXT NOT NULL CHECK (length(item_id) = 32 AND item_id NOT GLOB '*[^0-9a-f]*' AND instr(item_id, char(0)) = 0),
  title         TEXT NULL CHECK (title IS NULL OR (length(title) <= 300 AND length(CAST(title AS BLOB)) <= 1200)),
  url           TEXT NULL CHECK (url IS NULL OR (length(url) <= 2048 AND length(CAST(url AS BLOB)) <= 8192)),
  published_at  TEXT NULL CHECK (published_at IS NULL OR INSTANT(published_at)),
  excerpt       TEXT NULL CHECK (excerpt IS NULL OR (length(excerpt) <= 500 AND length(CAST(excerpt AS BLOB)) <= 2000)),
  author        TEXT NULL CHECK (author IS NULL OR (length(author) <= 100 AND length(CAST(author AS BLOB)) <= 400)),
  first_seen_at TEXT NOT NULL CHECK (INSTANT(first_seen_at)),
  last_seen_at  TEXT NOT NULL CHECK (INSTANT(last_seen_at)),
  PRIMARY KEY (target_id, item_id)
) STRICT;

CREATE INDEX feed_items_order_idx
  ON feed_items (target_id, COALESCE(published_at, first_seen_at) DESC);

CREATE TABLE net_settings (
  id                    INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  feed_interval_minutes INTEGER NOT NULL CHECK (feed_interval_minutes IN (15, 30, 60, 120)),
  updated_at            TEXT    NOT NULL CHECK (INSTANT(updated_at))
) STRICT;
```
- Enregistrement de V9 sur le modèle de V8 : `src/db.rs` (`migrations()`), `migrations/checksums.json`, `backup/sqlite.rs` (test de `supported_schema_version()` → 9), `backup/validate_tests.rs` (`expected_schema_of_version_9_matches_a_real_database`, qui vérifie les quatre tables), tests de schéma front (`data/migrations.spec.ts`, `test:data`) s'ils listent les tables. Une archive restaurée en V8 est migrée au redémarrage par le mécanisme existant.
- Clés étrangères : actives sur toute connexion `data::connect` (F16) ; la suppression d'une cible emporte son filtre et son historique. Un test le vérifie.
- `host` : forme ASCII (punycode) ou IP littérale normalisée (IPv6 sans crochets).
- **Revalidation à la lecture** (défense en profondeur ; une base peut avoir été restaurée) : chaque cible relue repasse `parse_target_url` + `check_public_url`/`check_lan_url` (ou `check_tcp_target` / `check_minecraft_target`), la cohérence `scope`/`host`/`url`, et `consented_at` non nul (N9 = b) ; chaque filtre ses bornes ; chaque article ses bornes ; le réglage sa liste. Ligne invalide → ignorée (journal : genre seulement), `not_found` pour les commandes qui visent une cible invalide.
- N9 = b (v1) : aucune cible, aucun filtre, aucun réglage réseau dans l'export de configuration JSON ; `config_transfer.rs` n'est pas modifié. Si N9 = a est retenu plus tard : commande `net_target_consent`, erreur `not_consented`, nouvelle `formatVersion` d'export ; la colonne `consented_at` nullable l'accueille sans changer le schéma.
- Validateurs HTTP en mémoire seulement (§8.3).
- Règle de localisation du SQL (Rust, hors tests) : `net_targets` dans `src/net/targets/` seulement ; `net_settings` dans `src/net/settings.rs` ; `feed_filters`, `feed_items` dans `src/feed/` (et la lecture de `net_targets` passe par `net::targets::store`).

---

## 13. Capabilities, CSP, garde-fous, bundle

- `build.rs` (`AppManifest::commands`) et **les deux** `invoke_handler` de `lib.rs` (et leurs tests `commands_are_registered_in_both_invoke_handlers`, `build_rs_lists_the_commands`) : + `net_target_list`, `net_target_request`, `net_target_update`, `net_target_rename`, `net_target_delete` (OH2) ; `net_settings_get`, `net_settings_set`, `feed_fetch`, `feed_items`, `feed_filter_set` (OH3) ; `probe_run` (OH4). OH5 n'ajoute **aucune** commande. Fichiers `permissions/autogenerated/<commande>.toml` générés et commités.
- `default.json` : + `allow-net-target-list`, `allow-net-target-request`, `allow-net-target-update`, `allow-net-target-rename`, `allow-net-target-delete`, `allow-net-settings-get`, `allow-net-settings-set`, `allow-feed-fetch`, `allow-feed-items`, `allow-feed-filter-set`, `allow-probe-run`, placées après `allow-weather-geocode`, dans cet ordre (onze ; 79 → 90 permissions d'app après OH4). Description complétée par une phrase, **sans nom d'hôte** : « The net_target_* commands manage the outbound allowlist (net_targets, Rust only); adding a target or changing its host, port or protocol requires a native consent dialog opened from Rust. net_settings_* only read and write the feed refresh interval, from a fixed list. feed_* and probe_run only take a target id, never a URL or a host; public connections go through a resolver that refuses non-public addresses and a per-host rate limiter, LAN probes only reach the consented IP literal, and the Minecraft probe only sends a status request and returns plain text. Feed history, filters and network settings live in Rust-only tables. Still no http:* permission; the CSP connect-src stays local. »
- **Aucune** permission `dialog:*`, `http:*`, `core:*` ajoutée ; `debug.json` et `tauri.conf.json` (CSP) **inchangés** (`debug_capability_is_exact` et `csp_is_exact` le vérifient déjà).
- `capability_tests.rs` (en plus des gardes existantes, F3) :
  - liste exacte de `default.json` mise à jour à chaque lot ;
  - `net_commands_add_exactly_eleven_permissions` (après OH4 ; en OH2 et OH3, compteur partiel) : `allow-net-target-` 5, `allow-net-settings-` 2, `allow-feed-` 3, `allow-probe-` 1 ;
  - `outbound_commands_take_no_url` : dans `src/feed/mod.rs` et `src/probe/mod.rs`, aucune fonction annotée `#[tauri::command]` n'a de paramètre nommé `url`, `host` ou `port` (lecture du source) ;
  - `lan_client_is_only_used_by_probes` : l'identifiant `lan_client` n'apparaît que dans `src/net/` et `src/probe/` (parcours des fichiers `src/**/*.rs`) ;
  - `raw_tcp_only_in_probes` (OH4) : `TcpStream::connect` n'apparaît que dans `src/probe/tcp.rs` (hors tests) ;
  - `no_dangerous_tls_or_proxy` : aucun `danger_accept_invalid` ni `.proxy(` dans `src/` ; reqwest sans feature `gzip`, `brotli`, `zstd`, `deflate`, `cookies`, `http2`, `system-proxy`, `rustls`, `default-tls` dans `Cargo.toml` ; pas de `tauri-plugin-http` ; `feed-rs` sans feature `sanitize` ; aucune crate de client DNS (`hickory`, `trust-dns`) (N17) ;
  - `no_hardcoded_feed_hosts` : aucun `hypixel.net` dans `src/**/*.rs` hors `fixtures` et tests (les sources sont des données de Marius) ;
  - `net_sql_stays_in_net_modules` : les noms `net_targets`, `net_settings`, `feed_filters`, `feed_items` n'apparaissent, dans `src/**/*.rs` hors tests, que dans les fichiers autorisés de §12 (règle de localisation).
- Front : garde de lint `apps/web/scripts/check-no-raw-html.mjs`, branchée dans `npm run lint` : aucun `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `bypassSecurityTrust` dans `apps/web/src/app/**` hors `*.spec.ts` (les specs gardent `document.body.innerHTML = ''`). `data/front-sql-guard.spec.ts` (existant) couvre déjà l'absence de SQL front, y compris sur les nouvelles tables.
- Bundle front : `core/feeds`, `core/probes` importés seulement par leurs widgets et par la page Réglages (chunks paresseux) ; jeton `NET_ACCESS_REPOSITORY` dans `data/net.tokens.ts`, hors barrel, chargé à la demande comme `content.tokens.ts` ; la garde de CI sur le bundle initial reste verte. *Amendement (rss-widget RW2, 2026-12-11)* : la garde `check-initial-bundle` interdit aussi `feed_fetch`.
- Binaire Rust : taille de l'installateur NSIS mesurée avant/après OH3 (feed-rs, `mediatype`, `uuid`), notée dans le rapport.
- `cargo audit` vert après chaque lot ; aucune exception ajoutée sans décision du coordinateur (les deux exceptions existantes de `.cargo/audit.toml` restent).

---

## 14. Cas limites

| # | Cas | Comportement |
|---|---|---|
| L1 | URL de flux `http://…` | `forbidden_url { reason: scheme }` (N2) |
| L2 | `https://192.168.1.10/feed` saisi comme flux | `forbidden_url { reason: lan_not_allowed }` |
| L3 | `http://NAS/`, `https://nas.local/` comme sonde | `single_label` ; `private_name` après le clic « Autoriser » (nas.local résout en privé ; §5.3, étape 5) ; message « saisissez l'adresse IP » |
| L4 | `https://localtest.me/` (DNS public → 127.0.0.1) | `forbidden_address` à l'ajout (après le clic, §5.3 étape 5), et à chaque connexion si le DNS change |
| L5 | `https://[::ffff:127.0.0.1]/`, `https://2130706433/`, `https://0x7f.1/`, `https://[::1]/`, `https://0.0.0.0/` | `forbidden_address` |
| L6 | DNS qui renvoie une IP publique et une privée | `forbidden_address` (tout ou rien) |
| L7 | Rebinding : public à l'ajout, privé ensuite | `forbidden_address` à la requête suivante |
| L8 | Redirection vers `http://`, vers `https://127.0.0.1`, vers `https://10.0.0.1`, 4e saut, boucle A→B→A | `insecure_redirect` ; `forbidden_address` ; `forbidden_address` ; `too_many_redirects` |
| L9 | 301 permanent vers un autre hôte public | Suivi ; `finalHost` différent ; URL stockée inchangée (Marius peut la modifier, avec dialogue) |
| L10 | Réponse de 5 Mio, `Content-Length` menteur, corps sans fin | `too_large` ; `too_large` ; `timeout` (15 s par requête, 30 s au total) |
| L11 | XML à 10 000 niveaux, DTD interne (« billion laughs »), 10 000 attributs | `invalid_response` par la pré-analyse, sans appeler feed-rs |
| L12 | Flux déclaré en ISO-8859-1 / windows-1252 | Décodé (quick-xml `encoding`) ; octets invalides → `invalid_response` |
| L13 | `<script>`, `onerror=`, `javascript:` dans titre, description ou lien | Texte brut (balises retirées, contenu de `script` supprimé) ; lien → `null` |
| L14 | Titre de 1 Mo, 5 000 entrées, dates en 1970 ou 2099, identifiants en double, entrée sans identifiant | Tronqué à 300 ; 100 lues, 50 renvoyées ; `publishedAt: null` ; premier gardé ; identifiant déterministe haché (§9.3 : guid, sinon lien, sinon contenu), stable d'une récupération à l'autre ; entrée entièrement vide ignorée |
| L15 | Flux sans entrée | Historique inchangé ; succès |
| L16 | Deux widgets RSS sur la même source | Même cible, même filtre, même historique, une requête |
| L17 | Double clic « Enregistrer » (ajout ou modification) | Second appel : `dialog_busy` ; si le premier a abouti : `already_exists` |
| L18 | Un script appelle `net_target_request` ou `net_target_update` en boucle | Un dialogue à la fois, 10 s d'attente après un refus, rien sans clic ; fenêtre cachée → `window_hidden` |
| L19 | Suppression d'une cible pendant un `feed_fetch` | La requête se termine ; rien n'est enregistré (la fusion vérifie l'existence de la cible dans sa transaction) ; appels suivants `not_found` |
| L20 | Démarrage automatique avant le réseau | `dns`/`network` ; le front affiche l'historique (`feed_items`) ; recul ; relance sur `online` |
| L21 | 429 avec `Retry-After: 120` sur un flux hypixel.net | `upstream_status { status: 429, retryAfterMs: 120000 }` ; **les trois** flux de l'hôte attendent 2 min (réponse depuis l'historique entre-temps) |
| L22 | 429 sans `Retry-After` | Hôte bloqué 15 min |
| L23 | Trois flux du même hôte au démarrage | Requêtes espacées de 60 s (0, 60, 120 s) |
| L24 | Défi Cloudflare (`cf-mitigated: challenge`) | `blocked`, hôte bloqué 1 h, aucun contournement (§8.6) |
| L25 | `skyblock-alpha` : 20 articles dont quelques-uns de « Hypixel Team » (3 dans la réponse réelle du 2026-12-10, fixture S11) | Seuls ceux-là sont enregistrés ; les fils de joueurs jamais stockés ; au fil des semaines, l'historique accumule les notes officielles (200 max) |
| L26 | `<author>` seul au format « invalid@example.com (Hypixel Team) » | `author: "Hypixel Team"` |
| L27 | Auteur « hypixel team » (casse différente), ou « Hypixel Team » suivi d'une espace insécable | Retenu (comparaison insensible à la casse après `clean_text`) |
| L28 | Filtre d'auteur et article sans auteur | Écarté |
| L29 | Filtre modifié (ajout d'un auteur) | Effet aux prochaines récupérations ; les articles déjà écartés ne reviennent que s'ils sont encore dans le flux (N15) |
| L30 | Article modifié par le forum (titre corrigé) | Mis à jour, `firstSeenAt` conservé |
| L31 | Article retiré du flux | Reste dans l'historique jusqu'à l'élagage (200) |
| L32 | NAS éteint | `probe_run` → `{ reachable: false, failure: "timeout" \| "unreachable" \| "refused" }` (pas un rejet) |
| L33 | NAS joignable seulement en HTTP (OMV, Nextcloud sur `192.168.0.253`) | Sonde `http_probe` LAN `http://192.168.0.253/` permise (N5) : statut + latence, corps non lu ; `https://192.168.0.253/` sans service HTTPS → `failure: "refused"` ; avec un certificat auto-signé → `failure: "tls"` (aucun contournement) ; l'interface conseille HTTP ou TCP |
| L34 | IP du NAS changée | Sonde injoignable ; « Modifier » dans Réglages, nouvelle IP, dialogue ; l'identifiant et les widgets sont conservés (L42) ; l'IP du NAS de Marius est fixe |
| L35 | Changement d'heure, fuseau | Sans effet (instants UTC, intervalles sur instants, `Retry-After` en secondes) ; le front formate dans le fuseau de l'utilisateur |
| L36 | Horloge reculée | Intervalles considérés écoulés (§8.4) ; `HostGate` ne recule jamais un blocage |
| L37 | Import d'une configuration JSON | Aucune cible n'y figure ni n'en est importée (N9 = b) ; les widgets réimportés qui citent un identifiant inconnu affichent « source absente » (mini-specs) (tranché : rss-widget W10, service-status-widget) |
| L38 | Restauration d'une archive | Cibles, filtres, historique et réglage restaurés (après redémarrage), revalidés à la lecture (§12) ; R6 ; une archive V8 est migrée en V9 |
| L39 | Hors Tauri (`npm run web:start`) | `unavailable`, aucun appel ; la section Réglages l'affiche |
| L40 | Conflits de synchronisation | Sans objet (mono-poste, pas de synchro) |
| L41 | Proxy obligatoire sur le réseau | Échec `network` (N11 ; Marius n'en a pas) |
| L42 | Modification de l'IP ou du port d'une sonde du NAS (`192.168.0.253:80` → `:8080`) | Dialogue de modification ; même identifiant ; cache de la sonde vidé ; `consentedAt` mis à jour |
| L43 | Renommage d'une cible (libellé seul), par `net_target_rename` ou par `net_target_update` à identité égale | Aucun dialogue |
| L44 | Modification de l'URL d'un flux | Dialogue ; filtre et historique conservés ; validateurs, recul et cache vidés ; une requête en vol sur l'ancienne URL n'écrit rien (§9.7) |
| L45 | Modification d'un flux en sonde, ou l'inverse | `wrong_kind`, aucun dialogue |
| L46 | Modification vers l'identité d'une autre cible | `already_exists { id: <autre> }`, aucun dialogue |
| L47 | Écriture (ajout, modification, filtre, réglage, `feed_fetch`) après l'armement d'une restauration | `unavailable`, rien n'est écrit ni envoyé ; `feed_items`, `net_target_list`, `probe_run` restent permis |
| L48 | Réglage passé de 30 à 15 min | Effet au prochain appel (intervalle recalculé) ; 60 s par hôte, `Retry-After`, recul et blocage restent prioritaires ; « Actualiser » : 2 min au plus souvent |
| L49 | `net_settings_set` avec 10, 0, 15.5 ou `"15"` | `invalid_input` (valeur hors liste ou type refusé) ; réglage inchangé |
| L50 | Aucun réglage enregistré, ou valeur hors liste écrite en base hors application | 30 min |
| L51 | Serveur Minecraft : longueur de paquet de 4 octets de VarInt, valeur > 98 305, VarInt de 6 octets, longueur de chaîne négative ou supérieure au paquet, id ≠ `0x00`, UTF-8 invalide, octets en trop | `reachable: false`, `failure: "invalid_response"`, **sans allocation** de la longueur annoncée |
| L52 | Serveur Minecraft qui envoie 1 octet par seconde | `failure: "timeout"` au bout de 5 s |
| L53 | JSON d'état non objet, profond de 200 niveaux, `description` récursive (2 000 `extra` imbriqués), MOTD avec `§k`, `<script>`, bidi, 50 lignes | `invalid_response` (non objet, profondeur serde_json) ; aplatissement arrêté à 16 niveaux / 1 000 nœuds / 2 000 caractères ; texte brut sans codes ni contrôles ; 4 lignes de 120 caractères au plus |
| L54 | `players.online` = -5, 1e12, `"many"` ; `version.name` absent ; `favicon` de 90 Kio | `null` ; `versionName: null` ; icône ignorée (jamais renvoyée) |
| L55 | Pong absent, différent ou en retard | Résultat renvoyé (joignable, infos), `latencyMs` = durée de la connexion TCP |
| L56 | Serveur antérieur à 1.7, ou service non Minecraft sur le port | `reachable: false`, `failure: "invalid_response"` (ou `timeout`) ; pas de ping hérité |
| L57 | Nom de serveur publié seulement par SRV (`play.example.com` sans A/AAAA) | `dns` à l'ajout (N17 = a) ; l'interface invite à saisir l'hôte et le port réels |
| L58 | Sonde Minecraft vers `192.168.0.253:25565` sans serveur | `reachable: false`, `failure: "refused"` |
| L59 | Sonde Minecraft ou HTTP vers le port 9100 (imprimante) | `forbidden_url { reason: port }` ; la sonde TCP (qui n'envoie rien) reste permise |
| L60 | `mc.hypixel.net` sondé par deux widgets | Même cible : une demande d'état par minute au plus (`HostGate`), résultat en cache 30 s |
| L61 | Ligne invalide dans `net_targets`, par exemple après la restauration d'une archive modifiée à la main (revalidation à la lecture, §12) | Absente de `net_target_list`, `not_found` ailleurs ; elle compte quand même dans la limite de 50 et peut rendre `already_exists` avec un id que l'interface n'affiche pas. Risque accepté (revue OH2a, M7) : cas improbable sur un poste mono-utilisateur. Pour s'en sortir, restaurer une autre archive |
| L62 | Un script appelle `net_target_request` en boucle avec `https://<donnée>.attaquant.example/` (exfiltration par DNS) | Aucune requête DNS sans clic sur « Autoriser » (§5.3, étape 5) : chaque essai donne au mieux un dialogue visible, puis 10 s d'attente après un refus |

---

## 15. Découpage en lots (pour `implementer`, Sonnet)

### 15.0 Ordre et prérequis
| Lot | Contenu | Dépend de | Budget |
|---|---|---|---|
| **OH1** | Cœur `net` : adresses, politique d'URL (dont `is_bad_port` étendu, `check_minecraft_target`), résolveur gardé, boucle de redirections sur transport abstrait, régulateur par hôte, détection de défi ; client public muni du résolveur ; météo inchangée | — (N2, N4, N7, N11, N16 validés) | ~45 étapes |
| **OH2** | Migration V9 (quatre tables), stockage des cibles, consentement natif, `NetCommandError`, commandes `net_target_*` (dont `update`), capabilities, dépôt front `NetAccessRepository`, page Réglages « Accès réseau » (liste, ajout, modification, retrait ; sans le réglage d'intervalle) | OH1 ; code O3 présent sur la branche (PR #38) ; N1, N3, N9, N13 validés | ~55 étapes : découper **OH2a** (Rust : migration, stockage, consentement, commandes, capabilities) et **OH2b** (front : dépôt, page, i18n) |
| **OH3** | Flux : feed-rs, pré-analyse, texte, auteur, liens, filtre, historique, `feed_fetch` / `feed_items` / `feed_filter_set`, `core/feeds` ; réglage d'intervalle (`net_settings_*`, contrôle dans la page) | OH2 ; N6, N8, N10, N15, N16 validés | ~55 étapes : découper **OH3a** (parsing pur) et **OH3b** (historique, commandes, réglage, front) |
| **OH4** | Sondes TCP et HTTP (LAN en clair permis) : client LAN, `probe_run`, `core/probes` | OH2 (OH3 non requis) ; N3, N4, N5, N12 validés | ~35 étapes |
| **OH5** | Sonde Minecraft : `probe/minecraft.rs`, `probe/minecraft_status.rs`, variante `minecraft_probe` de l'entrée, texte de consentement, option du formulaire, `ProbeResult.minecraft` | OH3 (`clean_text`) et OH4 ; N17 et N18 (validées le 2026-12-10) | ~30 étapes |

*Amendement (revue de fin de phase 3, 2026-12-29)* : les sous-lots front OH2b, OH3b2 et OH4b n'ont pas fait l'objet d'une revue séparée ; ils sont couverts par la revue de fin de phase 3 (2026-12-29, partie front).

OH1 peut démarrer tout de suite (fichiers disjoints : `src/net/**`, `src/weather/open_meteo.rs`, `Cargo.toml`, `Cargo.lock`). OH2 à OH5 modifient tous `default.json` (sauf OH5), `build.rs`, `lib.rs`, `capability_tests.rs` ou `fr.json` : **l'un après l'autre**, dans l'ordre OH2, OH3, OH4, OH5 (OH4 peut précéder OH3 si le coordinateur le décide ; OH5 vient en dernier). Au-delà du budget sans avoir fini : s'arrêter et rapporter.

Tests Rust : **aucun appel réseau sortant**. Les tests de bout en bout utilisent un `TcpListener` local sur `127.0.0.1` ; la logique de requête est testée par un transport factice ; la sonde Minecraft par `tokio::io::duplex`. Tests de stockage : base temporaire `make_database(&path, supported_schema_version(), false)`, `FixedClock`, `DataCtx` construit à la main (modèle `src/data/tests/support.rs`).

### 15.1 Lot OH1 : cœur `net`
Fichiers (sous `apps/desktop/src-tauri/`) :
```
créer    src/net/address.rs        classify (§6.1) + tests
créer    src/net/url_policy.rs     §6.2, BAD_PORTS (liste Fetch + 9100-9102), host_key, tcp_host_key,
                                   check_minecraft_target + tests
créer    src/net/resolver.rs       GuardedResolver, DenyAllResolver, check_resolved, resolve_public + tests
créer    src/net/fetch.rs          HttpTransport, RawResponse, fetch_public (§6.4), parse_retry_after, is_challenge (§8.6) + tests
créer    src/net/host_gate.rs      HostGate (§8.5) + tests (FixedClock)
modifier src/net/mod.rs            sous-modules ; NetError étendu ; NetClient : .dns_resolver(GuardedResolver), HostGate géré ;
                                   classify() parcourt source() (S3) ; transport reqwest de production ; get_json inchangé
modifier src/weather/open_meteo.rs From<NetError> étendu (nouvelles variantes), contrat météo inchangé
modifier Cargo.toml                tokio features = ["sync", "net", "time"] (rien d'autre)
```
Interfaces :
```rust
// src/net/mod.rs
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NetError {
    Unavailable, Forbidden, Timeout, Network, Status(u16), TooLarge, UnexpectedContentType,
    ForbiddenUrl(UrlPolicyError), ForbiddenAddress, LocalName, Dns,
    TooManyRedirects, InsecureRedirect, InvalidRedirect, Challenge,
}

// src/net/fetch.rs
pub struct OutboundRequest<'a> {
    pub accept: &'static str,
    pub if_none_match: Option<&'a str>,
    pub if_modified_since: Option<&'a str>,
    pub timeout: std::time::Duration,
}
pub struct RawResponse<B> {
    pub status: u16, pub location: Option<String>, pub content_type: Option<String>,
    pub content_length: Option<u64>, pub etag: Option<String>, pub last_modified: Option<String>,
    pub retry_after: Option<String>, pub server: Option<String>, pub cf_mitigated: Option<String>, pub body: B,
}
pub(crate) trait HttpTransport {
    type Body: ChunkSource + Send;
    fn send(&self, url: &reqwest::Url, request: &OutboundRequest<'_>)
        -> impl std::future::Future<Output = Result<RawResponse<Self::Body>, NetError>> + Send;
}
pub struct Fetched<B> { pub final_url: reqwest::Url, pub response: RawResponse<B> }
/// §6.4 : check_public_url à chaque saut ; MAX_REDIRECTS = 3.
pub(crate) async fn fetch_public<T: HttpTransport>(transport: &T, url: reqwest::Url, request: &OutboundRequest<'_>)
    -> Result<Fetched<T::Body>, NetError>;
/// Secondes entières → Some(ms) borné à [60 000, 21 600 000] ; autre valeur présente → Some(900 000) ; absent → None.
pub fn parse_retry_after(value: Option<&str>) -> Option<u64>;
/// §8.6, pur.
pub fn is_challenge(status: u16, content_type: Option<&str>, server: Option<&str>, cf_mitigated: Option<&str>) -> bool;
```
`WeatherError::from(NetError)` : `ForbiddenUrl`, `ForbiddenAddress`, `LocalName`, `TooManyRedirects`, `InsecureRedirect`, `InvalidRedirect` → `Forbidden` ; `Dns` → `Network` ; `Challenge` → `UpstreamStatus { status: 403 }`. Contrat météo (§4.3 de weather-widget) inchangé.

Tests (`#[cfg(test)]`) :
- `address.rs` : au moins une adresse dans et une juste hors de **chaque** plage de §6.1, dont : `9.255.255.255` Public, `10.0.0.0` Lan, `172.15.255.255` Public, `172.16.0.0` Lan, `172.31.255.255` Lan, `172.32.0.0` Public, `100.63.255.255` Public, `100.64.0.0` Lan, `100.127.255.255` Lan, `100.128.0.0` Public, `169.254.169.254` Forbidden, `192.168.0.253` Lan, `198.17.255.255` Public, `198.18.0.0` Forbidden, `198.20.0.0` Public, `223.255.255.255` Public, `224.0.0.1` Forbidden, `255.255.255.255` Forbidden ; IPv6 : `::` F, `::1` F, `::ffff:127.0.0.1` F, `::ffff:192.168.1.1` Lan, `::ffff:8.8.8.8` Public, `::127.0.0.1` F, `64:ff9b::8.8.8.8` Public, `64:ff9b::10.0.0.1` F, `64:ff9b:1::1` F, `100::1` F, `2001::1` F, `2001:db8::1` F, `2002:c0a8:101::1` F, `3fff::1` F, `5f00::1` F, `fc00::1` Lan, `fd12::1` Lan, `fe80::1` F, `fec0::1` F, `ff02::1` F, `2606:4700::1111` Public, `4000::1` F.
- `url_policy.rs` : acceptées `https://example.com/feed.xml?x=1#frag` (fragment retiré), `https://example.com:8443/`, `https://exämple.com/` (punycode), `https://hypixel.net/forums/skyblock-patch-notes.158/index.rss` ; refusées avec la bonne raison : `http://example.com/` (Scheme), `ftp://example.com/` (Scheme), `https://u:p@example.com/` (Credentials), `https://example.com:25/` (Port), `https://example.com:9100/` (Port), `https://localhost/`, `https://LOCALHOST./`, `https://a.localhost/` (LocalName), `https://nas/` (SingleLabel), `https://127.0.0.1/`, `https://2130706433/`, `https://0x7f.1/`, `https://127.1/`, `https://0177.0.0.1/`, `https://[::1]/`, `https://[::ffff:7f00:1]/`, `https://0.0.0.0/`, `https://169.254.169.254/`, `https://192.168.1.1/` (ForbiddenAddress), URL de 2049 caractères (TooLong), `pas une url` (Invalid) ; `check_lan_url` : `http://192.168.0.253/`, `http://192.168.1.10:5000/` et `https://[fd00::10]:5001/` acceptées, `http://192.168.0.253:9100/` (Port), `http://8.8.8.8/` (ForbiddenAddress), `http://127.0.0.1/` (ForbiddenAddress), `http://nas.local/` (LanNotAllowed), `http://169.254.1.1/` (ForbiddenAddress) refusées ; `probe_url_scope` : `http://192.168.0.253/` → Lan, `https://example.com/` → Public, `http://example.com/` → Scheme ; `check_tcp_target` : `("192.168.1.10", 22)` → Lan, `("192.168.0.253", 9100)` → Lan (rien n'est envoyé), `("example.com", 25565)` → Public, `("127.0.0.1", 80)`, `("localhost", 80)`, `("example.com", 0)` refusés ; `check_minecraft_target` : `("mc.hypixel.net", 25565)` → Public, `("192.168.0.253", 25565)` → Lan, `("192.168.0.253", 9100)` → Port, `("127.0.0.1", 25565)` → ForbiddenAddress ; `host_key` : `https://HyPixel.NET./x` → `hypixel.net` ; `tcp_host_key(Name("MC.Hypixel.net."))` → `mc.hypixel.net`.
- `resolver.rs` : `check_resolved` (vide → NotFound ; tout public → Ok ; public + privé → Forbidden ; mappée privée → Forbidden ; toutes Lan → `Forbidden { all_lan: true }`) ; `GuardedResolver` sur `localhost` → `LocalName` ; `resolve_public("127.0.0.1", 80)` → Forbidden (IP littérale : aucune requête DNS) ; `DenyAllResolver` refuse tout nom.
- `fetch.rs` (transport factice qui enregistre les URL demandées et échoue si l'on lit le corps d'une 3xx) : 200 direct ; 3 sauts → ok (URL finale, 4 requêtes) ; 4 sauts → `TooManyRedirects` (4 requêtes, pas 5) ; `Location` relative (`/b`) résolue ; `Location` absente → `InvalidRedirect` ; `Location` de 2049 octets → `InvalidRedirect` ; https → `http://example.com/` → `InsecureRedirect` ; → `https://127.0.0.1/` et `https://[::1]/` → `ForbiddenUrl(ForbiddenAddress)` **sans** requête vers la cible ; 303 suivi en GET ; validateurs envoyés à chaque saut.
- `parse_retry_after` : `"120"` → 120 000 ; `"5"` → 60 000 ; `"99999999"` → 21 600 000 ; `"Wed, 21 Oct 2026 07:28:00 GMT"` → 900 000 ; `"-1"`, `"abc"` → 900 000 ; `None` → `None`.
- `is_challenge` : `cf-mitigated: challenge` (tout statut) → vrai ; 403 + `text/html` + `server: cloudflare` → vrai ; 503 + `text/html` + `server: cloudflare` → vrai ; 403 + `text/html` + `server: nginx` → faux ; 200 + `server: cloudflare` + `application/rss+xml` → faux.
- `host_gate.rs` (`FixedClock`) : trois réservations immédiates sur le même hôte → attentes 0, 60, 120 s ; quatrième → `Err` (au-delà de 150 s) ; deux hôtes différents → indépendants ; `block(host, now + 2 min)` → `reserve` renvoie `Err(120 000)` ; un `block` plus court qu'un blocage existant ne le raccourcit pas ; horloge reculée → pas d'attente négative.
- Bout en bout sans réseau (CA-OH1-5) : `std::net::TcpListener::bind("127.0.0.1:0")` en mode non bloquant ; (a) `fetch_public` avec le transport reqwest de production vers `https://127.0.0.1:<port>/` → `ForbiddenUrl(ForbiddenAddress)` ; (b) `reqwest::Client` construit par `NetClient`, appelé **directement** (sans politique d'URL) vers `https://localhost:<port>/` → erreur classée `LocalName` (S3) ; après (a) et (b), le listener n'a accepté **aucune** connexion (500 ms d'attente). (c) Informatif : client appelé directement vers `https://127.0.0.1:<port>/` ; le test consigne si une connexion arrive (S1 confirmée) ou non, sans échouer ; à rapporter.
- Tests météo existants verts, sans modification de leurs attentes.

Critères :
- **CA-OH1-1** Tous les vecteurs ci-dessus passent (`npm run rust:test`).
- **CA-OH1-2** `NetClient::new()` construit le client public avec `.dns_resolver(…GuardedResolver…)`, `Policy::none()`, `no_proxy()` (assertion sur le source, à la manière des tests de `lib.rs`).
- **CA-OH1-3** `rg -n "reqwest::Client" apps/desktop/src-tauri/src --glob '!**/net/**'` vide (aucun client construit hors de `net`).
- **CA-OH1-4** Une erreur du résolveur est classée `LocalName`/`ForbiddenAddress`/`Dns`, jamais `Network` (S3).
- **CA-OH1-5** Test du listener local : zéro connexion acceptée pour (a) et (b) ; résultat de (c) noté dans le rapport.
- **CA-OH1-6** `cargo tree -e features -i reqwest --manifest-path apps/desktop/src-tauri/Cargo.toml` : aucune feature `gzip`, `brotli`, `deflate`, `zstd`, `http2`, `system-proxy`, `cookies`, `rustls`, `default-tls` ; `cargo tree -i aws-lc-sys …` : « did not match any packages » ; `cargo audit` sans nouvel avis (S14).
- **CA-OH1-7** `git diff --stat -- apps/desktop/src-tauri/tauri.conf.json apps/desktop/src-tauri/capabilities apps/desktop/src-tauri/migrations apps/web` vide.
- **CA-OH1-M** M-OH1-1.

### 15.2 Lot OH2 : liste autorisée, consentement, page Réglages
Fichiers Rust (OH2a, sous `apps/desktop/src-tauri/`) :
```
créer    migrations/V9__net_access.sql                    §12, quatre tables (texte figé en revue)
modifier migrations/checksums.json, src/db.rs             enregistrement de V9 (modèle V8)
modifier src/backup/sqlite.rs (test : 9), src/backup/validate_tests.rs (expected_schema_of_version_9_…)
créer    src/net/command_error.rs                         NetCommandError (§11.4), From<DataError>, From<UrlPolicyError>,
                                                          From<ResolveError> + tests de sérialisation
créer    src/net/targets/mod.rs                           NetTarget, NetTargetInput (serde, S9 ; sans minecraft_probe avant OH5),
                                                          validation, déduction du scope, comparaison d'identité
créer    src/net/targets/store.rs                         SQL (DataCtx, with_conn!, BEGIN IMMEDIATE) ; revalidation à la lecture
créer    src/net/targets/consent.rs                       trait ConsentPrompt ; consent_text et update_consent_text (purs, §5.5) ;
                                                          impl native (cfg(not(test))) ; stub (cfg(test)) ; verrou et délai (§5.4)
créer    src/net/targets/commands.rs                      net_target_list / request / update / rename / delete
créer    permissions/autogenerated/net_target_*.toml      générés, commités
modifier src/lib.rs, build.rs, capabilities/default.json, src/capability_tests.rs   (§13, part OH2 : 5 permissions)
```
Fichiers front (OH2b, sous `apps/web/src/app/`) :
```
créer    data/net-access.ts                       types NetTarget, NetTargetInput, NetAccessErrorKind, classe NetAccessError
                                                  (importé directement, hors barrel)
modifier data/repositories.ts                     interface NetAccessRepository { list, request, update, rename, remove }
créer    data/net.tokens.ts                       NET_ACCESS_REPOSITORY (modèle schedule.tokens.ts, hors barrel)
créer    data/tauri/tauri-net-access.repository.ts (+ spec)   seul fichier qui invoque net_target_* ; traduction d'erreurs
                                                  fermée (§11.4) ; contrôle des DTO sur le modèle de wire.ts (forme
                                                  inattendue → corrupt_data) ; id généré par randomUuid
créer    core/testing/fake-net-access.repository.ts (+ spec)
créer    features/settings/net-target-form.ts (+ spec)        pur : formulaire → NetTargetInput ; NetTarget → formulaire
créer    features/settings/net-access-settings.component.ts (+ spec)   §5.7 (sans le réglage d'intervalle)
modifier features/settings/settings.page.ts (+ spec)          ajout de la section
modifier core/i18n/fr.json                                    clés §15.5
```
```rust
pub trait ConsentPrompt: Send + Sync {
    /// Bloquant : appelé dans spawn_blocking. true = « Autoriser ».
    fn ask(&self, title: &str, body: &str) -> bool;
}
pub fn consent_text(target: &PendingTarget) -> (String, String);                          // (titre, corps), pur, §5.5
pub fn update_consent_text(current: &NetTarget, next: &PendingTarget) -> (String, String); // pur, §5.5
```
Tests Rust : textes exacts (un par genre et scope, dont `http://192.168.0.253/` « HTTP (non chiffré) » ; IDN affiché en punycode puis forme Unicode ; URL entière ; texte de modification avec « Avant » et « Après ») ; `request` avec stub « oui » → ligne insérée, `consentedAt` = horloge fixe ; stub « non » → `declined`, rien inséré ; nouvelle demande dans les 10 s → `dialog_busy` ; après 10 s (horloge avancée) → dialogue rouvert ; deux demandes simultanées → la seconde `dialog_busy` ; doublon → `already_exists` sans dialogue ; 51e → `limit_reached` ; entrée avec clé `scope` → `invalid_input` ; `id` mal formé à la création → `invalid_input { field: "id" }` ; `minecraft_probe` → `invalid_input` (avant OH5) ; chaque refus de politique (§6.2) → bonne erreur **sans** dialogue (le stub compte ses appels) ; fenêtre cachée (abstraction `WindowState` injectée) → `window_hidden` sans dialogue ; `writes_allowed = false` → `unavailable` pour request, update, rename, delete, sans dialogue ni écriture ; `update` : identité égale + nouveau libellé → aucun dialogue, libellé changé ; nouvelle IP → dialogue, même `id`, `consentedAt` et `updatedAt` mis à jour ; refus → rien ne change ; `feed` → `tcp_probe` → `wrong_kind` ; `http_probe` → `tcp_probe` → permis ; identité d'une autre cible → `already_exists { id }` ; cible absente → `not_found` ; ligne incohérente écrite directement en SQL de test (`scope = 'lan'` avec un hôte public ; `consented_at` NULL) → absente de `list`, `not_found` ailleurs ; `delete` idempotent et supprime aussi `feed_filters`/`feed_items` de la cible (cascade) ; `rename` borne et nettoie le libellé ; `NetCommandError` : sérialisation exacte (`{"kind":"dialog_busy","retryAfterMs":10000}`, `{"kind":"forbidden_url","reason":"scheme"}`), `From<DataError>`.

Tests front : adaptateur (noms et arguments exacts, `id` généré, chaque `kind` traduit, ``invalid args ` `` → `invalid_input`, hors Tauri → `unavailable`, DTO inattendu → `corrupt_data`) ; `net-target-form.ts` (LAN HTTP → `http://192.168.0.253:80/` ; IPv6 entre crochets ; chemin par défaut `/` ; TCP → host/port ; analyse inverse d'une cible LAN et publique) ; composant (liste, badge LAN, ajout → `request`, modification du libellé seul → `rename`, modification de l'adresse → `update`, retrait avec confirmation → `remove`, erreurs affichées par clé i18n, `unavailable` hors Tauri).

Critères :
- **CA-OH2-1** Tests verts ; le stub prouve qu'aucun dialogue ne s'ouvre avant la validation complète, ni pour un renommage.
- **CA-OH2-2** `rg -n "net_targets|feed_items|feed_filters|net_settings" apps/web/src --glob "!**/data/migrations.spec.ts"` vide (ce test de schéma exécute les migrations Rust et doit citer leurs tables, §12 ; ce n'est pas du SQL front) ; `front-sql-guard.spec.ts` vert ; `net_sql_stays_in_net_modules` vert.
- **CA-OH2-3** `default.json` = liste §13 (part OH2 : 5 permissions) ; tests de capabilities à jour ; aucune permission `dialog:`.
- **CA-OH2-4** Les commandes figurent dans les deux `invoke_handler` et dans `build.rs` (tests de `lib.rs` étendus).
- **CA-OH2-5** Front : seul `data/tauri/tauri-net-access.repository.ts` invoque `net_target_*` ; `NET_ACCESS_REPOSITORY` absent du bundle initial (`npm run web:build` puis `npm run web:check-bundle`, initial ≤ valeur de début de lot + 1 kB) ; tests Vitest verts.
- **CA-OH2-6** V9 : `registered_migrations_match_files_exactly`, `expected_schema_of_version_9_matches_a_real_database` et les tests de schéma front verts ; `checksums.json` à jour.
- **CA-OH2-M** M-OH2-1 à M-OH2-8.

### 15.3 Lot OH3 : flux et réglage d'intervalle
Fichiers :
```
modifier Cargo.toml          feed-rs = "=3.0.0" (vérifier que ses features par défaut n'incluent pas `sanitize` ; sinon default-features = false ;
                             si le parsing en dépend, s'arrêter et rapporter)
créer    src/feed/mod.rs       commandes feed_fetch, feed_items, feed_filter_set ; état mémoire ; une requête en vol par cible ; recul ; HostGate (§8)
créer    src/feed/prescan.rs   §9.2
créer    src/feed/parse.rs     feed-rs → articles (§9.3)
créer    src/feed/author.rs    règle de l'auteur (§9.3)
créer    src/feed/text.rs      html_to_text, clean_text (pub(crate), réutilisé en OH5) (§9.4)
créer    src/feed/links.rs     règle des liens (§9.3)
créer    src/feed/filter.rs    FeedFilter, matches, validation (§9.6)
créer    src/feed/history.rs   fusion, élagage, lecture (§9.7) ; DataCtx, with_conn!, BEGIN IMMEDIATE
créer    src/net/settings.rs   net_settings_get / net_settings_set, NetSettingsState (cache), lecture revalidée (§8.7)
créer    src/feed/fixtures/    rss2_basic.xml, atom_basic.xml, rss1_rdf.xml, jsonfeed_basic.json, latin1.xml (octets ISO-8859-1),
                              html_injection.xml, links_mixed.xml, dates_bogus.xml, duplicate_ids.xml, empty_channel.xml,
                              doctype_netscape.xml, doctype_internal_subset.xml, authors_mixed.xml,
                              xenforo_skyblock_alpha.xml (réponse réelle enregistrée, S11 ; à défaut, reconstruite à la main et signalée comme telle)
                              ; gros cas (300 entrées, profondeur, attributs) générés dans les tests
modifier src/lib.rs, build.rs, capabilities/default.json, src/capability_tests.rs   (§13, part OH3 : 5 permissions)
front :  core/feeds/{index, feed.types, feed-error, feed.schemas, feed-api (seul invoke de feed_*), feed.service}.ts + specs ;
         core/testing/fake-feed-api.ts ; apps/web/scripts/check-no-raw-html.mjs branché dans le script lint ;
         data/net-access.ts (+ NetSettings), data/repositories.ts (NetAccessRepository + getSettings, setSettings),
         data/tauri/tauri-net-access.repository.ts (+ net_settings_*), fake et specs ;
         features/settings/net-access-settings.component.ts (+ contrôle « Actualisation des flux », §5.7) ; fr.json
```
La fixture XenForo réelle ne doit contenir que des données publiques du forum ; aucune donnée de Marius (pas de cookie, pas d'en-tête de requête).

Tests Rust :
- Pré-analyse : profondeur 64 acceptée, 65 refusée ; 100 001 éléments refusés ; 65 attributs refusés ; DTD interne (« billion laughs ») refusée en moins de 100 ms ; DOCTYPE Netscape accepté.
- Chaque fixture → articles exacts attendus. `html_injection.xml` : aucune sortie ne contient `<`, `script` ni `onerror` ; liens `javascript:`/`data:` → `null`. Liens relatifs résolus contre l'URL finale ; lien vers `http://192.168.1.1/` → `null`. Titres > 300, extraits > 500, auteurs > 100 tronqués avec « … » en points de code. Bidi et contrôles retirés. Dates 1970 et 2099 → `null`. Identifiants hachés, stables d'un appel à l'autre, doublons écartés.
- Auteur (`authors_mixed.xml` et vecteurs purs) : `dc:creator` seul → nom ; `<author>` seul « invalid@example.com (Hypixel Team) » → « Hypixel Team » ; les deux présents et différents → celui de `dc:creator` ; `<author>` « jdoe@example.com » seul → `null` ; Atom `<author><name>` → nom ; aucun → `null`.
- XenForo : `xenforo_skyblock_alpha.xml` → 20 articles, auteurs extraits ; avec le filtre `{ authors: ["Hypixel Team"] }` → exactement les articles de cet auteur.
- Filtre : vide → tout ; auteurs insensibles à la casse et aux espaces insécables ; `titleContains` en sous-chaîne insensible à la casse ; combinaison ET ; sans auteur + filtre d'auteur → écarté ; validation (11 auteurs, 101 caractères, contrôle, bidi → `invalid_input`) ; deux listes vides → `null`.
- Historique (base SQLite de test, `FixedClock`) : première récupération → articles insérés, `firstSeenAt` = maintenant ; seconde avec un titre modifié → mis à jour, `firstSeenAt` inchangé ; article disparu du flux → conservé ; 250 articles cumulés → 200 gardés (les plus anciens supprimés) ; articles écartés par le filtre jamais insérés ; filtre resserré → masque à la lecture sans supprimer ; tri et 50 renvoyés ; ligne invalide en base → ignorée ; cible supprimée pendant la requête → rien n'est inséré ; URL de la cible modifiée pendant la requête → rien n'est inséré ; `writes_allowed = false` → `feed_fetch` et `feed_filter_set` → `unavailable` sans requête, `feed_items` permis.
- `html_to_text` puis `clean_text` : `<p>a</p><p>b</p>` → `a b` ; `a&nbsp;b&eacute;` → `a bé` ; `&#0;x` et `&#xD800;x` → `\u{FFFD}x` ; `&unknown;` gardé tel quel ; `<script>x</script>y` → `y` ; `a<b` → `a` ; `&lt;b&gt;` → `<b>` (texte, pas balise : c'est l'invariant d'interpolation qui protège) ; `\u{202E}abc` → `abc`.
- Débit (transport factice + `FixedClock`) : réglage 30 min, deuxième appel dans les 30 min → `fromCache: true`, aucune requête ; réglage passé à 15 min → appel à 16 min → requête ; `force` après 2 min → requête ; 304 → `notModified: true`, validateurs envoyés, historique inchangé ; 3 échecs → prochaine requête permise après 20 min, même avec un réglage de 15 min ; 429 + `Retry-After: 120` sur la source A → la source B du même hôte répond depuis l'historique sans requête pendant 2 min ; trois sources du même hôte → requêtes à 0, 60, 120 s (horloge et `sleep` simulés) ; défi → `blocked`, hôte bloqué 1 h ; deux appels concurrents → une seule requête ; `text/html` sans défi → `not_a_feed` ; `wrong_kind` sur une sonde ; `feed_items` ne fait jamais de requête.
- Réglage : absent → 30 ; `set(15)` → relu 15, persistant (nouvelle instance de cache) ; `set(10)`, `set(0)` → `invalid_input { field: "feedIntervalMinutes" }` ; valeur 7 écrite en base par SQL de test (contournant le `CHECK` impossible : vérifier plutôt qu'une ligne absente donne 30 et que le `CHECK` refuse 7 → `storage`) ; `writes_allowed = false` → `unavailable`.

Critères :
- **CA-OH3-1** Tests verts ; aucun test ne sort sur le réseau.
- **CA-OH3-2** `feed-rs` épinglé `=3.0.0`, sans `sanitize` ; `cargo tree -i ammonia --manifest-path apps/desktop/src-tauri/Cargo.toml` : « did not match any packages » ou « nothing to print ».
- **CA-OH3-3** `cargo tree -i quick-xml …` : une seule version, ≥ 0.41.
- **CA-OH3-4** `cargo audit` sans nouvel avis.
- **CA-OH3-5** `feed_fetch`, `feed_items`, `feed_filter_set` ne prennent ni `url`, ni `host`, ni `port` (garde §13).
- **CA-OH3-6** Front : `FeedService` appelle `assertWidgetPermission(ctx, 'network')` et revalide par Valibot (`v.object` strict, longueurs §9.3, `publishedAt`/`firstSeenAt` via `hasInstantShape`, `url` via `parseWebUrl`) ; `rg -n "core/feeds" apps/web/src/app --glob '!**/widgets/**' --glob '!**/core/feeds/**' --glob '!**/core/testing/**' --glob '!**/features/settings/**'` vide.
- **CA-OH3-7** `npm run web:build` puis `npm run web:check-bundle` : bundle initial inchangé à 1 kio près.
- **CA-OH3-8** `npm run lint` échoue si l'on ajoute `[innerHTML]` dans un template de `widgets/` (essai puis retrait, noté dans le rapport) et passe sur le code livré.
- **CA-OH3-9** Taille de l'installateur NSIS avant/après notée dans le rapport.
- **CA-OH3-10** Origine de la fixture XenForo indiquée dans le rapport (réponse réelle enregistrée ou reconstruction) ; S11 confirmée ou infirmée.
- **CA-OH3-11** Le contrôle « Actualisation des flux » n'offre que 15, 30, 60 et 120 min ; la valeur affichée est celle de `net_settings_get` ; le changement appelle `net_settings_set` (spec du composant).
- **CA-OH3-M** M-OH3-1 à M-OH3-8.

### 15.4 Lot OH4 : sondes TCP et HTTP
Fichiers :
```
modifier src/net/mod.rs      lan_client (§7.2) avec DenyAllResolver, sémaphore des sondes
créer    src/probe/mod.rs     commande probe_run, cache 30 s, une sonde en vol par cible, HostGate pour les sondes publiques ;
                              cache vidé à la modification et à la suppression d'une cible
créer    src/probe/tcp.rs     connect_with_timeout(addr: SocketAddr, timeout) + chemin public (resolve_public)
créer    src/probe/http.rs    GET sans lecture du corps, sur le transport abstrait
modifier src/lib.rs, build.rs, capabilities/default.json, src/capability_tests.rs   (§13, part OH4 : 1 permission ;
                              raw_tcp_only_in_probes ; lan_client_is_only_used_by_probes ; compteur final 11)
front :  core/probes/{index, probe.types, probe-error, probe.schemas, probe-api, probe.service}.ts + specs ; core/testing/fake-probe-api.ts
```
Tests : `connect_with_timeout` (fonction basse, qui reçoit une `SocketAddr` déjà validée) vers un `TcpListener` local → joignable, latence ≥ 0 ; vers un port local fermé → `refused` ; délai simulé par un connecteur factice → `timeout` (aucune adresse distante réelle) ; `probe_run` sur une cible LAN dont l'URL envoyée différerait de l'URL stockée → refus ; HTTP : 200, 401, 400, 503, 302 (non suivi) → `reachable: true` avec le statut ; corps jamais lu (le corps factice échoue si on le lit) ; cible LAN `http://192.168.0.253/` → passe par `lan_client` (transport factice), schéma `http` accepté ; cible publique `http://…` impossible (refusée dès la création) ; échec TLS simulé → `failure: "tls"` ; défi → `failure: "blocked"` ; cible `feed` → `wrong_kind` ; deuxième appel dans les 30 s → `fromCache: true` ; cible modifiée → cache vidé.

Critères :
- **CA-OH4-1** Tests verts, sans réseau sortant.
- **CA-OH4-2** `lan_client` construit avec `DenyAllResolver`, `Policy::none()`, `no_proxy()`, sans `danger_accept_invalid*` (assertion sur le source) ; utilisé seulement dans `src/net/` et `src/probe/` (garde §13).
- **CA-OH4-3** `probe_run` ne prend que `targetId` (garde §13) ; `raw_tcp_only_in_probes` vert.
- **CA-OH4-4** Front : `ProbeService` avec `assertWidgetPermission(ctx, 'network')`, schémas stricts (`minecraft: null` accepté dès OH4), fake.
- **CA-OH4-M** M-OH4-1 à M-OH4-6.

### 15.5 Lot OH5 : sonde Minecraft (N17 = a, N18 = a)
Fichiers :
```
modifier Cargo.toml                   tokio features = ["sync", "net", "time", "io-util"] (rien d'autre)
créer    src/probe/minecraft.rs       VarInt (lecture bornée, écriture), paquets handshake / status / ping, ping() générique
                                      sur AsyncRead + AsyncWrite, constantes MC_* (§8.1) + tests (tokio::io::duplex)
créer    src/probe/minecraft_status.rs  analyse du JSON, flatten_component, strip_section_codes, McStatus (§7.5) + tests
créer    src/probe/fixtures/          hypixel_status.json (réponse réelle enregistrée par Marius ou le scout, sans favicon ni
                                      sample si possible ; à défaut, reconstruite et signalée), vanilla_status.json,
                                      paper_components.json
modifier src/probe/mod.rs             dispatch minecraft_probe ; ProbeResult.minecraft
modifier src/net/targets/mod.rs, consent.rs   variante minecraft_probe de NetTargetInput (check_minecraft_target) ; texte §5.5
front :  data/net-access.ts (kind), core/probes (schéma McStatus : motdLines ≤ 4 × ≤ 120, versionName ≤ 100, entiers bornés),
         features/settings/net-target-form.ts et net-access-settings.component.ts (option « Serveur Minecraft », port 25565 prérempli),
         fr.json (kind.minecraftProbe) ; specs
```
Tests Rust (aucun réseau ; `tokio::io::duplex`, serveur factice qui écrit des octets choisis) :
- VarInt : vecteurs d'encodage (`0` → `00`, `1` → `01`, `127` → `7f`, `128` → `80 01`, `25565` → `dd c7 01`, `-1` → `ff ff ff ff 0f`, `2147483647` → `ff ff ff ff 07`) ; lecture d'un VarInt de 6 octets → erreur ; longueur de paquet de 4 octets → erreur.
- Handshake exact pour `("mc.hypixel.net", 25565)` (octets attendus écrits dans le test) et pour `("192.168.0.253", 25565)`.
- Réponse valide (fixture Hypixel) → `motdLines`, `versionName`, `playersOnline`, `playersMax` attendus ; pong correct → latence mesurée ; pong différent, absent (serveur qui ferme) ou en retard (2 s simulées) → résultat avec latence de connexion.
- Bornes : longueur annoncée 98 306 → `invalid_response` **sans** lecture de 98 306 octets (le faux serveur n'en envoie que 3 et le test vérifie qu'aucune allocation de cette taille n'a lieu : tampon alloué après contrôle) ; longueur de chaîne > paquet → `invalid_response` ; id `0x01` à la place de `0x00` → `invalid_response` ; UTF-8 invalide → `invalid_response` ; octets en trop → `invalid_response` ; serveur muet → `timeout` au bout de 5 s (horloge de tokio en pause, `tokio::time::pause`).
- JSON : racine tableau → `invalid_response` ; 200 niveaux → `invalid_response` ; `description` de 2 000 `extra` imbriqués → arrêt à 16, aucun débordement de pile ; 5 000 éléments `extra` à plat → arrêt à 1 000 nœuds ; `§` final, `§k`, bidi, `<script>` → texte brut ; 50 lignes → 4 ; `players.online` -5, 1e12, `"many"` → `null` ; `favicon` et `players.sample` présents → absents de la sortie (test sur le JSON sérialisé : ni `favicon`, ni `data:image`, ni nom du `sample`).
- Exemples de §7.5 (aplatissement) exacts.
- `probe_run` sur `minecraft_probe` public : passe par `HostGate`. Deux cibles du même hôte (ports différents) : la seconde attend son créneau, 60 s après la première demande, ou rejoue son cache si le régulateur refuse. Une même cible rappelée dans les 30 s répond depuis son cache. LAN : connexion à l'IP littérale seulement.

Critères :
- **CA-OH5-1** Tests verts, sans réseau sortant.
- **CA-OH5-2** Aucune nouvelle crate : `git diff Cargo.toml` ne change que la ligne `tokio` de `[dependencies]` (`io-util`), plus une ligne `tokio` de `[dev-dependencies]` (`rt`, `test-util`, pour l'horloge en pause des tests). Le resolver 2 ne fait pas entrer `test-util` dans le binaire : `cargo tree -e normal -i tokio` ne le montre pas. `Cargo.lock` reste inchangé ; `no_dangerous_tls_or_proxy` (aucune crate DNS) vert.
- **CA-OH5-3** Aucune nouvelle commande ni permission (`default.json` inchangé) ; `raw_tcp_only_in_probes` vert (la sonde Minecraft passe par `probe::tcp::connect_with_timeout`).
- **CA-OH5-4** `cargo audit` sans nouvel avis (S14).
- **CA-OH5-5** Le `ProbeResult` d'une sonde Minecraft ne contient aucune image, aucun nom de joueur, aucun champ hors §11.3 (test de sérialisation) ; le front l'affiche par interpolation seulement.
- **CA-OH5-6** Origine de la fixture Hypixel indiquée dans le rapport ; S12 et S13 confirmées ou infirmées.
- **CA-OH5-M** M-OH5-1 à M-OH5-4.

### 15.6 Clés i18n (FR, `core/i18n/fr.json`, sous `netAccess.`)

*Note (rss-widget, 2026-12-11)* : les clés `feeds.errors.*` (dont `blocked`, `throttled`) ont été livrées en OH3 et sont réutilisées par le widget RSS.

`title` « Accès réseau » ; `description` « Sites et appareils que Homebase est autorisé à contacter. » ; `empty` « Aucun accès autorisé. » ; `add` « Ajouter un accès » ; `edit` « Modifier » ; `save` « Enregistrer » ; `cancel` « Annuler » ; `remove` « Retirer » ; `removeConfirm` « Retirer l'accès à {{ label }} ? Les widgets qui l'utilisent ne pourront plus l'actualiser, et les articles gardés seront effacés. » ; `consentHint` « Windows vous demandera de confirmer. » ; `mode.internet` « Site ou service Internet » ; `mode.lan` « Appareil du réseau local » ; `kind.feed` « Flux » ; `kind.httpProbe` « Page web » ; `kind.tcpProbe` « Port TCP » ; `kind.minecraftProbe` « Serveur Minecraft » (OH5) ; `field.url` « Adresse » ; `field.host` « Hôte » ; `field.ip` « Adresse IP » ; `field.port` « Port » ; `field.protocol` « Protocole » ; `field.path` « Chemin » ; `field.label` « Nom » ; `protocol.http` « HTTP (non chiffré) » ; `protocol.https` « HTTPS » ; `protocol.tcp` « TCP (connexion seule) » ; `protocol.minecraft` « Minecraft » (OH5) ; `scope.lan` « Réseau local » ; `consentedOn` « Autorisé le {{ date }} » ; `interval.label` « Actualisation des flux » (OH3) ; `interval.option` « Toutes les {{ minutes }} min » ; `interval.hour` « Toutes les heures » ; `interval.twoHours` « Toutes les 2 heures » ; `interval.hint` « Homebase espace toujours d'au moins une minute deux demandes au même site et respecte les demandes d'attente des sites. ».
Erreurs : `errors.forbiddenUrl.invalid` « Adresse invalide. » ; `errors.forbiddenUrl.scheme` « Seules les adresses https:// sont acceptées pour un site Internet. » ; `errors.forbiddenUrl.credentials` « L'adresse ne doit contenir ni identifiant ni mot de passe. » ; `errors.forbiddenUrl.tooLong` « Adresse trop longue. » ; `errors.forbiddenUrl.port` « Ce port n'est pas autorisé. » ; `errors.forbiddenUrl.localName` et `errors.forbiddenUrl.singleLabel` « Nom local : saisissez l'adresse IP de l'appareil. » ; `errors.forbiddenUrl.lanNotAllowed` « Les adresses du réseau local ne sont acceptées que pour les sondes, par leur adresse IP. » ; `errors.forbiddenAddress` « Cette adresse est interdite (machine locale, adresse réservée ou réseau privé). » ; `errors.privateName` « Ce nom désigne un appareil du réseau local : saisissez son adresse IP. » ; `errors.dns` « Nom introuvable. » ; `errors.alreadyExists` « Cet accès existe déjà. » ; `errors.limitReached` « Nombre maximal d'accès atteint (50). » ; `errors.declined` « Accès non autorisé. » ; `errors.dialogBusy` « Une demande d'autorisation est déjà en cours, ou vient d'être refusée : réessayez dans quelques secondes. » ; `errors.windowHidden` « Ouvrez la fenêtre de Homebase pour autoriser cet accès. » ; `errors.wrongKind` « Un flux ne peut pas devenir une sonde, ni l'inverse : retirez-le puis ajoutez-en un autre. » ; `errors.notFound` « Cet accès n'existe plus. » ; `errors.invalidInput` « Valeur refusée. » ; `errors.busy` « Base occupée, réessayez. » ; `errors.unavailable` « Indisponible (restauration en attente de redémarrage, ou application lancée hors Homebase). » ; `errors.storage` « Enregistrement impossible. » ; `errors.unknown` « Erreur inattendue. ». Les clés des widgets RSS (dont `blocked` « Le site bloque les lecteurs automatiques pour le moment. », `throttled`, filtre) et Statut (dont l'affichage Minecraft) relèvent de leurs mini-specs.

### 15.7 Après ces lots
Les tâches « (S) Widget RSS » et « (S) Statut de services » consomment `FeedService`, `ProbeService` et `NetAccessRepository`. Recommandation : une **mini-spec par widget** (Opus, courte : disposition, états, config `{ targetIds }`, choix d'une cible existante ou lien vers Réglages « Accès réseau », saisie du filtre « auteurs » et « le titre contient », éventuel état lu/non lu, classement des statuts HTTP, affichage Minecraft : lignes du MOTD, joueurs « 31 245 / 200 000 », version, latence ; cadence des sondes).

### 15.8 Commandes de vérification (depuis `F:/Marius/Projects/homebase`, lettre de lecteur en **majuscule**, sinon Vitest ne trouve pas son runner)
```
npm ci --ignore-scripts
npm run format:check
npm run lint
npm run test
npm run rust:fmt:check
npm run rust:lint
npm run rust:test
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --release --all-targets -- -D warnings
cargo tree -e features -i reqwest --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo tree -i aws-lc-sys --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo tree -i ammonia --manifest-path apps/desktop/src-tauri/Cargo.toml        (OH3)
cargo tree -i quick-xml --manifest-path apps/desktop/src-tauri/Cargo.toml      (OH3)
cargo audit                                                                     (depuis apps/desktop/src-tauri)
npm run web:build
npm run web:check-bundle
npm run build
npm run dev                                                                     (vérifications manuelles)
```
Rapport attendu à la fin de chaque lot : fichiers créés et modifiés, résultats des commandes, suppositions S1 à S15 confirmées ou infirmées, écarts, étapes consommées. Revue `reviewer` à la fin de chaque lot.

---

## 16. Vérifications manuelles (Marius, `npm run dev`, console des outils de développement : Ctrl+Maj+I)

Dans la console, `inv = window.__TAURI_INTERNALS__.invoke` ; `id = () => crypto.randomUUID()`.

- **M-OH1-1** La météo s'affiche et s'actualise comme avant.
- **M-OH2-1** Réglages, Accès réseau, « Ajouter un accès », Internet, Flux : `https://hypixel.net/forums/official-announcements.4/index.rss` : le dialogue Windows affiche le site et l'URL entière ; « Annuler » → rien n'est ajouté ; « Autoriser » → la cible apparaît dans la liste avec sa date. Le bouton « Annuler » a le focus à l'ouverture : la touche Entrée referme le dialogue sans rien ajouter (I2).
- **M-OH2-2** Console : `await inv('net_target_request', { id: id(), input: { kind: 'feed', url: 'https://127.0.0.1/' } })` → rejet `forbidden_address`, **aucun dialogue** ; `http://example.com/` → `forbidden_url`/`scheme` ; `https://localtest.me/` → dialogue (le nom n'est résolu qu'après le clic, I1), puis « Autoriser » → `forbidden_address`, rien n'est ajouté ; `{ kind: 'feed', url: 'https://example.com/', scope: 'lan' }` → `invalid args …` ; `{ kind: 'http_probe', url: 'http://127.0.0.1:4200/' }` → `forbidden_address`.
- **M-OH2-3** Lancer `setTimeout(() => inv('net_target_request', { id: id(), input: { kind: 'feed', url: 'https://example.com/rss' } }).catch(console.log), 5000)` puis réduire la fenêtre dans la zone de notification → `window_hidden`, aucun dialogue.
- **M-OH2-4** Deux appels rapprochés → un seul dialogue ; après un refus, nouvel appel immédiat → `dialog_busy`.
- **M-OH2-5** Réseau local : IP `192.168.0.253`, port `80`, protocole HTTP, chemin `/`, nom « OpenMediaVault » → dialogue « réseau local » avec « Protocole : HTTP (non chiffré) » ; « Autoriser » → ligne avec le badge « Réseau local ».
- **M-OH2-6** « Modifier » sur « OpenMediaVault » : changer seulement le nom → **aucun** dialogue ; changer le port en `8080` → dialogue « Avant / Après » ; « Annuler » → port inchangé ; « Autoriser » → port changé, même ligne.
- **M-OH2-7** Retirer une cible dans Réglages (confirmation) → disparue ; `await inv('net_target_delete', { id: '<son id>' })` → `null`.
- **M-OH2-8** (N19) Dialogue de consentement ouvert : Entrée → refus (rien n'est ajouté) ; Échap → refus ; croix → refus ; Tab jusqu'à « Autoriser » puis Entrée → consentement ; clic sur « Autoriser » → consentement ; Alt+F4 → refus ; Espace sur « Annuler » → refus ; la fenêtre principale est bloquée tant que le dialogue est ouvert ; le menu du tray répond de nouveau après la réponse.
- **M-OH3-1** Ajouter les deux autres flux Hypixel (§1.4) : les articles s'affichent (titres, extraits, dates, auteurs) ; un clic ouvre l'article dans le navigateur.
- **M-OH3-2** Deux actualisations rapprochées : la seconde renvoie `fromCache: true`.
- **M-OH3-3** Wi-Fi coupé : `dns` ou `network`, l'historique reste affiché ; au retour du réseau : actualisation.
- **M-OH3-4** `fetch('https://example.com')` reste bloqué par la CSP ; `inv('plugin:http|fetch', {})` échoue.
- **M-OH3-5** (S10) Les trois flux Hypixel répondent depuis Homebase sans `blocked` ni 429 au démarrage (requêtes espacées de 60 s : le troisième arrive au bout de 2 min environ) ; noter tout `blocked`.
- **M-OH3-6** Filtre `{ authors: ["Hypixel Team"] }` sur `skyblock-alpha` : seuls les articles de l'équipe restent ; après un redémarrage, ils sont toujours là (historique), même s'ils ont quitté le flux.
- **M-OH3-7** Réglages : « Actualisation des flux » passée de 30 à 15 min ; après un redémarrage, la valeur est toujours 15 ; `await inv('net_settings_set', { settings: { feedIntervalMinutes: 10 } })` → `invalid_input`.
- **M-OH3-8** `await inv('feed_fetch', { targetId: '<id d'un flux>', force: false })` puis `await inv('net_target_delete', { id: '<même id>' })` puis `feed_fetch` à nouveau → `not_found`.
- **M-OH4-1** OpenMediaVault : `await inv('probe_run', { targetId: '<id>' })` → `reachable: true`, `httpStatus` 200 (ou 3xx), latence de quelques ms.
- **M-OH4-2** (S15) Nextcloud : ajouter `http://192.168.0.253:<port de Nextcloud>/` (ou le chemin `/nextcloud/` selon l'installation) en Réseau local, HTTP → `reachable: true` ; noter le statut (200, 302 ou 400).
- **M-OH4-3** Sonde TCP `192.168.0.253` port 80 → `reachable: true` ; port 81 → `reachable: false`, `failure` `refused` ou `timeout`, pas de rejet.
- **M-OH4-4** Sonde HTTPS `https://192.168.0.253/` → `reachable: false`, `failure` `refused` (pas de service HTTPS) ou `tls` : aucun contournement du certificat.
- **M-OH4-5** NAS débranché ou éteint (si possible) : `reachable: false`, `failure` renseigné.
- **M-OH4-6** `nas.local` ou le nom NetBIOS du NAS : refusé avec le message « saisissez l'adresse IP ».
- **M-OH5-1** (S12, S13) Internet, Serveur Minecraft, hôte `mc.hypixel.net`, port 25565 : dialogue « serveur Minecraft » ; `probe_run` → `reachable: true`, `minecraft.motdLines` (texte lisible, sans `§`), `versionName`, `playersOnline` / `playersMax` plausibles, `latencyMs` de l'ordre de 100 à 200 ms ; aucune image.
- **M-OH5-2** Serveur Minecraft en Réseau local `192.168.0.253:25565` (aucun serveur) → `reachable: false`, `failure: "refused"`.
- **M-OH5-3** Deux `probe_run` à 10 s d'écart sur Hypixel → le second `fromCache: true`.
- **M-OH5-4** Serveur Minecraft sur le port 9100 → `forbidden_url`/`port`.

---

## 17. Décisions (Marius, 2026-12-10)

| # | Question | Options | Recommandation | Décision retenue | Justification |
|---|---|---|---|---|---|
| **N1** | Comment Marius consent-il à un nouvel accès ? | a) dialogue Windows natif ouvert par le Rust pour **tout** ajout ; b) natif seulement pour le réseau local ; c) confirmation dans l'interface Homebase | **a** | **a**, étendue par N13 à toute modification d'hôte, de port ou de protocole | Seul un dialogue natif résiste à un script injecté. b laisse un XSS ajouter en silence un flux vers un serveur qu'il contrôle et glisser des données dans l'URL (T8). Coût : un dialogue système par ajout ou modification, geste rare |
| **N2** | Schémas pour les cibles publiques | a) `https` seul ; b) `http` toléré, avec avertissement dans le dialogue | **a** | **a** (cibles publiques seulement ; le LAN suit N5) | Un flux http peut être modifié en route (contenu, redirections). Les trois flux Hypixel sont en https |
| **N3** | Forme d'une cible LAN | a) IP littérale seule ; b) nom d'hôte (`nas.local`) résolu à chaque sonde | **a** | **a** ; IP fixe du NAS : `192.168.0.253` | Rien à résoudre : pas de rebinding, pas de dépendance à mDNS/NetBIOS |
| **N4** | Boucle locale (`127.0.0.1`, `localhost`) | a) toujours interdite ; b) permise pour des sondes TCP consenties | **a** | **a** | La boucle locale est la cible SSRF la plus sensible (serveurs de développement sans authentification, dont celui de Homebase) |
| **N5** | NAS en HTTP seul ou en HTTPS auto-signé | a) certificat toujours vérifié ; sondes HTTP en clair et TCP permises vers le LAN ; b) option « certificat non vérifié » par cible LAN | **a** | **a — résolu** : le NAS de Marius (OpenMediaVault, Nextcloud) n'est joignable qu'en HTTP, sans certificat ; la spec permettait déjà la sonde HTTP en clair vers une IP LAN consentie (§5.2, §6.2 `check_lan_url`, §7.2 `https_only(false)`) ; statut + latence, corps non lu ; **aucun client TLS affaibli** ; N2 ne concerne que les cibles publiques | b ajouterait un client TLS affaibli pour un gain nul dans le cas réel : rien n'est lu ni envoyé, le HTTP en clair n'expose rien |
| **N6** | Contenu des articles renvoyé au front | a) texte brut, aucune image ; b) HTML assaini ; c) a + vignettes en `data:` | **a** | **a** | Zéro surface HTML, CSP inchangée ; ammonia a eu 5 avis XSS en 2026 (F10) |
| **N7** | Redirections des flux | a) jusqu'à 3, changement d'hôte permis s'il est public et en https, URL stockée jamais réécrite ; b) même hôte ; c) aucune | **a** | **a** | Les flux déménagent souvent ; chaque saut repasse toute la politique |
| **N8** | Conservation des articles | a) mémoire seulement ; b) historique en base, 200 par source | **b** | **b** | Flux XenForo de 20 articles ; notes officielles rares |
| **N9** | Cibles dans l'export de configuration JSON | a) exportées, réimportées sans consentement ; b) jamais exportées ; c) exportées avec leur consentement | **b en v1, a ensuite** | **b en v1, a ensuite** | c = consentir par import d'un fichier non fiable ; b suffit pour trois flux et un NAS. Conséquence v1 : ni `net_target_consent`, ni `not_consented`, ni « À confirmer » ; `consented_at` reste nullable pour a |
| **N10** | Autodécouverte du flux | a) non en v1 ; b) oui | **a** | **a** | b ajoute l'analyse de HTML arbitraire et une requête avant consentement |
| **N11** | Proxy système | a) ignoré (`no_proxy`) ; b) pris en compte | **a** | **a** ; Marius confirme : ni proxy ni VPN (S7) | Un proxy résout les noms à notre place : le résolveur gardé ne verrait plus les adresses |
| **N12** | Sondes vers des hôtes **publics** | a) permises (consentement) ; b) LAN seulement | **a** | **a, amendée** : + **sonde Minecraft** (Server List Ping Java : MOTD, joueurs, version, latence), type distinct `minecraft_probe`, même politique d'hôtes et même anti-SSRF, bornes strictes, texte brut seulement (§7.5, lot OH5) ; sous-décisions N17, N18 | Connexion ou demande d'état bornée vers une cible consentie ; cas réel `mc.hypixel.net` |
| **N13** | Page Réglages « Accès réseau » | a) oui dès OH2 ; b) plus tard | **a** | **a, amendée** : la page permet aussi d'**ajouter** et de **modifier** les cibles (LAN : IP, port, protocole, chemin, libellé ; Internet : URL ou hôte + port, libellé) ; toute création ou modification d'hôte, de port ou de protocole repasse par le dialogue natif (N1) ; un renommage non (§5.7, §5.8, `net_target_update`) | Transparence et gestion en un seul endroit ; l'identifiant conservé évite de casser les widgets |
| **N14** | Stockage des jetons (phase 6) | a) `keyring` 4.x ; b) API Win32 directe | Choix reporté à la spec GitHub ; principes de §10 | **Principes de §10 validés** ; choix de crate reporté | Sans effet sur la phase 3 |
| **N15** | Où filtrer les articles | a) Rust, avant l'historique et à la lecture ; b) Rust, à la lecture ; c) front | **a** | **a** | Seul a garde des mois de notes « Hypixel Team » dans 200 articles |
| **N16** | Débit vers les sites | a) 30 min par source (2 min avec « Actualiser »), 60 s par hôte, `Retry-After` par hôte ; b) 15 min | **a** | **a, amendée** : intervalle **réglable** dans Réglages « Accès réseau » : réglage **global**, liste fixe **15 / 30 / 60 / 120 min**, défaut 30, table Rust seule `net_settings` ; jamais sous les garde-fous par hôte (60 s, `Retry-After` prioritaire, recul, défi) ; « Actualiser » garde son minimum de 2 min (§3.11, §8.7) | Global et liste fixe tranchés par l'architecte (§3.11) : le plus simple qui tient la demande ; stockage hors de `settings` pour qu'aucune valeur hors liste ne soit possible |
| **N17** | Résolution **SRV** (`_minecraft._tcp.<nom>`) pour la sonde Minecraft | a) **non** : Marius saisit l'hôte et le port réels (25565 prérempli) ; b) oui, par une crate DNS (`hickory-resolver`), la cible SRV étant traitée comme une redirection : nom et port revalidés par la politique publique, résolution A/AAAA gardée, cible SRV affichée dans le dialogue ; c) oui, par l'API Windows `DnsQuery_W` (FFI) | **a** | **a**, validée par Marius le 2026-12-10 | Sécurité : SRV est une **redirection DNS** (hôte **et port** choisis par le propriétaire du domaine, modifiables après consentement) : b et c restent sûrs si la cible repasse toute la politique publique, mais b ajoute une grosse dépendance réseau (client DNS complet, à auditer, qui contourne le résolveur du système) et c du code `unsafe`. Gain faible : `mc.hypixel.net` répond sans SRV (S12) ; un serveur publié seulement par SRV se sonde en saisissant l'hôte et le port réels (L57) |
| **N18** | Contenu renvoyé par la sonde Minecraft | a) **MOTD (4 lignes de texte brut), version, joueurs connectés/max, latence** ; ni icône ni noms de joueurs ; b) a + icône du serveur (PNG 64×64 en `data:`, CSP déjà compatible) ; c) a + échantillon de noms de joueurs | **a** | **a**, validée par Marius le 2026-12-10 | Ce que Marius a demandé, rien de plus. b : image non fiable affichée (décodage PNG par WebView2, données jusqu'à ~90 Kio par sonde, exception à « pas d'image distante », N6) pour un gain cosmétique ; à rouvrir avec validation stricte (`data:image/png;base64,` seulement, taille bornée, décodage et réencodage côté Rust) si Marius y tient. c : données personnelles de tiers, souvent détournées en publicité par les serveurs |
| **N19** | Bouton par défaut du dialogue de consentement | a) `TaskDialogIndirect` direct (Win32, `windows-sys`) pour ce seul dialogue, « Annuler » par défaut ; b) rester sur `tauri-plugin-dialog` (« Autoriser » par défaut) ; c) inverser les boutons du plugin | **a** | **a**, décidée par Marius le 2026-12-11 | Entrée ne doit jamais consentir (« appuyez deux fois sur Entrée ») ; avec le plugin, inverser les boutons rendrait Échap et la croix indiscernables d'un clic. Seul `unsafe` du crate, confiné à `net/targets/task_dialog.rs`, `unsafe_code = "deny"` partout ailleurs |

---

## 18. Risques

- **R1** S1/S3 fausses (comportement interne de reqwest) : la défense n'en dépend pas (politique d'URL avant envoi, test du listener) ; seul le libellé d'erreur peut changer.
- **R2** feed-rs contient une récursion non couverte par la pré-analyse (ex. JSON Feed) : limite de `serde_json` à 128 ; pré-analyse XML à 64 niveaux. Parsing dans `spawn_blocking` : une boucle CPU ne bloque pas le runtime, mais n'est pas interrompue (corps borné à 4 Mio).
- **R3** Un flux légitime dépasse 4 Mio ou utilise un DOCTYPE interne : `too_large` / `invalid_response` visibles ; constante ajustable par amendement.
- **R4** Dialogue natif : API différente (S5) ou fenêtre parent absente ; repli sur `rfd::MessageDialog` (déjà utilisé par `show_error`).
- **R5** DNS d'un fournisseur ou d'un réseau qui renvoie des adresses privées pour des noms publics : flux refusé (`forbidden_address`). Accepté (PC personnel).
- **R6** Une archive de sauvegarde **fabriquée** et restaurée volontairement apporte des cibles consenties (dont LAN). Accepté : la restauration est un geste explicite sur un fichier choisi par Marius ; les lignes sont revalidées à la lecture ; la page « Accès réseau » les montre. (Rappel O3 : `backup_restore` d'une archive **interne** sans dialogue fait partie du résiduel documenté de typed-data-commands §4.13 (d).)
- **R7** Surface résiduelle d'un XSS : lister les cibles (adresses saisies par Marius), en renommer, en supprimer, modifier un filtre, choisir l'intervalle dans la liste fermée, déclencher des requêtes bornées vers des cibles consenties, ouvrir un dialogue refusable (ajout ou modification). Accepté.
- **R8** Avis `cargo audit` sur feed-rs, quick-xml ou leurs dépendances : mise à jour ciblée ; exception seulement par décision du coordinateur.
- **R9** Taille du binaire : feed-rs et ses dépendances (mesurée en CA-OH3-9).
- **R10** Le lien d'un article reste un lien choisi par l'auteur du flux : ouvert dans le navigateur par un clic de Marius, comme tout lien web ; seuls les schémas non http(s) et les cibles locales sont écartés.
- **R11** Hypixel active un défi Cloudflare ou bloque le `User-Agent` de Homebase (S10) : `blocked` visible, aucun contournement ; décision produit à prendre alors (renoncer à la source, ou autre canal officiel).
- **R12** Le forum change l'auteur des notes officielles (autre compte que « Hypixel Team ») : les nouvelles notes sont écartées sans bruit. Mitigation : le filtre est visible et modifiable dans le widget (mini-spec), et un filtre « le titre contient » peut le compléter. *Tranché : rss-widget W3 et §7.3 (filtre édité dans le panneau du widget, partagé par source, icône filtre dans la barre).*
- **R13** L'historique conserve du contenu externe en base (texte brut borné) : il passe dans les sauvegardes (poids négligeable : 200 × ~1 kio par source) ; il est revalidé à la lecture.
- **R14** Un réglage à 15 min double le rythme vers hypixel.net (12 requêtes par heure pour trois flux) : risque de 429 un peu plus élevé ; `Retry-After` appliqué à l'hôte et recul. Si des 429 apparaissent, revenir à 30 min (réglage) ; plancher non abaissable sans amendement.
- **R15** Sonde Minecraft : Hypixel (ou un proxy BungeeCord/Velocity) ferme la connexion sur la version de protocole `-1` (S12) : `invalid_response` visible ; s'arrêter et rapporter (repli : constante de version récente, à décider). Le protocole d'état est stable depuis 2013, mais une évolution reste possible : sonde isolée dans deux fichiers, testée par fixtures.
- **R16** Les sondes n'ont pas de réglage de cadence dans Réglages (N16 ne couvre que les flux) : la cadence d'affichage sera fixée par la mini-spec du widget Statut, au-dessus des planchers Rust (30 s par cible, 60 s par hôte public). Point à confirmer avec Marius dans cette mini-spec. *Tranché (service-status-widget S5, 2026-12-11)* : voir la ligne « Sondes » du §3.11.
- **R17** Modifier l'URL d'un flux conserve son historique (§5.8) : si la nouvelle URL est un flux sans rapport, d'anciens articles restent visibles jusqu'à l'élagage. Mitigation : « Retirer » puis « Ajouter » pour repartir de zéro (texte d'aide dans le formulaire de la mini-spec RSS). *Fait : rss-widget W3 et §7.3, aide `netAccess.feedUrlHint` (lot RW3).*

---

## 19. Amendements proposés (appliqués le 2026-12-11 par le coordinateur, branche `phase-3-net`)

### 19.1 `docs/PLAN.md`
- §2, ligne « HTTP sortant », ajouter à la fin de la colonne de droite : « *Amendement (spec http-client, acceptée le 2026-12-10)* : phase 3 : résolveur DNS gardé (refus de toute adresse non publique), redirections revalidées à chaque saut (3 au plus, jamais vers http), espacement par hôte et `Retry-After` par hôte ; cibles utilisateur dans `net_targets` (Rust seulement) consenties par un dialogue natif à l'ajout et à toute modification d'adresse ; flux par `feed-rs` 3.0.0 sans `sanitize`, texte brut seulement, filtre par source et historique en base, intervalle réglable (15 à 120 min) ; sondes TCP, HTTP (en clair permis vers le LAN) et Minecraft ; LAN sur IP littérale seulement. Voir `docs/specs/http-client.md`. »
- §5 « RSS » : « RSS : récupération côté Rust (`feed_fetch`, cible consentie) ; texte brut (titre, extrait, auteur, date, lien), ni image ni HTML ; filtre par source (auteurs, mots du titre) et historique de 200 articles par source ; URL du flux saisie (pas d'autodécouverte en v1) ; actualisation réglable (15, 30, 60 ou 120 min, défaut 30). Premier usage : forum Hypixel (XenForo, 20 articles par flux). »
- §5 « Statut de services » : « Statut de services : sondes TCP (connexion seule), HTTP (statut et latence, corps jamais lu ; HTTP en clair permis vers le réseau local, cas du NAS) et Minecraft Java (MOTD, joueurs, version, latence, en texte brut) côté Rust (`probe_run`) ; NAS par son adresse IP (`192.168.0.253`), consenti explicitement ; boucle locale interdite. »
- §6, « Requêtes sortantes » : remplacer la dernière phrase par : « Phase 1 (météo) : deux hôtes Open-Meteo fixés en dur. Phase 3 (`docs/specs/http-client.md`) : toute connexion publique passe par un résolveur qui refuse les adresses non publiques ; IP littérales et redirections revérifiées à chaque saut ; le front ne passe qu'un identifiant de cible consentie (dialogue natif, à l'ajout comme à la modification), jamais une URL ; le réseau local n'est joignable que par des sondes vers une IP consentie ; aucun client TLS affaibli ; aucun contournement de défi anti-robot. »
- §8, point 5 (« Disponibilité de flux RSS ») : « Fait pour Hypixel (3 flux XenForo, spec http-client §1.4). »

### 19.2 `docs/SECURITY-NOTES.md` (nouvelle section)
```
## Réseau sortant (spec http-client)

- Le front ne passe jamais d'URL ni d'hôte à une requête : seulement l'identifiant d'une cible
  de `net_targets` (table accessible par commandes Rust seulement, comme `feed_filters`,
  `feed_items` et `net_settings`).
- Ajout d'une cible, ou modification de son hôte, de son port ou de son protocole : validation
  Rust, puis dialogue Windows natif ouvert par le Rust (un script injecté ne peut pas y
  répondre) ; un dialogue à la fois, 10 s d'attente après un refus, jamais fenêtre cachée.
  Renommer ou retirer une cible ne demande pas de dialogue.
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
- Jetons (phase 6) : gestionnaire d'identifiants Windows, côté Rust, attachés seulement à un
  Endpoint fixe sans redirection, jamais relisibles par le front.
```

### 19.3 `docs/ROADMAP.md`, phase 3
Remplacer « (O) Spec du client HTTP sortant… » par :
```
- [x] (O) Spec du client HTTP sortant en Rust (`docs/specs/http-client.md`, acceptée le 2026-12-10 ; N1 à N16 validées, amendements N5, N12, N13, N16 ; N17 et N18 validées le 2026-12-10)
- [ ] (S) Lot OH1 (spec http-client) : cœur `net` (adresses, politique d'URL, résolveur gardé, redirections, régulateur par hôte)
- [ ] (S) Lot OH2 : migration V9, `net_targets`, consentement natif, commandes `net_target_*` (ajout, modification, renommage, retrait), Réglages « Accès réseau »
- [ ] (S) Lot OH3 : flux (`feed_fetch`, `feed_items`, `feed_filter_set`, feed-rs, texte brut, auteur, filtre, historique), réglage d'actualisation (`net_settings_*`), `core/feeds` ; fixture XenForo Hypixel
- [ ] (S) Lot OH4 : sondes TCP et HTTP (`probe_run`, client LAN, HTTP en clair vers le NAS), `core/probes`
- [ ] (S) Lot OH5 : sonde Minecraft (Server List Ping, texte brut)
- [ ] (O) Mini-specs des widgets RSS et Statut de services (UI, filtre, états, config, affichage Minecraft, cadence des sondes)
```

### 19.4 `docs/adr/001-widget-contract.md` §3.8, ligne `network`
Ajouter à la fin de la cellule de droite : « *Amendement (spec http-client, 2026-12-10)* : `FeedService` (`feed_fetch`, `feed_items`, `feed_filter_set`) et `ProbeService` (`probe_run`) ne prennent qu'un identifiant de cible de `net_targets` ; ajout et modification d'adresse d'une cible par `net_target_request` / `net_target_update` avec dialogue natif de consentement, depuis Réglages « Accès réseau » ; aucune permission de plugin ajoutée. »

### 19.5 `docs/adr/002-data-layer.md`
Ajouter sous O3 (fait) : « *Note (spec http-client, 2026-12-10)* : les tables `net_targets`, `feed_filters`, `feed_items`, `net_settings` (V9) suivent le modèle O3 (`DataCtx`, `ensure_writable`, Rust seulement) ; erreurs réseau propres (`NetCommandError`), traduites par leurs adaptateurs front, pas par `invokeCommand`. »

---

## 20. Couplages avec `docs/specs/typed-data-commands.md` (résolus le 2026-12-10)

| # | Point | Résolution |
|---|---|---|
| C1 | Accès Rust à la base ; `PRAGMA foreign_keys` | **Modèle O3** : `DataCtx::from_backup`, `data::connect` (clés étrangères actives, F16), `with_conn!`, `BEGIN IMMEDIATE` pour la fusion de l'historique, l'insertion et la modification d'une cible, et toute lecture suivie d'une écriture dépendante ; connexion dédiée par commande, sans verrou applicatif (T4) ; `ensure_writable()` en premier dans toute commande d'écriture (T7, §11.1) ; aucun `PRAGMA`, aucun `unwrap()`, aucun `Timestamp::now()` (horloge de `DataCtx`) |
| C2 | Numéro de la migration | **`V9__net_access.sql`** (V8 est la dernière) ; quatre tables (dont `net_settings`, N16) ; enregistrement selon F6 (§12) |
| C3 | `capability_tests.rs` et `default.json` après O3 | O3 est fait : les gardes durcies existent (F3). OH2 à OH4 ajoutent leurs permissions **à la suite**, en mettant à jour la liste exacte, et un compteur propre (`net_commands_add_exactly_eleven_permissions`) ; OH5 n'en ajoute pas |
| C4 | Forme des erreurs de stockage et de `not_found` | `NetCommandError` reprend les noms de `DataError` quand ils ont un sens pour le front (`invalid_input { field }`, `not_found`, `limit_reached`, `busy`, `unavailable`) et regroupe le reste sous `storage` ; traduction front propre à chaque adaptateur, car `invokeCommand` écraserait les genres réseau en `unknown` (F17, §11.4) |
| C5 | Export/import de configuration | **Sans objet en v1** (N9 = b) : ni cibles, ni filtres, ni réglage réseau dans l'export ; `config_transfer.rs` inchangé. N9 = a plus tard : nouvelle `formatVersion`, `net_target_consent`, `not_consented` |
| C6 | Emplacement du dépôt front | `NetAccessRepository` dans `data/repositories.ts` ; adaptateur `data/tauri/tauri-net-access.repository.ts` (seul à invoquer `net_target_*` et `net_settings_*`) ; types et erreur dans `data/net-access.ts` ; jeton `NET_ACCESS_REPOSITORY` dans `data/net.tokens.ts` (hors barrel, chargé à la demande, modèle `schedule.tokens.ts`) ; identifiant de création généré par le front (`randomUuid`), forme vérifiée par Rust |
| C7 | Garde « aucun SQL front » sur les nouvelles tables | Couverte par la garde générale `data/front-sql-guard.spec.ts` (O3) ; pas de garde dédiée ; côté Rust, `net_sql_stays_in_net_modules` (§13) |
| C8 | Suppression d'instances de widget et de tableaux | Inchangé : filtre et historique rattachés à la **source**, pas à l'instance ; supprimer un widget ou un tableau n'efface ni cible ni historique ; les mini-specs des widgets règlent l'affichage d'une cible retirée |
| C9 | Sauvegarde et restauration | Les quatre tables sont sauvegardées et restaurées comme les autres (instantané `VACUUM INTO`), revalidées à la lecture ; une archive V8 restaurée est migrée en V9 au redémarrage ; écritures refusées pendant une restauration armée (T7, L47) ; test de schéma `expected_schema_of_version_9_…` |
