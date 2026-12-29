# Spec : lancement d'applications locales (liste autorisée tenue en Rust, consentement natif)

- **Statut** : acceptée (2026-12-29). A1, A4 (b), A6, A7 et A8 validées par Marius le 2026-12-29 ; A13 (icône réelle de l'application) décidée par l'architecte, à qui Marius a délégué le choix le 2026-12-29 (§3, §5.6).
- **Date** : 2026-12-12, amendée le 2026-12-29 (icônes)
- **Auteur** : architect (Opus)
- **Destinataire** : `implementer` (Sonnet), en quatre lots (§9) : AL1 (migration V10, logique pure, stockage, **extraction d'icône**), AL2 (commandes, consentement, sélecteur, lancement, capacités, branchement de l'icône), AL3 (couche `data/`, service `core/apps`, Réglages « Applications »), AL4 (widget `apps`). Chaque lot lit aussi `CLAUDE.md` (Sécurité, Conventions), `docs/adr/001-widget-contract.md` §3.8, `docs/adr/002-data-layer.md` (O3), `docs/specs/http-client.md` §5.3 à §5.5 (modèle de consentement) ; AL3 et AL4 lisent `docs/DESIGN.md`.
- **ROADMAP** : phase 3, « (O→S) Raccourcis vers applications locales (liste autorisée, capacités Tauri) ».
- **Hors périmètre** : arguments de ligne de commande (A6), applications du Microsoft Store (MSIX), icônes rangées hors de l'exécutable (fichiers `C:\Windows\SystemResources\*.mun` des programmes de Windows, S8) et image choisie à la main (A13), vérification de signature Authenticode (A7), lancement depuis la barre de recherche, élévation administrateur (A8). Ne pas toucher aux scripts de bundle (`apps/web/scripts/`, `angular.json`) ni à la ligne « Bundle » de la ROADMAP : un autre chantier les modifie.

> Règle : ne pas improviser. Si une supposition (§1.2) se révèle fausse, si un critère ne peut pas être tenu sans s'écarter de la spec, **s'arrêter et rapporter**.

---

## 0. En bref

1. Le front ne transmet **jamais** de chemin, d'argument ni de répertoire : il demande « ajouter », et le Rust ouvre lui-même le sélecteur de fichier Windows, valide le fichier choisi, puis ouvre un **dialogue natif de consentement** (`TaskDialogIndirect`, « Annuler » par défaut, comme N19). Lancer = `app_launcher_launch(id)`.
2. Seuls les fichiers **`.exe`** (liste blanche d'une extension) sur un chemin local `X:\…` sont acceptés ; chemins réseau, chemins de périphérique, liens symboliques, alias d'applications et fichiers à la demande (OneDrive) sont refusés. Un raccourci `.lnk` choisi dans le sélecteur est remplacé par sa cible par Windows lui-même ; ses arguments ne sont pas repris.
3. Lancement par `std::process::Command` (CreateProcessW, **jamais de shell**, aucun argument, répertoire de travail = dossier de l'exécutable), sans élévation, processus détaché. À chaque lancement, le Rust revérifie le fichier (chemin canonique, taille, date) : s'il a changé, il refuse et demande un nouveau consentement.
4. Liste dans une table Rust seule (`app_launchers`, migration V10) ; ni dans l'export JSON, ni restaurée sans confirmation depuis une sauvegarde d'une autre installation (jeton d'installation, A11).
5. Un widget séparé « Applications » (permission `launch-apps`) affiche les applications choisies parmi les consenties ; la liste se gère dans Réglages › « Applications ». Le widget Raccourcis et `UrlOpener` ne changent pas.
6. **Icône** (A13) : après l'accord (ajout ou reconfirmation), le Rust lit l'icône rangée dans l'exécutable, en Rust pur et avec des lectures bornées, la décode puis la **réencode** en un PNG de 48 px au plus, stocké en base. La WebView ne reçoit que ce PNG produit par Homebase, en base64 validé, affiché par un `<img>`. Rien à faire pour Marius ; en cas d'échec (pas d'icône, fichier atypique, délai de 2 s dépassé), la pastille avec l'initiale reste affichée.
7. Aucune permission `shell:*`, `process:*`, `fs:*`, `dialog:*` ; aucun nouveau code `unsafe` ; six permissions d'app `allow-app-launcher-*`.

---

## 1. Contexte

### 1.1 Faits vérifiés (F1 à F11 lus le 2026-12-12, F12 à F19 le 2026-12-29)

| # | Fait | Source |
|---|---|---|
| F1 | `default.json` : 90 permissions d'app + `opener:allow-open-url` limité à http(s) ; aucune `shell:`, `process:`, `fs:`, `dialog:`. `capability_tests.rs` vérifie la liste exacte, l'absence de ces préfixes, que `unsafe`/`windows_sys`/`TaskDialogIndirect`/`extern "` n'apparaissent que dans `net/targets/task_dialog.rs`, et que les commandes `feed`/`probe` ne prennent ni `url`, ni `host`, ni `port` (`parameter_names`) | dépôt |
| F2 | `net/targets/consent.rs` : `ConsentGate` (verrou `try_lock`, 10 s après refus, horloge qui recule gérée), traits `ConsentPrompt`, `WindowState` ; `NativePrompt` appelle `task_dialog::show` sur le fil principal ; stubs sous `cfg(test)` | dépôt |
| F3 | `backup/dialogs.rs` : sélecteurs `tauri_plugin_dialog` (`blocking_pick_file`, parent `main`) sous `cfg(not(test))`, stubs en test (S11 : un binaire de test lié à comctl32 v6 meurt) | dépôt |
| F4 | `tauri-plugin-dialog` 2.8.4 utilise `rfd` 0.17.2. Pour un choix de fichier, rfd **n'appelle pas `SetOptions`** (`win_cid/file_dialog/dialog_ffi.rs`, `build_pick_file`) : options par défaut de `IFileOpenDialog`, donc sans `FOS_NODEREFERENCELINKS` ; chemin obtenu par `SIGDN_FILESYSPATH` | `Cargo.lock` ; sources rfd 0.17.2 |
| F5 | `std::process::Command` (Windows) : un chemin absolu finissant par `.exe` est passé tel quel comme `lpApplicationName` à `CreateProcessW`, sans recherche dans `PATH` ; un `.bat`/`.cmd` est exécuté **via `cmd.exe`** ; si stdin/stdout/stderr sont tous nuls (processus GUI sans console), `STARTF_USESTDHANDLES` n'est pas posé ; l'héritage de handles vaut `TRUE` (`CommandExt::inherit_handles` est instable) ; `creation_flags` est stable | `library/std/src/sys/process/windows.rs` l. 271-428, 468-526 ; `std/src/os/windows/process.rs` l. 175, 375 |
| F6 | `std::fs::canonicalize` = ouverture (liens suivis) + `GetFinalPathNameByHandleW(VOLUME_NAME_DOS)`, résultat préfixé `\\?\` ; `symlink_metadata` ouvre le point d'analyse lui-même (`FILE_FLAG_OPEN_REPARSE_POINT`) ; `MetadataExt::{file_attributes, file_size, last_write_time}` sont stables | `library/std/src/sys/fs/windows.rs` l. 1504, 1596-1609 |
| F7 | `windows-sys` 0.61.2 (features `Win32_Foundation`, `Win32_UI_Controls`, `Win32_UI_WindowsAndMessaging`) ; windows-sys ne fournit pas les interfaces COM (rfd écrit ses vtables à la main, `com.rs`) ; `windows` 0.62.2, `getrandom` 0.3.4 et 0.4.3 sont déjà dans `Cargo.lock` (dépendances transitives) | `Cargo.toml`, `Cargo.lock`, sources rfd |
| F8 | Export JSON de configuration : tableaux, widgets, réglages seulement (`backup/config_transfer.rs`). Archive de sauvegarde : `homebase.db`, images, `manifest.json` (`backup/archive.rs` l. 172) | dépôt |
| F9 | Table `shortcuts` (V2) globale, `url` contrainte à http(s), partagée avec la recherche (`shortcut_search`) ; widget `shortcuts` : permission `open-url` seule ; pastille initiale `h-6 w-6` (24 px CSS), `rounded-box border border-default bg-canvas-subtle` (`shortcuts.component.html` l. 151-154) | dépôt |
| F10 | Dernière migration : `V9__net_access.sql` ; `supported_schema_version()` testée à 9 ; un test `expected_schema_of_version_N_matches_a_real_database` par version ; `apps/web/src/app/data/migrations.spec.ts` liste les tables | dépôt |
| F11 | `data/validate.rs` : `new_id`, `trimmed_text`, `utf16_len`, `MAX_LABEL_CHARS = 80` ; `DataCtx::ensure_writable` | dépôt |
| F12 | **`object` 0.41.1** (2026-12-08, Apache-2.0 OR MIT, dépôt gimli-rs/object, MSRV 1.85 ≤ 1.90 du projet). Features : `read_core` → `memchr` (déjà dans `Cargo.lock`, 2.8.3) ; `pe` → `coff` ; les features par défaut (`compression` → flate2, ruzstd) sont à couper. API : `ResourceDirectory::new(&[u8])`, `root()` ; `ResourceDirectoryTable { header, entries }` ; `ImageResourceDirectoryEntry::{name_or_id, is_table, data(ResourceDirectory)}` ; `ResourceDirectoryEntryData::{Table, Data(&ImageResourceDataEntry)}` ; `ResourceNameOrId::{Name, Id(u16)}` ; `SectionTable::pe_file_range_at(va) -> Option<(u32, u32)>` ; `DataDirectories::get(index)`. `read/pe/resource.rs` ne contient aucun `unsafe`, toutes ses lectures renvoient `Result` (bornes vérifiées par `ReadRef`), **aucune limite de profondeur** : la descente est à la charge de l'appelant | crates.io API ; docs.rs object 0.41.1 (`ResourceDirectory`, `SectionTable`, `DataDirectories`, `ImageResourceDirectoryEntry`, features) ; `src/read/pe/resource.rs` (GitHub) |
| F13 | **`ico` 0.6.0** (2026-10-10, MIT, mdsteele/rust-ico, 60 M de téléchargements) ; déjà dans `Cargo.lock` (dépendance de build de `tauri-codegen`), dépend de `byteorder` et `png`. BMP : en-tête de 40 octets exigé, largeur ≥ 1, hauteur paire, `MAX_PIXELS = 8192 × 8192`, profondeurs 1, 4, 8, 16, 24, 32 bits ; **le tampon RGBA est alloué avant la lecture des pixels, sans comparer la taille déclarée aux données** (une entrée forgée ferait allouer jusqu'à 256 Mio). PNG : profondeur 8 bits seule, couleurs indexées refusées. `IconDir::read` refuse une entrée dont la plage dépasse le fichier ; `IconDirEntry::decode` refuse une image aux dimensions différentes de l'entrée ; `IconImage::from_rgba_data(w, h, Vec<u8>)` panique si la longueur ≠ 4·w·h ; `IconImage::write_png(writer)` | crates.io API ; docs.rs ico ; `src/image.rs`, `src/icondir.rs` (GitHub) ; `Cargo.lock` l. 1973-1980 |
| F14 | `png` 0.18.1 (MIT OR Apache-2.0) est déjà une dépendance d'exécution (`muda`, `tray-icon`) ; `base64` 0.22.1 aussi (`wry`, `sqlx-core`) | `Cargo.lock` l. 3236, 2544, 5334, 4241, 6157 ; crates.io API |
| F15 | `pelite` : dernière version 0.10.0 du 2022-11-04 (rien depuis quatre ans). `file_icon_provider` 1.0.3 (2026-12-04, 92 k téléchargements) appelle le Shell de Windows avec `windows` 0.62.2 (features `Win32_UI_Shell`, `Win32_System_Com`, `Win32_Graphics_Gdi`, `Win32_Graphics_Imaging`) | crates.io API ; `Cargo.toml` de file_icon_provider (GitHub) |
| F16 | RustSec, le 2026-12-29 : aucune page d'avis pour `object`, `ico` ni `png` (`rustsec.org/packages/<crate>.html` → 404, alors que la page d'`image` existe et liste deux avis). La CI lance `cargo audit` (`ci.yml` l. 130-137) | rustsec.org ; dépôt |
| F17 | CSP : `img-src 'self' data:` (`tauri.conf.json` l. 27) : un `data:image/png` s'affiche sans changer la CSP. Le front valide déjà les réponses Rust par Valibot `v.strictObject` (`core/probes/probe.schemas.ts`). Précédent : les favicons des serveurs Minecraft ne sont jamais renvoyés au front (http-client N18) | dépôt |
| F18 | `Cargo.toml` n'a pas de section `[profile]` (`panic = "unwind"` par défaut) : une panique dans `spawn_blocking` devient une `JoinError`, sans arrêter l'application ; `tokio` a déjà la feature `time` | `Cargo.toml` |
| F19 | Format des ressources d'icône (Win32) : `RT_ICON` = 3, `RT_GROUP_ICON` = 14 ; un groupe (`GRPICONDIR`) = en-tête de 6 octets (réservé 0, type 1, nombre) puis des entrées de 14 octets (largeur et hauteur sur un octet, 0 = 256 ; couleurs ; réservé ; plans u16 ; bits u16 ; taille u32 ; **identifiant `RT_ICON` u16**) ; l'image d'un `RT_ICON` est un PNG complet ou un DIB (`BITMAPINFOHEADER` sans en-tête de fichier, hauteur doublée pour le masque AND), le même contenu que dans un fichier `.ico` | documentation Win32 « Resource-Definition Statements / ICON » et structure `GRPICONDIR` (connaissance de référence, à reconfirmer par les fixtures §10.1 CA-AL-15) |

### 1.2 Supposé (à vérifier pendant l'implémentation)

| # | Supposition | Vérifiée par |
|---|---|---|
| S1 | Choisir un `.lnk` dans le sélecteur (options par défaut, F4) renvoie le chemin de la **cible** ; une cible non fichier (dossier spécial, application du Store) fait échouer `SIGDN_FILESYSPATH`, donc le choix vaut annulation | M-AL-3 |
| S2 | `canonicalize` d'un fichier d'un lecteur réseau mappé (`Z:`) renvoie `\\?\UNC\serveur\partage\…` ; un lecteur `subst` renvoie le chemin réel | M-AL-5 |
| S3 | `CreateProcessW` sur un exécutable qui exige l'administrateur échoue avec `ERROR_ELEVATION_REQUIRED` (740), sans invite UAC | M-AL-9 |
| S4 | Une application console (ex. `cmd.exe`) lancée depuis Homebase (GUI, sans handles standard) reçoit sa propre console et reste interactive | M-AL-12 |
| S5 | Les alias d'exécution (`%LOCALAPPDATA%\Microsoft\WindowsApps\*.exe`) et les fichiers OneDrive à la demande portent `FILE_ATTRIBUTE_REPARSE_POINT` via `symlink_metadata` | M-AL-13 |
| S6 | Les processus lancés survivent à la fermeture de Homebase (aucun job « kill on close ») | M-AL-7 |
| S7 | Le flux `fichier.exe:Zone.Identifier` (marque « téléchargé depuis Internet ») se lit par `std::fs::File::open` | M-AL-14 |
| S8 | Depuis Windows 10 1903, une partie des programmes de Windows (`notepad.exe`, `regedit.exe`, `cmd.exe`…) range ses ressources dans `C:\Windows\SystemResources\<nom>.mun` : leur exécutable peut ne contenir aucun `RT_GROUP_ICON`, et ils gardent alors la pastille initiale. Conséquence d'affichage seulement, **pas un arrêt** | M-AL-15 (noter quels programmes ont leur icône) |
| S9 | Les programmes tiers courants (navigateurs, VS Code, Steam, Discord…) ont une section de ressources ≤ 16 Mio, et leur **premier** `RT_GROUP_ICON` dans l'ordre du répertoire (noms puis identifiants croissants) est l'icône montrée par l'Explorateur | M-AL-15 ; test `real_system_executables_never_fail_badly` (§10.1) pour la robustesse |
| S10 | Le désinfectant d'URL d'Angular laisse intacte une liaison `[src]` valant `data:image/png;base64,…` (pas de préfixe `unsafe:`) | spec Vitest du composant (CA-AL-13) ; si faux, **s'arrêter et rapporter** (jamais de `bypassSecurityTrust*`) |
| S11 | Les noms d'API d'`object` 0.41 cités en §5.6 (`FileKind::parse`, `ImageDosHeader::parse`, `ImageNtHeaders::parse`, `sections`, `data_directories`, `pe::IMAGE_DIRECTORY_ENTRY_RESOURCE`) existent sous ces noms avec `default-features = false, features = ["read_core", "pe"]` | compilation d'AL1 ; un nom différent mais équivalent se remplace ; une feature de plus qui tire une **nouvelle** crate (flate2, ruzstd, wasmparser…) → **s'arrêter et rapporter** |

---

## 2. Modèle de menace

| # | Menace | Parade |
|---|---|---|
| T1 | **XSS dans la WebView** qui veut exécuter du code : passer un chemin, un argument, un script, une URL `ms-*:` | Aucune commande ne reçoit de chemin, d'argument ni de répertoire (garde `app_launcher_commands_take_no_path`) ; lancement par identifiant d'une ligne consentie ; aucune permission `shell:`/`process:`/`fs:` ; `.exe` seul, aucun argument (A3, A6) |
| T2 | XSS qui fait ajouter un programme | Le sélecteur et le consentement sont des fenêtres natives ouvertes par le Rust : un script ne peut ni y choisir un fichier ni cliquer « Autoriser » ; « Annuler » par défaut (Entrée refuse) ; un dialogue à la fois, 10 s après un refus ou une annulation, jamais fenêtre cachée (verrou partagé avec l'accès réseau, A9) |
| T3 | XSS qui lance en rafale des programmes consentis, ou en silence fenêtre cachée | Fenêtre visible, non réduite **et active** exigée (A10) ; 1 lancement par application et par seconde, 5 lancements au plus par 10 s (A10). Résiduel accepté : lancer un programme que Marius a autorisé |
| T4 | XSS qui renomme une application pour tromper (« Mise à jour Windows ») ; programme dont l'**icône** imite celle d'un autre | Le libellé et l'icône n'apparaissent **jamais** dans un dialogue natif : seuls le nom de fichier et le chemin, tirés du disque par le Rust (§5.4) ; Réglages affichent toujours le chemin complet à côté de l'icône |
| T5 | Chemin piégé : `.bat`/`.cmd` (exécuté par `cmd.exe`, F5), script, `.lnk` ou `.url` piégé, flux alternatif `x.exe:y`, caractères de contrôle ou bidi (`gnp.exe` inversé), chemin réseau (fuite NTLM, fichier changeant côté serveur), lien symbolique ou jonction redirigée | Liste blanche `.exe`, contrôles lexicaux **avant tout accès disque** (§5.2), chemin canonique enregistré et recomparé à chaque lancement |
| T6 | Fichier remplacé après le consentement (mise à jour, désinstallation puis autre programme au même chemin) | Empreinte taille + date d'écriture, revérifiée à chaque lancement → refus et nouveau consentement (A4) |
| T7 | Sauvegarde fabriquée (archive choisie par Marius) contenant des lignes « consenties » ou des icônes forgées | Jeton d'installation hors base et hors archive : une ligne d'une autre installation est « à confirmer » (A11) **et son icône n'est pas envoyée au front** tant qu'elle n'a pas été réextraite à la reconfirmation (§6.1) ; `CHECK` de V10 sur `icon_png` ; l'export JSON ne contient pas la table |
| T8 | Élévation de privilèges | Jamais `runas` ni `ShellExecute` ; un programme qui exige l'administrateur est refusé (A8) |
| T9 | **Exécutable dont les ressources visent l'analyseur d'icône** : tailles géantes (allocation de plusieurs Gio, F13), plages hors section, tables cycliques ou profondes, PNG ou DIB forgés, bombe de décompression, lecture lente ; ou qui vise la **WebView** : contenu non PNG (SVG, HTML, `javascript:`) ou PNG piégé pour le décodeur de Chromium | Analyse **seulement après l'accord** (un fichier refusé n'est jamais lu) ; Rust sûr dans le crate (`unsafe_code = "deny"` inchangé), crates maintenues (F12, F13, F16) ; lectures et allocations bornées **avant** chaque appel (§5.6 : 64 Kio d'en-têtes, 16 Mio de ressources, 1 Mio par image, 256 px au plus contrôlés par nos soins avant de décoder, 3 essais) ; descente fixe de trois niveaux, jamais récursive ; 2 s au plus hors du fil principal, panique = pas d'icône (F18) ; **décodage puis réencodage** : la WebView ne reçoit que des pixels RGBA réencodés en PNG par Homebase, ≤ 16 Kio, en base64 revalidé par le front et lié au seul `src` d'un `<img>` (CSP `img-src 'self' data:`, aucun `bypassSecurityTrust*`). Échec → pastille initiale |

Hors modèle : logiciel malveillant local tournant avec les droits de Marius (il peut déjà tout lancer, modifier un fichier entre la vérification et le lancement, lire le jeton d'installation ou écrire dans la base) ; compromission de Windows ou de WebView2. Remarque sur T9 : le fichier analysé est un programme que Marius vient d'autoriser à **s'exécuter** avec ses droits ; lire ses ressources donne bien moins de pouvoir qu'un lancement. La parade vise surtout la frontière WebView (aucun contenu venu du fichier n'y arrive tel quel) et la robustesse (aucun plantage, aucune allocation démesurée).

---

## 3. Décisions

| # | Décision | Options écartées et raison |
|---|---|---|
| **A1** | **Validé par Marius le 2026-12-29** : **widget séparé `apps`** (« Applications », permission `launch-apps`), liste gérée dans Réglages | Étendre `shortcuts` : la table V2 (`url` contrainte http(s), CHECK immuable) devrait être reconstruite, la recherche hériterait du lancement, deux niveaux de confiance dans une même liste, et un dialogue natif surgirait depuis un widget. Un widget distinct garde `shortcuts` en `open-url` seul |
| A2 | Ajout : le Rust ouvre le **sélecteur natif** (`tauri_plugin_dialog`, filtre « Programmes (*.exe) », parent `main`), puis valide, puis ouvre le **consentement natif**. Le front n'appelle que `app_launcher_request(id)` | Chemin saisi dans le front : un XSS choisirait le chemin |
| A3 | **Extension `.exe` seule** (liste blanche, insensible à la casse, sur le chemin canonique). Refusés de fait : `.bat .cmd .ps1 .vbs .vbe .js .jse .wsf .hta .msi .msc .scr .com .pif .cpl .lnk .url .jar .appref-ms`, URL `ms-*:`. Le filtre du sélecteur n'est qu'une aide (on peut taper `*.*`) | Liste noire : toujours incomplète |
| **A4** | **Validé par Marius le 2026-12-29 : (b) empreinte taille + date d'écriture**. Changement → lancement refusé, bouton « Vérifier et autoriser » (dialogue natif avant/après) ; l'icône est réextraite à cette occasion | (a) chemin seul : plus simple, aucun dialogue après une mise à jour, mais un autre programme au même chemin serait lancé sans avis. (c) SHA-256 à chaque lancement : même expérience que (b), 0,3 s pour un exécutable de 150 Mo, aucun gain dans le modèle (seul un logiciel local malveillant forgerait taille et date). Coût de (b) assumé : un dialogue après chaque mise à jour en place (navigateurs, VS Code) |
| A5 | Raccourcis `.lnk` : **pas de résolution par le Rust**. Le sélecteur Windows remplace un `.lnk` par sa cible (F4, S1) ; ses arguments et son dossier de départ sont perdus (dit dans l'aide de Réglages) | `IShellLinkW` : COM (initialisation par fil, `CoCreateInstance`, `IPersistFile::Load`), vtables à écrire à la main avec windows-sys (F7) ou features COM de la crate `windows`, ~150 lignes `unsafe` hors de `task_dialog.rs`, analyse d'un fichier non fiable par shell32. Réservé à une v2 avec A6 |
| **A6** | **Validé par Marius le 2026-12-29 : aucun argument en v1.** Conséquence : un programme qui n'existe qu'avec arguments (Discord : `Update.exe --processStart Discord.exe`, profils Chrome) n'est pas pris en charge ; Discord marche en choisissant `Discord.exe` mais son dossier versionné change à chaque mise à jour (« Introuvable », retirer puis rajouter). v2 possible : arguments lus d'un `.lnk` par le Rust (A5), affichés en entier au consentement, figés, jamais venus du front, et refus des interpréteurs (`cmd`, `powershell`, `pwsh`, `wscript`, `cscript`, `mshta`, `rundll32`, `regsvr32`) avec arguments | Arguments saisis dans le front : contraire à la règle « jamais depuis une commande construite à partir d'une saisie » |
| **A7** | **Validé par Marius le 2026-12-29 : pas de vérification de signature en v1.** Le dialogue montre le chemin complet, la taille, la date et la provenance Internet (A12). Le « CompanyName » des ressources de version n'est jamais affiché (falsifiable) | `WinVerifyTrust` + nom de l'éditeur (`CryptQueryObject`, `CertGetNameStringW`) : ~150 lignes `unsafe`, un second module FFI à garder, faux sentiment de sécurité pour un programme signé mais indésirable |
| **A8** | **Validé par Marius le 2026-12-29 : pas d'élévation.** CreateProcessW n'élève jamais : un programme qui exige l'administrateur renvoie `elevation_required` (S3), message « Homebase ne lance pas de programme en administrateur » | `ShellExecuteExW` + `runas` (invite UAC = second consentement), mais shell, COM et une surface de plus |
| A9 | Consentement : `TaskDialogIndirect` existant (`task_dialog::show`, inchangé), **même `ConsentGate`** que l'accès réseau (un seul dialogue natif à la fois dans l'application, 10 s partagées après refus) ; le **sélecteur de fichier passe par le même verrou**, et l'annuler compte comme un refus (sinon un script ouvrirait des sélecteurs en boucle). Fenêtre visible et non réduite exigée. L'extraction d'icône se fait **sous ce même verrou** (une seule à la fois, §5.3) | Second verrou : un script alternerait deux files de dialogues |
| A10 | Lancement : fenêtre `main` visible, non réduite **et active** (`is_focused`), sinon `window_hidden` ; anti-rafale sur horloge monotone (`std::time::Instant`) : même application ≥ 1 s, et ≤ 5 lancements par fenêtre glissante de 10 s (toutes applications) ; la tentative compte même si elle échoue | |
| A11 | Sauvegardes : **jeton d'installation** (128 bits aléatoires, `getrandom` 0.3, fichier `app-launchers.id` à la racine des données, ni dans la base ni dans l'archive, F8) recopié dans chaque ligne au consentement. Ligne au jeton différent (archive d'une autre installation, fichier perdu) = « à confirmer » : lancement refusé et icône non envoyée jusqu'à un nouveau consentement. Restaurer une sauvegarde de cette installation ne demande rien (icônes comprises : elles sont dans `homebase.db`). Export JSON : table absente (F8), donc aucune icône ; une config de widget importée ne contient que des identifiants | (a) risque accepté comme R6 de http-client : ici la conséquence est l'exécution de code ; (c) tout remettre « à confirmer » après chaque restauration : il faudrait insérer une écriture dans la séquence de restauration (bascule, retour arrière), fragile |
| A12 | Provenance : lire au plus 1 Kio du flux `Zone.Identifier` ; `ZoneId` ≥ 3 → ligne « Provenance : téléchargé depuis Internet » dans le dialogue (information, pas un refus : CreateProcessW ne déclenche pas SmartScreen) | Refus : bloquerait les programmes portables légitimes |
| **A13** | **Décidé (architect, délégué par Marius le 2026-12-29) : icône réelle lue dans l'exécutable en Rust pur.** Après l'accord, `apps/icon.rs` lit les en-têtes PE et la section de ressources avec des lectures bornées (`object` 0.41, `read_core` + `pe`), prend le premier `RT_GROUP_ICON`, choisit l'image la plus proche de 48 px, **contrôle ses dimensions lui-même avant tout décodage**, la décode avec `ico` 0.6 (PNG ou DIB), la réduit à 48 px au plus et la **réencode** en PNG (`IconImage::write_png`) ; PNG ≤ 16 Kio en colonne `icon_png` de V10 ; envoyé en base64 dans le DTO ; front : `data:image/png;base64,` + valeur validée, dans un `<img>`. Échec quelconque → pastille initiale (comportement précédent). Aucun `unsafe` ni `windows_sys` ajouté ; une seule crate nouvelle dans `Cargo.lock` (`object` ; `ico`, `png`, `byteorder`, `base64`, `memchr` y sont déjà, F12 à F14) ; rien à faire pour Marius | (b) API Windows (`SHGetFileInfoW`, `ExtractIconExW`, `IShellItemImageFactory`) + GDI (`GetIconInfo`, `GetDIBits`) : icône exacte de l'Explorateur, `.mun` compris (S8), mais ~120 lignes `unsafe` dans un second module FFI (garde `unsafe_and_win32_bindings…` à assouplir, features `Win32_UI_Shell`, `Win32_Graphics_Gdi`, COM pour `IShellItemImageFactory`), libération manuelle des `HICON`/`HBITMAP`, analyse par shell32 dans notre processus (la fabrique d'images peut charger des extensions du Shell), temps et mémoire non bornables de notre côté, tests impossibles sans fenêtre (S11 de backup). (c) crate `file_icon_provider` : même surface Shell/COM/GDI, `unsafe` déplacé dans une petite crate peu auditée (F15). (d) `pelite` : plus publiée depuis 2022 (F15), sa projection mémoire (`FileMap`) suppose un fichier qui ne change pas pendant la lecture. (e) image choisie par Marius : des étapes en plus (priorité 2), gardée pour une v2 éventuelle. (f) pastille seule : refusé par Marius, reste le repli. Le gain de (b) (programmes de Windows, S8) ne justifie pas un second module `unsafe` |
| A14 | Disques amovibles (USB) acceptés : impossible à distinguer sans FFI (`GetDriveTypeW`) ; un changement de lettre ou de clé est vu par l'empreinte (A4). Lecteurs réseau mappés refusés via le chemin canonique UNC (S2) | |
| A15 | Limites : 30 applications ; libellé 1 à 80 unités UTF-16 (`MAX_LABEL_CHARS`), par défaut le nom du fichier sans `.exe` ; chemin canonique ≤ 1024 unités UTF-16 ; icône : PNG ≤ 16 384 octets, côté 1 à 48 px | |
| A16 | Recherche, Store (MSIX, `shell:AppsFolder`), lancement au démarrage : hors v1 | |

---

## 4. Modèle de données : `V10__app_launchers.sql`

```sql
-- V10__app_launchers : programmes autorisés au lancement (spec app-launchers).
-- Lue et écrite QUE par les commandes Rust du module apps : aucun SQL côté front.
-- path : chemin canonique local « X:\…\nom.exe » (jamais UNC ni \\?\), affiché au consentement.
-- file_size, file_write_time (FILETIME, UTC) : empreinte relevée au consentement.
-- icon_png : PNG (≤ 48 px, ≤ 16 Kio) réencodé par le Rust depuis l'icône de l'exécutable
--            (spec §5.6) ; NULL = pastille initiale. Jamais dans l'export JSON.
-- install_token : jeton de l'installation qui a consenti (fichier app-launchers.id).
-- Immuable dès son premier lancement sur une base. Pas de BEGIN/COMMIT ni de PRAGMA.
CREATE TABLE app_launchers (
  id              TEXT    NOT NULL PRIMARY KEY
                  CHECK (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*' AND instr(id, char(0)) = 0),
  label           TEXT    NOT NULL
                  CHECK (length(trim(label)) >= 1 AND length(label) <= 80
                         AND length(CAST(label AS BLOB)) <= 320 AND instr(label, char(0)) = 0),
  path            TEXT    NOT NULL
                  CHECK (length(path) BETWEEN 8 AND 1024 AND length(CAST(path AS BLOB)) <= 4096
                         AND path GLOB '[A-Za-z]:\*' AND lower(substr(path, -4)) = '.exe'
                         AND instr(path, char(0)) = 0 AND instr(substr(path, 3), ':') = 0
                         AND instr(path, '/') = 0),
  file_size       INTEGER NOT NULL CHECK (file_size >= 1),
  file_write_time INTEGER NOT NULL CHECK (file_write_time >= 0),
  icon_png        BLOB
                  CHECK (icon_png IS NULL
                         OR (length(icon_png) BETWEEN 57 AND 16384
                             AND substr(icon_png, 1, 8) = X'89504E470D0A1A0A')),
  install_token   TEXT    NOT NULL
                  CHECK (length(install_token) = 32 AND install_token NOT GLOB '*[^0-9a-f]*'),
  consented_at    TEXT    NOT NULL CHECK (<forme d'instant de V9> AND instr(consented_at, char(0)) = 0),
  created_at      TEXT    NOT NULL CHECK (<idem>),
  updated_at      TEXT    NOT NULL CHECK (<idem>)
) STRICT;
CREATE UNIQUE INDEX app_launchers_path_idx ON app_launchers (path);
```
`<forme d'instant de V9>` = le `GLOB` exact de `V9__net_access.sql` (`created_at`). Le chemin canonique d'un même fichier est toujours la même chaîne (casse du disque, F6) : l'index unique suffit. `icon_png` : en table `STRICT`, une colonne `BLOB` n'accepte que des BLOB ou NULL ; `length` et `substr` d'un BLOB comptent en octets ; 57 octets = signature + `IHDR` + `IDAT` vide + `IEND` (plancher, jamais atteint par notre encodeur). À mettre à jour : `db.rs` (`migrations()`), `migrations/checksums.json`, `supported_schema_version()` → 10, test `expected_schema_of_version_10_matches_a_real_database` (modèle V9), `apps/web/src/app/data/migrations.spec.ts` (table `app_launchers`). Poids en base : 30 × 16 Kio au plus (sauvegardes comprises).

---

## 5. Rust : module `src/apps/`

### 5.1 Fichiers
| Fichier | Contenu |
|---|---|
| `apps/mod.rs` | DTO, état géré `AppLauncherState`, les **six** `#[tauri::command]` (seul fichier du dossier qui en déclare), `icon_for` (délai, §5.6) |
| `apps/error.rs` | `AppLauncherError` (§6.2) et ses conversions (`DataError`) |
| `apps/path_policy.rs` | Pur : contrôles lexicaux, préfixe canonique, attributs, libellé par défaut, analyse de `Zone.Identifier` |
| `apps/inspect.rs` | `trait FileInspector { fn inspect(&self, picked: &Path) -> Result<FileFacts, Unsupported or Missing> }` ; `StdInspector` (std::fs seulement) |
| `apps/icon.rs` | Extraction d'icône (§5.6) : `trait IconExtractor`, `PeIconExtractor`, fonctions pures `choose_candidates`, `check_dimensions`, `downscale`, `encode_png`, et `extract_png` sur un lecteur borné. **Seul** fichier du crate qui utilise `object` et `ico` |
| `apps/icon_tests.rs` | tests d'`icon.rs` ; `cfg(test)` : constructeur de PE synthétiques (`TestPe`) pour les fixtures (§10.1 CA-AL-15) |
| `apps/consent_text.rs` | Pur : titres et corps des dialogues, taille et date affichées |
| `apps/throttle.rs` | Pur : anti-rafale (`check(&mut self, id, now: Instant) -> Result<(), u64>`) |
| `apps/token.rs` | Lecture ou création du jeton d'installation |
| `apps/picker.rs` | `trait AppPicker { fn pick(&self) -> Option<PathBuf> }` ; natif `cfg(not(test))` via `tauri_plugin_dialog` (comme `backup/dialogs.rs`), stub en test |
| `apps/launch.rs` | `trait Spawner { fn spawn(&self, exe: &Path, cwd: &Path) -> io::Result<()> }` ; `StdSpawner` : **seul** endroit du crate qui utilise `std::process::Command` |
| `apps/store.rs` | SQL (requêtes liées, `with_conn!`, `BEGIN IMMEDIATE`) |
| `apps/tests.rs` | tests des commandes avec faux (`FileInspector`, `AppPicker`, `Spawner`, `IconExtractor`, `ConsentPrompt`, `WindowState`, `FixedClock`) |

Refactor minimal de `net/targets/consent.rs` (comportement inchangé, tests existants verts) : extraire de `obtain_consent` une session générique
```rust
pub(crate) enum GateRefusal { Busy { retry_after_ms: u64 }, WindowHidden }
impl ConsentGate {
    /// try_lock, puis pause après refus, puis fenêtre visible et non réduite.
    pub(crate) fn begin<'a>(&'a self, clock: &'a dyn Clock, window: &dyn WindowState)
        -> Result<DialogSession<'a>, GateRefusal>;
}
impl DialogSession<'_> {   // garde le verrou tant qu'elle vit
    pub(crate) fn record_refusal(&self);
}
```
et ajouter à `WindowState` `fn is_focused(&self) -> bool` (natif : `is_focused().unwrap_or(false)` ; stub : `false`).

### 5.2 Politique de chemin (`path_policy.rs`, pur, testée par vecteurs)
```rust
pub const MAX_PATH_UNITS: usize = 1024;
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)] #[serde(rename_all = "snake_case")]
pub enum Unsupported { Extension, Network, Path, Link, NotAFile, Empty, Offline }
pub fn check_picked(raw: &Path) -> Result<(), Unsupported>;        // AVANT tout accès disque
pub fn strip_canonical(canonical: &Path) -> Result<String, Unsupported>;
pub fn check_attributes(attributes: u32, size: u64) -> Result<(), Unsupported>;
pub fn default_label(path: &str) -> String;
pub fn is_from_internet(zone_identifier: &str) -> bool;
```
- `check_picked`, dans l'ordre : chaîne UTF-16 valide (`to_str`, sinon `Path`) ; commence par `\\` ou `//` → `Network` (aucun accès disque : pas de fuite NTLM) ; sinon doit commencer par `[A-Za-z]:\` (refus de `C:x.exe`, relatifs) → `Path`.
- `strip_canonical` : `\\?\X:\…` → `X:\…` ; `\\?\UNC\…` → `Network` ; tout autre `\\?\…` ou `\\.\…` (volume GUID, périphérique) → `Path` ; puis contrôles lexicaux du résultat : longueur 8 à 1024 unités UTF-16 ; aucun caractère de contrôle (U+0000–U+001F, U+007F–U+009F) ni de mise en forme bidi (U+061C, U+200E, U+200F, U+202A–U+202E, U+2066–U+2069) ; aucun `/` ; aucun `:` après la position 1 (flux alternatif) ; aucun composant finissant par `.` ou espace → `Path` ; extension finale `exe` (ASCII, insensible à la casse) → sinon `Extension`.
- `check_attributes` : `REPARSE_POINT` (0x400) → `Link` ; `DIRECTORY` (0x10) ou `DEVICE` (0x40) → `NotAFile` ; `OFFLINE` (0x1000), `RECALL_ON_OPEN` (0x40000), `RECALL_ON_DATA_ACCESS` (0x400000) → `Offline` ; taille 0 → `Empty`. Constantes écrites dans le module (pas de windows-sys, F1).
- `default_label` : nom de fichier sans extension, rogné, tronqué à 80 unités UTF-16 sur une frontière de caractère ; vide → « Application ».
- `is_from_internet` : ligne `ZoneId=<n>` (espaces tolérés, insensible à la casse), `n` ≥ 3 ; toute autre forme → `false`.

`StdInspector::inspect(picked)` : `check_picked` ; `symlink_metadata(picked)` (absent → `Missing`) puis `check_attributes` ; `canonicalize` puis `strip_canonical` ; `symlink_metadata(canonique)` puis `check_attributes` (une jonction intermédiaire est suivie, mais le fichier final ne doit pas être un lien) ; lecture bornée de `<canonique>:Zone.Identifier` (absent = non) → `FileFacts { path: String, size: u64, write_time: u64, from_internet: bool }`.

### 5.3 Flux des commandes
**`app_launcher_request(id)`**, ordre strict : `new_id(id)` ; `ensure_writable` ; 30 lignes → `limit_reached` ; `gate.begin` (→ `dialog_busy` / `window_hidden`) ; sélecteur dans `spawn_blocking` (annulé → `record_refusal`, `cancelled`) ; `inspect` (→ `unsupported_file { reason }` ou `missing`, sans dialogue ni pause) ; chemin déjà présent → `already_exists { id }` ; jeton d'installation (échec → `storage`) ; dialogue (§5.4) dans `spawn_blocking` (refus → `record_refusal`, `declined`) ; **réinspection** : faits différents de ceux affichés → `changed` ; **icône** : `icon_for(path)` (§5.6, 2 s au plus, `None` en cas d'échec, jamais une erreur de la commande) ; la session est rendue ; transaction : état réel de restauration (`unavailable`), limite, doublon, insertion (`consented_at` = `created_at` = `updated_at` = `ctx.now()`, label = `default_label`, `icon_png`) ; renvoie le DTO. L'extracteur n'est **jamais** appelé avant l'accord (annulation, refus, fichier refusé, `already_exists`, `changed`).

**`app_launcher_reconfirm(id)`** : `ensure_writable` ; ligne (`not_found`) ; `inspect(path)` (`missing`, `unsupported_file`) ; chemin canonique différent du chemin enregistré → `missing` (retirer puis rajouter) ; statut `ready` → renvoie le DTO sans dialogue ni extraction ; sinon `gate.begin`, dialogue de reconfirmation (§5.4), refus → `declined` ; réinspection identique sinon `changed` ; `icon_for(path)` ; session rendue ; transaction : la ligne existe encore, mise à jour `file_size`, `file_write_time`, `icon_png` (nouvelle valeur, **NULL si l'extraction échoue** : on ne garde pas l'icône d'un ancien fichier), `install_token`, `consented_at`, `updated_at`.

**`app_launcher_rename(id, label)`** : `ensure_writable`, `trimmed_text(label, 80, "label")`, `not_found`. **`app_launcher_delete(id)`** : `ensure_writable`, idempotent, aucun dialogue. **`app_launcher_list()`** : lignes par `created_at, id` ; statut calculé dans `spawn_blocking` : jeton différent → `unconfirmed` ; `inspect` absent → `missing` ; refus de politique → `invalid` ; chemin canonique, taille ou date différents → `changed` ; sinon `ready`. Aucune extraction d'icône dans `list`.

**`app_launcher_launch(id)`** : forme de `id` (`invalid_input`) ; fenêtre visible, non réduite, active (`window_hidden`) ; anti-rafale (`throttled { retryAfterMs }`, tentative enregistrée) ; ligne (`not_found`) ; statut comme `list` : `unconfirmed`, `missing`, `invalid` → `unsupported_file`, `changed` ; puis `Spawner::spawn(path, dossier parent)` dans `spawn_blocking`. Erreurs : `NotFound` / OS 2, 3 → `missing` ; OS 740 → `elevation_required` ; toute autre → `launch_failed` (journal : genre seulement, jamais le chemin). Aucune écriture en base ; permis pendant une restauration armée.

`StdSpawner` : `Command::new(exe).current_dir(cwd).creation_flags(0x0400_0000 /* CREATE_DEFAULT_ERROR_MODE */).spawn()` puis le `Child` est abandonné (détaché). Aucun `.arg`, `.args`, `.raw_arg`, `.env*`, `.stdin/.stdout/.stderr` (handles nuls, F5). Avant l'appel, `debug_assert` et contrôle réel : extension `exe` (défense en profondeur contre F5 `.bat`).

### 5.4 Textes des dialogues (`consent_text.rs`, FR, purs)
Titre « Homebase : lancement d'application ». Taille en Ko/Mo/Go base 1024, une décimale, virgule (« 152,3 Mo ») ; date = `file_write_time` en fuseau système, `JJ/MM/AAAA HH:MM`. Le libellé et l'icône n'apparaissent jamais (T4).
- Ajout : « Autoriser Homebase à lancer ce programme ?\n\nProgramme : {nom de fichier}\nChemin : {chemin}\nTaille : {taille} · modifié le {date}[\nProvenance : téléchargé depuis Internet]\n\nHomebase le lancera seulement quand vous cliquerez dessus, sans argument, avec vos droits habituels (jamais en administrateur). Si le fichier change, Homebase vous redemandera votre accord. N'autorisez que des programmes que vous connaissez. »
- Reconfirmation, `changed` : « Le programme {nom de fichier} a changé depuis votre accord (probablement une mise à jour).\n\nChemin : {chemin}\nAvant : {taille} · modifié le {date}\nMaintenant : {taille} · modifié le {date}[\nProvenance…]\n\nAutoriser Homebase à lancer ce programme ? » + la dernière phrase de l'ajout.
- Reconfirmation, `unconfirmed` : « L'accord pour {nom de fichier} vient d'une sauvegarde restaurée ou d'une autre installation de Homebase : confirmez-le sur ce PC.\n\nChemin… Taille…[Provenance…]\n\nAutoriser Homebase à lancer ce programme ? » + dernière phrase.

### 5.5 Jeton d'installation (`token.rs`)
`<racine des données>\app-launchers.id` : 32 caractères hexadécimaux minuscules. Lu au premier besoin et gardé en mémoire (`Mutex<Option<String>>`, nouvel essai après échec). Absent → créé (`create_new`, écriture, `sync_all`) ; contenu invalide → remplacé (toutes les lignes deviennent `unconfirmed`, sûr) ; écriture impossible → `storage`. Dépendance directe ajoutée : `getrandom = "0.3"` (déjà compilée, F7).

### 5.6 Icône (`icon.rs`)

```rust
pub const ICON_SIDE: u32 = 48;                         // 2 × la pastille de 24 px CSS (F9)
pub const MAX_ICON_SIDE: u32 = 256;                    // contrôlé AVANT tout décodage
pub const MAX_HEADER_BYTES: usize = 64 * 1024;         // DOS + NT + table des sections
pub const MAX_RSRC_BYTES: u32 = 16 * 1024 * 1024;      // section de ressources lue d'un bloc
pub const MAX_GROUP_BYTES: u32 = 6 + 14 * 256;
pub const MAX_IMAGE_BYTES: u32 = 1024 * 1024;          // un RT_ICON
pub const MAX_CANDIDATES: usize = 3;                   // images essayées au plus
pub const MAX_ENTRIES_SCANNED: usize = 4096;           // entrées de tables parcourues au total
pub const MAX_PNG_BYTES: usize = 16 * 1024;            // = CHECK de V10
pub const ICON_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IconError { Io, NotPe, NoResource, TooLarge, NoIcon, BadImage }
pub(crate) struct GroupEntry { pub side_w: u32, pub side_h: u32, pub bit_count: u16, pub id: u16 }
pub(crate) enum ImageKind { Png, Dib { bit_count: u16 } }

pub(crate) fn extract_png<R: Read + Seek>(file: &mut R, file_len: u64) -> Result<Vec<u8>, IconError>;
pub(crate) fn choose_candidates(entries: &[GroupEntry]) -> Vec<u16>;                 // pur
pub(crate) fn check_dimensions(image: &[u8]) -> Result<(u32, ImageKind), IconError>; // pur
pub(crate) fn downscale(rgba: &[u8], side: u32, target: u32) -> Vec<u8>;            // pur
pub(crate) fn encode_png(rgba: Vec<u8>, side: u32, max_bytes: usize) -> Result<Vec<u8>, IconError>;

pub trait IconExtractor: Send + Sync { fn extract(&self, exe: &Path) -> Option<Vec<u8>>; }
pub struct PeIconExtractor; // File::open(exe), metadata().len(), extract_png ; Err → None
```

`extract_png`, dans l'ordre (toute vérification ratée → l'erreur indiquée ; aucune allocation avant la vérification de sa taille) :
1. Lire `min(file_len, MAX_HEADER_BYTES)` octets au début du fichier (`take` + `read_to_end`).
2. `object::FileKind::parse(&head)` doit valoir `Pe32` ou `Pe64` ; `ImageDosHeader::parse`, `ImageNtHeaders32`/`64::parse(&head, &mut offset)`, table des sections lue dans `head` (en-têtes au-delà de 64 Kio : échec) → sinon `NotPe` (S11).
3. Répertoire `IMAGE_DIRECTORY_ENTRY_RESOURCE` absent, d'adresse ou de taille nulle → `NoResource`. `sections.pe_file_range_at(va)` → `(offset, available)` (absent → `NoResource`) ; `size = min(dir.size, available)` ; `size > MAX_RSRC_BYTES` → `TooLarge` ; `offset + size > file_len` (arithmétique `u64`) → `NoResource` ; puis `seek` et `read_exact` dans `vec![0; size]`.
4. `ResourceDirectory::new(&rsrc).root()`. Descente **fixe** de trois niveaux, sans récursion : racine → entrée `Id(14)` (`RT_GROUP_ICON`), qui doit être une table ; sa **première** entrée (S9), qui doit être une table ; la première langue, qui doit être une donnée (`ResourceDirectoryEntryData::Data`). Un nœud du mauvais genre → `NoIcon`. Compteur global d'entrées parcourues ≤ `MAX_ENTRIES_SCANNED` → sinon `NoIcon` (tables cycliques ou énormes).
5. Donnée : `rel = offset_to_data.checked_sub(va)` ; `rel + size ≤ rsrc.len()` ; `size ≤ MAX_GROUP_BYTES` (groupe) ou `MAX_IMAGE_BYTES` (image) → sinon `NoIcon`. On ne lit jamais hors de `rsrc`.
6. `GRPICONDIR` (F19) : réservé 0, type 1, nombre 1 à 256, longueur ≥ 6 + 14 × nombre → sinon `NoIcon`. Largeur et hauteur 0 → 256.
7. `choose_candidates` : écarter les entrées non carrées ; ordre : côtés ≥ 48 du plus petit au plus grand, puis côtés < 48 du plus grand au plus petit ; à côté égal, `bit_count` décroissant ; identifiants dédoublonnés ; les `MAX_CANDIDATES` premiers. Les dimensions du groupe ne sont qu'un indice : celles de l'image font foi (étape 8).
8. Pour chaque candidat : racine → `Id(3)` (`RT_ICON`) → entrée `Id(id)` → première langue → donnée (étape 5). `check_dimensions` : **PNG** si signature `89 50 4E 47 0D 0A 1A 0A`, puis `00 00 00 0D` `IHDR`, largeur et hauteur (u32 grand-boutiste) égales, de 1 à 256 ; **DIB** sinon : `biSize` = 40, `biWidth` de 1 à 256, `biHeight` = 2 × `biWidth`, `biPlanes` = 1, `biBitCount` ∈ {1, 4, 8, 24, 32}, `biCompression` = 0, et longueur ≥ 40 + palette (4 × 2^bits si bits ≤ 8) + lignes XOR + lignes du masque AND (lignes alignées sur 4 octets, arithmétique vérifiée `checked_*`). Échec → candidat suivant. Ce contrôle protège de l'allocation non bornée d'`ico` (F13).
9. Envelopper l'image dans un `.ico` en mémoire (en-tête 6 octets `0, 1, 1` + une entrée de 16 octets : côté de l'étape 8 avec 256 → 0, plans 1, bits, taille, décalage 22 + l'image) ; `ico::IconDir::read(Cursor)` puis `entries()[0].decode()` ; exiger `width == height == côté` et `rgba_data().len() == 4 × côté²` → sinon candidat suivant (une PNG 16 bits ou indexée, refusée par `ico`, passe aussi au suivant).
10. Image entièrement transparente (tous les alpha à 0) → candidat suivant. Côté > 48 → `downscale` à 48 : moyenne par zone à couverture fractionnaire, sur alpha prémultiplié, arrondi au plus proche, puis dé-prémultiplication. Côté ≤ 48 : gardé tel quel (le CSS l'agrandit).
11. `encode_png` : `ico::IconImage::from_rgba_data(côté, côté, rgba)` (longueur garantie par construction, donc pas de panique) puis `write_png` dans un `Vec` ; longueur > `max_bytes` ou signature absente → `BadImage`.
12. Premier candidat réussi → `Ok(png)` ; aucun → `NoIcon`.

`PeIconExtractor::extract` : ouvre le chemin canonique enregistré (lecture seule), applique `extract_png`, renvoie `None` sur toute erreur ; journal au niveau debug : genre d'`IconError` seulement, jamais le chemin ni d'octets. `mod.rs::icon_for(extractor, path)` = `tokio::time::timeout(ICON_TIMEOUT, tokio::task::spawn_blocking(move || extractor.extract(&path)))` : `Ok(Ok(v))` → `v` ; délai dépassé ou `JoinError` (panique, F18) → `None`. Mémoire transitoire au pire ≈ 16 Mio + 1 Mio + 256 Kio, une extraction à la fois (sous le verrou du consentement, A9) ; un fil bloqué après un délai dépassé finit seul (travail borné).

---

## 6. Commandes, DTO, erreurs

### 6.1 Commandes et DTO
| Commande | Entrée | Sortie |
|---|---|---|
| `app_launcher_list` | — | `AppLauncherDto[]` |
| `app_launcher_request` | `id: String` | `AppLauncherDto` |
| `app_launcher_reconfirm` | `id: String` | `AppLauncherDto` |
| `app_launcher_rename` | `id: String, label: String` | `AppLauncherDto` |
| `app_launcher_delete` | `id: String` | `()` |
| `app_launcher_launch` | `id: String` | `()` |

```rust
#[derive(Serialize)] #[serde(rename_all = "camelCase")]
pub struct AppLauncherDto {
    pub id: String, pub label: String,
    pub path: String,        // affichage seulement ; jamais renvoyé par le front
    pub file_name: String,
    pub status: AppStatus,   // "ready" | "changed" | "missing" | "unconfirmed" | "invalid"
    /// base64 standard avec remplissage (base64 0.22, `STANDARD`) de `icon_png`,
    /// ≤ 21 848 caractères ; None si NULL en base OU si le statut est `unconfirmed` (T7).
    pub icon_png: Option<String>,
    pub consented_at: String, pub created_at: String, pub updated_at: String,
}
```
Le Rust n'envoie que la valeur base64 : le préfixe `data:image/png;base64,` est ajouté par le front, constante écrite dans le code. Taille de réponse de `list` au pire ≈ 30 × 22 Ko.

### 6.2 Erreurs
`AppLauncherError`, sérialisée `{ "kind": <snake_case>, … }`, champs camelCase (comme `NetCommandError`) : `invalid_input { field }`, `not_found`, `limit_reached`, `already_exists { id }`, `cancelled`, `declined`, `dialog_busy { retryAfterMs }`, `window_hidden`, `unsupported_file { reason }` (`extension`, `network`, `path`, `link`, `not_a_file`, `empty`, `offline`), `missing`, `changed`, `unconfirmed`, `throttled { retryAfterMs }`, `elevation_required`, `launch_failed`, `busy`, `unavailable`, `storage`. Conversion depuis `DataError` comme `NetCommandError` ; `GateRefusal` → `dialog_busy` / `window_hidden`. L'échec d'icône n'est **pas** une erreur (`IconError` reste interne).

---

## 7. Capacités et gardes

- `default.json` : ajouter, après `allow-probe-run`, `allow-app-launcher-list`, `allow-app-launcher-request`, `allow-app-launcher-reconfirm`, `allow-app-launcher-rename`, `allow-app-launcher-delete`, `allow-app-launcher-launch` ; compléter la description : « The app_launcher_* commands manage the list of programs allowed to launch (app_launchers, Rust only) and launch one by id: no path, argument or directory ever comes from the front; adding or reconfirming a program opens a native file picker and a native consent dialog from Rust, then reads the program's embedded icon with bounded pure-Rust parsing and re-encodes it as a small PNG; programs are started with CreateProcessW (std::process), never through a shell, without arguments or elevation. » `build.rs` (`AppManifest::commands`), `lib.rs` (les **deux** `invoke_handler`, test `commands_are_registered_in_both_invoke_handlers` et liste de `build.rs` dans les tests de `lib.rs`), `.manage(apps::AppLauncherState::default())`.
- `capability_tests.rs` : liste exacte mise à jour ; nouveaux tests :
  - `app_launcher_commands_add_exactly_six_permissions` ;
  - `app_launcher_commands_take_no_path` : `parameter_names` sur chaque commande de `src/apps/mod.rs` (6 attendues) ; refus de `path`, `file`, `exe`, `program`, `args`, `arguments`, `cwd`, `dir`, `command`, `url`, `icon` ; aucun autre fichier de `src/apps/` ne déclare de commande ;
  - `process_spawn_only_in_launcher` : `process::Command`, `Command::new`, `CreateProcess`, `ShellExecute`, `runas` n'apparaissent (partie production) que dans `src/apps/launch.rs` ; `open_path` seulement dans `src/backup/commands.rs` ;
  - `launcher_passes_no_argument` : la partie production de `src/apps/launch.rs` ne contient ni `.arg(`, ni `.args(`, ni `raw_arg`, ni `.env(`, ni `cmd`, ni `powershell` ;
  - `app_launcher_sql_stays_in_apps_module` : `app_launchers` n'apparaît que sous `src/apps/` (tests de sauvegarde exemptés, comme `net_sql_stays_in_net_modules`) ;
  - `pe_and_icon_parsing_stay_in_icon_module` : `object::` et `ico::` n'apparaissent (toutes parties) que dans `src/apps/icon.rs` et `src/apps/icon_tests.rs` ;
  - la garde `unsafe_and_win32_bindings_are_confined_to_the_task_dialog` reste **inchangée** (aucun `unsafe` ni `windows_sys` ajouté).
- `Cargo.toml`, `[dependencies]` : `getrandom = "0.3"`, `object = { version = "0.41", default-features = false, features = ["read_core", "pe"] }`, `ico = "0.6"`, `base64 = "0.22"`. Aucun plugin, aucune feature windows-sys. Après `cargo update -p …` limité à ces crates : `Cargo.lock` ne gagne que `object` (vérifier par `git diff Cargo.lock` : toute autre crate nouvelle → **s'arrêter et rapporter**) ; `cargo audit` vert sans nouvel `ignore`.

---

## 8. Front, UI et i18n

### 8.1 Couche `data/` et service
- `data/app-launchers.ts` : types `AppLauncher` (dont `iconPng: string | null`), `AppLauncherStatus`, `APP_LAUNCHER_ERROR_KINDS`, classe `AppLauncherError` (`kind`, `reason?`, `existingId?`, `retryAfterMs?`), `translateAppLauncherError` (table fermée, `invalid args `` → `invalid_input`, tout le reste → `unknown`), `parseAppLauncher` par Valibot `v.strictObject` (modèle `core/probes/probe.schemas.ts`, F17 ; clé inconnue refusée) : `id` forme UUID, `label` 1..80, `path` ≤ 1024, `fileName` 1..260, `status` dans la liste, instants par `hasInstantShape`, **`iconPng` : `null` ou chaîne de 16 à 21 848 caractères, longueur multiple de 4, `^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$`** (`iVBORw0KGgo` = signature PNG en base64) ; échec → `corrupt_data`. Aucun import Tauri. Exporter `APP_ICON_SRC_PREFIX = 'data:image/png;base64,'` et `appIconSrc(item): string | null` (préfixe + `iconPng`, rien d'autre), seule façon de construire une source d'image.
- `data/repositories.ts` : `AppLauncherRepository { list(); request(); reconfirm(id); rename(id, label); remove(id) }` ; `request()` génère l'UUID (`randomUuid`).
- `data/tauri/tauri-app-launcher.repository.ts` ; `data/app-launchers.tokens.ts` : `APP_LAUNCHER_REPOSITORY`, `providedIn: 'root'`, **hors barrel** (comme `net.tokens.ts`) pour rester hors du bundle initial ; `data/app-launchers.ts` n'est pas non plus réexporté par `data/index.ts`. Hors Tauri : `unavailable`, aucun appel.
- `core/apps/app-launcher.service.ts` (+ `index.ts`) : `AppLauncher.launch(ctx, id)` → `assertWidgetPermission(ctx, 'launch-apps')`, `invoke('app_launcher_launch', { id })`, erreurs par `translateAppLauncherError`. Importé seulement par le widget (chunk paresseux).

### 8.2 Icône dans l'interface (commun à §8.3 et §8.4)
`<img [src]="src" alt="" aria-hidden="true" width="24" height="24" draggable="false" class="h-6 w-6 flex-none rounded-box object-contain" (error)="iconFailed(id)">` avec `src = appIconSrc(item)` ; `iconPng` nul ou `(error)` déclenché → pastille initiale de `shortcuts` (F9, mêmes classes). Le libellé suit en texte : l'image est décorative. Aucune bordure ni ombre ajoutée ; aucune couleur. Aucun `bypassSecurityTrust*`, aucun `innerHTML`, aucune autre liaison (`style`, `srcset`, `href`) alimentée par `iconPng` (S10).

### 8.3 Réglages › « Applications » (`features/settings/app-launcher-settings.component.ts`)
Carte Box (`id="apps"`, icône `pi pi-desktop`), après « Accès réseau ». Aide : « Homebase lance seulement les programmes (.exe) que vous avez choisis et autorisés ici, sans argument ni droits administrateur. Si vous choisissez un raccourci, Windows le remplace par le programme qu'il ouvre ; ses options ne sont pas reprises. » Bouton « Ajouter un programme… » (désactivé pendant l'appel). Lignes `box-row` : icône (§8.2) ; libellé ; chemin en `font-mono text-xs text-fg-muted` tronqué (complet en `title`) ; état (icône + texte, jamais la couleur seule) : Prêt, « A changé », « À confirmer », Introuvable, « Non pris en charge » ; « Autorisé le {date} » (`TimeDisplay`) ; actions « Renommer » (champ en ligne, Enregistrer/Annuler), « Vérifier et autoriser » (seulement `changed` / `unconfirmed`), « Retirer » (confirmation dans l'interface). Limite atteinte : bouton désactivé et texte « 30 programmes au plus ».

### 8.4 Widget `apps` (`widgets/apps/`)
- `apps.config.ts` : `{ appIds: string[] }` (chaîne 1..64, 50 au plus avant dédoublonnage, premier gagne, 30 après) ; version 1 ; défaut `[]`. `apps.definition.ts` : type `apps`, `titleKey: 'widgets.apps.title'`, icône `pi pi-th-large`, tailles comme `shortcuts`, `permissions: ['launch-apps']`. Enregistré dans `widgets.providers.ts`.
- Corps : lignes comme `shortcuts` (icône §8.2 ou pastille initiale, libellé, état si non prêt), ordre de `appIds`, identifiants absents ignorés. Clic sur une ligne prête → `AppLauncher.launch` ; succès → zone `role="status"` « {label} : lancement demandé » (2 s). Ligne `changed` / `unconfirmed` → bouton « Vérifier et autoriser » (`reconfirm`) puis rechargement ; `missing` / `invalid` → texte et lien interne vers `/settings#apps`.
- Panneau (pattern « Panneau dans une carte ») : cases à cocher sur les applications de `list()` (cocher ajoute à la fin, décocher retire), enregistrement au fil de l'eau par `updateConfig`. Aucune liste consentie → état vide « Aucun programme autorisé » + lien Réglages ; aucune choisie → « Aucun programme choisi » + « Choisir ».

### 8.5 Messages FR (clé i18n par erreur, `fr.json`)
`cancelled` : rien d'affiché. `declined` : « Ajout annulé. » `dialog_busy` : « Une fenêtre de confirmation est déjà ouverte ou vient d'être refusée. Réessayez dans {s} s. » `window_hidden` : « Affichez la fenêtre de Homebase pour lancer un programme. » `unsupported_file` : `extension` « Seuls les programmes .exe sont acceptés. » ; `network` « Les programmes situés sur un lecteur réseau ne sont pas acceptés. » ; `link` « Ce fichier est un lien ou un alias (applications du Microsoft Store) : choisissez le programme lui-même. » ; `offline` « Ce fichier n'est pas présent sur le disque (fichier à la demande). » ; `path`, `not_a_file`, `empty` « Ce fichier ne peut pas être utilisé. » `already_exists` : « Ce programme est déjà dans la liste. » `limit_reached` : « 30 programmes au plus. » `missing` : « Programme introuvable : il a peut-être été désinstallé ou déplacé. » `changed` : « Ce programme a changé depuis votre accord. » `unconfirmed` : « Accord à confirmer sur ce PC. » `throttled` : « Lancement déjà demandé, patientez un instant. » `elevation_required` : « Ce programme demande les droits administrateur ; Homebase ne lance pas de programme en administrateur. » `launch_failed` : « Windows n'a pas pu lancer ce programme. » `unavailable` : « Disponible seulement dans l'application Homebase. » Aucun message pour l'icône (son absence n'est pas une erreur).

---

## 9. Lots

- **AL1** (Rust, sans commande) : V10 et ses enregistrements (§4, colonne `icon_png` comprise), `path_policy.rs`, `inspect.rs`, **`icon.rs` + `icon_tests.rs` (porte l'essentiel du travail d'icône)**, `consent_text.rs`, `throttle.rs`, `token.rs`, `store.rs`, `error.rs`, refactor `ConsentGate::begin` + `is_focused` ; dépendances `getrandom`, `object`, `ico` (§7) ; tests unitaires (§10.1 CA-AL-1 à CA-AL-4, CA-AL-6, CA-AL-7, CA-AL-15). `icon.rs` peut faire l'objet d'un commit séparé dans le lot.
- **AL2** (Rust) : `picker.rs`, `launch.rs`, `mod.rs` (commandes, état géré, `icon_for`, DTO avec `iconPng`, dépendance `base64`), enregistrements `lib.rs`/`build.rs`, `default.json`, gardes (§7), `apps/tests.rs` (CA-AL-5, CA-AL-8, CA-AL-9, CA-AL-16).
- **AL3** (front) : §8.1, §8.2, §8.3, i18n, specs Vitest.
- **AL4** (front) : §8.4 (avec §8.2), specs Vitest.

---

## 10. Critères d'acceptation

### 10.1 Rust
- **CA-AL-1** Vecteurs de `path_policy` : acceptés `C:\Program Files\X\x.exe`, `d:\a\X.EXE` ; refusés avec la raison attendue `\\srv\s\x.exe`, `//srv/s/x.exe` (`network`, sans appel disque), `\\?\UNC\srv\s\x.exe` (`network`), `\\?\Volume{…}\x.exe`, `\\.\pipe\x` (`path`), `x.exe`, `C:x.exe`, `C:\a\x.exe:flux`, `C:\a.\x.exe`, `C:\a \x.exe`, chemin avec U+202E ou U+0007, 1025 unités (`path`), et `.bat .cmd .ps1 .vbs .js .hta .msi .scr .com .pif .cpl .lnk .url .jar` (`extension`). `strip_canonical("\\?\C:\a\x.exe") == "C:\a\x.exe"`.
- **CA-AL-2** `check_attributes` : chaque attribut de §5.2 donne sa raison ; 0 octet → `empty`. `is_from_internet` : `ZoneId=3`, ` zoneid = 4 ` vrais ; `ZoneId=2`, vide, texte quelconque faux. `default_label` : troncature à 80 unités sans couper un caractère, vide → « Application ».
- **CA-AL-3** Textes : contiennent le chemin complet, la taille formatée, « sans argument », jamais le libellé ; ligne Provenance seulement si `from_internet` ; aucun NUL (refus par `task_dialog::config::wide` sinon).
- **CA-AL-4** Anti-rafale (instants fabriqués) : 2ᵉ lancement de la même application à 999 ms → `throttled` avec `retryAfterMs` = 1 ; à 1000 ms → permis ; 6ᵉ lancement en 10 s (applications distinctes) → `throttled` jusqu'à la sortie du plus ancien.
- **CA-AL-5** Commandes avec faux : limite avant sélecteur ; fenêtre cachée → aucun sélecteur ; sélecteur annulé → `cancelled` puis `dialog_busy` pendant 10 s ; `unsupported_file` et `already_exists` → aucun dialogue de consentement ; refus → `declined` et rien en base ; faits changés entre dialogue et insertion → `changed` ; consentement accepté → ligne avec le jeton courant. `launch` : `unconfirmed` (jeton différent), `missing`, `changed` (taille, date, ou chemin canonique), fenêtre non active → `window_hidden` ; erreurs du faux `Spawner` : OS 2 → `missing`, 740 → `elevation_required`, 5 → `launch_failed` ; le faux `Spawner` reçoit exactement (chemin enregistré, dossier parent).
- **CA-AL-6** Store et migration : doublon de chemin, limite 30 en transaction, renommage, suppression idempotente ; insertions SQL brutes violant chaque `CHECK` de V10 refusées, dont `icon_png` texte (STRICT), BLOB de 56 et de 16 385 octets, BLOB sans signature PNG ; `icon_png` NULL et PNG de 16 384 octets acceptés ; `expected_schema_of_version_10…` vert ; `supported_schema_version() == 10`.
- **CA-AL-7** Jeton : création, relecture identique, contenu invalide remplacé, dossier en lecture seule → `storage`.
- **CA-AL-8** Sérialisation exacte de `AppLauncherError` (ex. `{"kind":"unsupported_file","reason":"network"}`, `{"kind":"throttled","retryAfterMs":1000}`) et du DTO (`"iconPng":null`, `"iconPng":"iVBORw0KGgo…"`).
- **CA-AL-9** Gardes §7 vertes ; tests existants de `consent.rs` et `task_dialog.rs` inchangés et verts.
- **CA-AL-15** Icône (`icon_tests.rs`), sur des PE **synthétiques** construits en mémoire par `TestPe` (en-têtes DOS/PE32 et PE32+, une section `.rsrc`, répertoire de ressources) puis écrits dans un `tempfile` `.exe` pour `PeIconExtractor`. Aucun binaire n'est versionné. Chaque sortie `Ok` est relue par `ico` : PNG valide, carré, côté ≤ 48, ≤ 16 384 octets.
  - Sans icône : PE sans répertoire de ressources → `NoResource` ; ressources sans `RT_GROUP_ICON` (seulement `RT_VERSION`) → `NoIcon` ; fichier texte renommé `.exe`, `MZ` seul, en-tête NT au-delà de 64 Kio → `NotPe` ; fichier vide → `NotPe`.
  - **PNG intégré** : groupe d'une image PNG 256 × 256 (dégradé) → PNG 48 × 48 ; PE32 et PE32+ donnent le même résultat.
  - **BMP** : DIB 32 bits 32 × 32 avec alpha → 32 × 32 aux pixels identiques ; DIB 8 bits à palette 16 × 16 et DIB 1 bit avec masque AND → décodés (pixels masqués transparents) ; DIB 24 bits 48 × 48 → 48 × 48 sans rééchantillonnage.
  - Choix : groupe {16, 32, 48, 256} → l'image 48 est prise (sortie identique à ses pixels) ; groupe {16, 32} → 32 ; entrée non carrée seule → `NoIcon` ; premier candidat corrompu et deuxième valide → deuxième ; quatre candidats corrompus → `NoIcon` (trois essais au plus).
  - **Ressources forgées ou trop grandes → repli** (chaque cas rend `Err` en moins de 100 ms et sans allocation > 17 Mio, vérifié en lisant au plus la taille du fichier de test) : taille du répertoire de ressources de 1 Gio → `TooLarge` ; plage de la section hors fichier → `NoResource` ; donnée `RT_ICON` d'1 Mio + 1 octet → candidat ignoré ; donnée dont l'adresse sort de `.rsrc` → ignorée ; `IHDR` 65 535 × 65 535 → ignorée **avant** décodage ; DIB `biWidth` 100 000, `biHeight` ≠ 2 × `biWidth`, `biBitCount` 16, `biCompression` ≠ 0, DIB tronqué → ignorés ; PNG tronqué ou au CRC faux → ignoré ; `GRPICONDIR` de nombre 0, ou 65 535 avec données courtes → `NoIcon` ; `RT_ICON` cité par le groupe mais absent → ignoré ; table de ressources qui pointe sur elle-même (cycle) et table de 10 000 entrées → `NoIcon` sans boucle ; image entièrement transparente → ignorée.
  - Pur : `downscale` d'une image unie reste unie ; 96 → 48 = moyenne exacte de chaque bloc 2 × 2 ; pixel rouge transparent à côté d'un pixel bleu opaque → bleu sans frange sombre ; `encode_png` avec `max_bytes` = 100 sur une image 48 × 48 bruitée → `BadImage`.
  - `real_system_executables_never_fail_badly` (`cfg(windows)`) : sur les 100 premiers `.exe` de `C:\Windows\System32` (ignoré si le dossier est absent), chaque appel rend `None` ou un PNG valide ≤ 48 px, en moins de 2 s chacun, sans panique. Le nombre d'icônes trouvées est affiché (`println!`), pas exigé (S8).
- **CA-AL-16** Commandes et icône (faux `IconExtractor`) : ajout accepté → `icon_png` en base = octets du faux, DTO `iconPng` = leur base64 ; faux qui rend `None` → ligne insérée avec `icon_png` NULL, commande réussie ; faux qui bloque (canal jamais libéré, horloge Tokio en pause) → ligne insérée avec NULL après `ICON_TIMEOUT`, commande réussie ; faux qui panique → NULL, commande réussie ; l'extracteur n'est **jamais** appelé sur annulation, refus, `unsupported_file`, `already_exists`, `changed` ; reconfirmation acceptée → `icon_png` remplacé, et mis à NULL si le faux rend `None` ; reconfirmation d'une ligne `ready` → aucun appel ; `list` : `iconPng` présent pour `ready`, `changed`, `missing`, et `null` pour `unconfirmed` même si `icon_png` est rempli en base.

### 10.2 Front
- **CA-AL-10** `translateAppLauncherError` : chaque `kind` connu, `reason` inconnue → `path`, `kind` inconnu → `unknown` ; `parseAppLauncher` refuse un statut ou un identifiant hors forme, une clé inconnue (`corrupt_data`) ; `iconPng` refusé (→ `corrupt_data`) pour : `'javascript:alert(1)'`, `'data:image/png;base64,iVBORw0KGgo…'` (préfixe déjà présent), base64 d'un GIF (`R0lGOD…`), d'un SVG (`PHN2Zy…`), chaîne avec espace, `"`, `<`, `:` ou saut de ligne, longueur non multiple de 4, 21 852 caractères ; accepté : `null` et le PNG 1 × 1 de référence. `appIconSrc` rend exactement `'data:image/png;base64,' + iconPng`, ou `null`.
- **CA-AL-11** `AppLauncher.launch` refuse un contexte sans `launch-apps` et appelle `invoke` avec exactement `{ id }`.
- **CA-AL-12** Réglages : bouton désactivé pendant `request` ; chaque erreur affiche sa clé ; « Vérifier et autoriser » seulement pour `changed`/`unconfirmed` ; retrait après confirmation ; hors Tauri : section `unavailable`, aucun appel ; ligne avec `iconPng` → `<img>` dont l'attribut `src` rendu vaut `data:image/png;base64,iVBOR…` (S10), `alt=""` ; `iconPng` null → pastille initiale ; événement `error` sur l'image → pastille initiale.
- **CA-AL-13** Widget : config dédoublonnée et bornée ; états vides ; ids absents ignorés ; clic → service avec le contexte du widget ; `throttled` et `window_hidden` affichés ; panneau : cocher/décocher met à jour `appIds` ; icône et repli comme CA-AL-12 (S10 vérifiée sur le `src` rendu).
- **CA-AL-14** Aucun `innerHTML`, couleurs par classes sémantiques seulement (`npm run lint`), dépôt et service hors du bundle initial (garde de CI du bundle verte, quel que soit son seuil) ; aucun `bypassSecurityTrust` sous `apps/web/src` (spec Vitest qui lit les sources, modèle `data/front-sql-guard.spec.ts`).

### 10.3 Commandes (depuis `F:/`, lettre majuscule)
`npm run rust:fmt:check`, `npm run rust:lint`, `npm run rust:test`, `npm run format:check`, `npm run lint`, `npm run test`, puis `npm run web:build`. CI : `cargo audit` vert sans `ignore` ajouté.

---

## 11. Vérifications manuelles (Marius, `npm run dev` puis exe de release)
- **M-AL-1** Ajouter `C:\Windows\System32\notepad.exe` : le dialogue montre le chemin, la taille, la date ; **Entrée** → refus ; nouvel essai immédiat → message « réessayez dans … s » ; après 10 s, « Autoriser » → ligne « Prêt ».
- **M-AL-2** Dans le sélecteur, taper le nom d'un `.bat` → refus « Seuls les programmes .exe », sans dialogue de consentement.
- **M-AL-3** Choisir un raccourci du menu Démarrer (`%APPDATA%\Microsoft\Windows\Start Menu\Programs`) → le dialogue montre l'exécutable cible (S1).
- **M-AL-4** Taper `\\192.168.0.253\x\y.exe` → refus « lecteur réseau ».
- **M-AL-5** (si un lecteur mappé existe) programme sur `Z:` → refus réseau (S2).
- **M-AL-6** Copier `notepad.exe` vers `C:\Temp\hb\app.exe`, l'ajouter, puis l'écraser par une copie de `mspaint.exe` ou `calc.exe` : le widget affiche « A changé », le lancement est refusé, « Vérifier et autoriser » montre Avant/Maintenant ; Autoriser → lancement.
- **M-AL-7** Lancer depuis le widget, puis « Quitter » Homebase depuis la zone de notification : le programme reste ouvert (S6).
- **M-AL-8** Double-clic rapide sur une ligne → une seule instance.
- **M-AL-9** Ajouter `C:\Windows\regedit.exe` puis lancer → « demande les droits administrateur », aucune invite UAC (S3).
- **M-AL-10** Restaurer une sauvegarde interne → applications « Prêt », icônes présentes. Homebase fermé, supprimer `app-launchers.id` → au redémarrage « À confirmer » et pastilles initiales ; « Vérifier et autoriser » rétablit l'état et l'icône.
- **M-AL-11** Outils de dev (build debug), fenêtre cachée dans la zone de notification par un `setTimeout` : `invoke('app_launcher_launch', { id })` → `window_hidden` ; idem fenêtre visible mais une autre application active.
- **M-AL-12** Ajouter et lancer `C:\Windows\System32\cmd.exe` : console interactive (S4).
- **M-AL-13** Choisir `%LOCALAPPDATA%\Microsoft\WindowsApps\wt.exe` (alias) → refus « lien ou alias » (S5).
- **M-AL-14** Un `.exe` portable téléchargé avec le navigateur → ligne « Provenance : téléchargé depuis Internet » (S7).
- **M-AL-15** Ajouter trois programmes tiers installés (par exemple navigateur, VS Code, Steam ou Discord) : l'icône apparaît dans Réglages et dans le widget dès « Autoriser » (moins d'une seconde), nette à l'échelle d'affichage de l'écran, en thème clair et sombre ; c'est la même icône que dans l'Explorateur (S9). Noter lesquels des programmes de Windows de M-AL-1, M-AL-9 et M-AL-12 ont leur icône ou la pastille (S8, les deux sont acceptables).
- **M-AL-16** Après l'écrasement de M-AL-6 et la reconfirmation, l'icône est celle du nouveau programme (ou la pastille s'il n'en a pas dans son fichier), jamais l'ancienne.

---

## 12. Cas limites
Changement d'heure ou horloge reculée : anti-rafale sur horloge monotone, pause après refus déjà robuste (F2), dates de fichier en FILETIME UTC, délai d'icône sur l'horloge de Tokio (monotone). Doublons : chemin unique, double-clic (anti-rafale), double « Ajouter » (verrou, bouton désactivé). Suppression pendant un dialogue de reconfirmation ou pendant l'extraction : `not_found` à la transaction. Application retirée mais citée par un widget : identifiant ignoré à l'affichage, nettoyé au prochain enregistrement du panneau. Restauration armée : écritures `unavailable`, lancement permis. Désinstallation, quarantaine antivirus : `missing`. Blocage par stratégie (AppLocker, WDAC, SmartScreen d'entreprise) : `launch_failed`. Hors ligne : sans objet (aucun réseau). Import JSON sur un autre PC : identifiants sans ligne, widget vide.
Icônes : extraction plus lente que 2 s (clé USB lente, antivirus qui analyse un gros exécutable) ou fichier verrouillé en lecture → pastille ; pas de nouvel essai automatique (retirer puis rajouter le programme pour réessayer) ; programme mis à jour (`changed`) → l'ancienne icône reste affichée jusqu'à la reconfirmation, qui la remplace ; programme sans icône dans son fichier (S8) → pastille ; icône pensée pour un fond clair peu lisible en thème sombre → acceptée (comme dans l'Explorateur) ; écran à 100, 150 ou 200 % → 48 px suffisent pour 24 px CSS ; icône plus petite que 48 px → agrandie par le navigateur, légèrement floue.

---

## 13. Risques
| # | Risque | Traitement |
|---|---|---|
| R1 | Fatigue du consentement après chaque mise à jour en place (A4 b) | Texte « probablement une mise à jour » ; repli possible vers A4 a si Marius le juge pénible |
| R2 | Programmes à dossier versionné (Discord) « Introuvables » après mise à jour ; programmes du Store non pris en charge | Limites assumées v1 ; v2 : arguments de `.lnk` (A5, A6), `shell:AppsFolder` |
| R3 | Handles héritables de Homebase transmis à l'enfant (`bInheritHandles = TRUE`, F5) | std crée ses handles non héritables ; risque faible ; réévaluer quand `inherit_handles` sera stable |
| R4 | Fenêtre de remplacement entre la vérification et `CreateProcessW` | Hors modèle (exige un logiciel local malveillant) |
| R5 | Résiduel XSS : lancer, renommer, retirer des programmes autorisés, ouvrir des dialogues refusables | Fenêtre active exigée, anti-rafale, dialogues limités ; noté dans SECURITY-NOTES |
| R6 | S1 fausse (le sélecteur renverrait le `.lnk`) | Sans danger (refus `extension`) ; seule l'aide de Réglages devient fausse : s'arrêter et rapporter |
| R7 | Clé USB : programme d'une autre clé à la même lettre | Empreinte (taille, date) ; risque résiduel accepté (A14) |
| R8 | Défaut dans `object`, `ico`, `png` ou `fdeflate` (dont le code `unsafe` interne) déclenché par un exécutable forgé | Analyse seulement après l'accord d'exécuter ce même fichier (T9) ; bornes vérifiées par nos soins avant chaque appel ; délai et panique → pastille ; `cargo audit` en CI ; versions suivies comme les autres dépendances |
| R9 | Programmes de Windows sans icône dans leur fichier (S8) : pastille au lieu de l'icône | Assumé v1 ; v2 possible : lire `C:\Windows\SystemResources\<nom>.mun` avec le même analyseur (chemin dérivé du chemin canonique, jamais du front) |
| R10 | Pic mémoire transitoire de ~17 Mio par extraction | Une extraction à la fois (verrou A9), libérée aussitôt ; section > 16 Mio → pastille |
| R11 | Icône trompeuse (un programme imite l'icône d'un autre) | Même risque que dans l'Explorateur ; le dialogue natif ne montre que le chemin (T4) ; Réglages montrent le chemin à côté de l'icône |

---

## 14. Amendements proposés (à appliquer avec les lots, pas par cette spec)
- `docs/PLAN.md` l. 15 : remplacer « via un plugin d'ouverture/lancement restreint à une liste autorisée » par « via des commandes Rust (`app_launcher_*`) : programmes `.exe` choisis dans un sélecteur natif et autorisés par un dialogue natif, lancés sans shell ni argument, icône lue dans l'exécutable et réencodée en PNG par le Rust (spec app-launchers) ». §5 « Raccourcis » : « liens URL (widget Raccourcis) et applications locales (widget Applications) ». §6 : préciser qu'aucun plugin de lancement n'est utilisé ; ajouter `object` et `ico` aux dépendances Rust.
- `docs/adr/001-widget-contract.md` §3.8, ligne `launch-apps` : *Amendement (spec app-launchers)* : service `core/apps` `AppLauncher.launch(ctx, id)` ; commande `app_launcher_launch(id)` (au lieu de `launch_app(appId)`) ; liste dans la table Rust `app_launchers`, gérée par `app_launcher_*` depuis Réglages avec sélecteur et consentement natifs ; `std::process` (CreateProcessW), aucun plugin, aucune permission `shell:`/`process:`.
- `docs/adr/002-data-layer.md` : ajouter `app_launchers` (V10, dont `icon_png`, PNG réencodé ≤ 16 Kio) aux tables Rust seules.
- `docs/SECURITY-NOTES.md` : section « Lancement d'applications » reprenant §0, §2 (T1 à T9), le résiduel R5 et R8 (analyse d'icône : après l'accord, bornée, décodée puis réencodée, seul PNG produit par Homebase dans la WebView).
- `docs/DESIGN.md` §3 : pattern « Ligne d'application » : icône de l'application 24 px (`h-6 w-6 rounded-box object-contain`, sans bordure) ou, à défaut, pastille initiale ; état icône + texte.
- `docs/ROADMAP.md` phase 3 : remplacer la ligne « (O→S) Raccourcis vers applications locales » par la spec (O) et les lots AL1 à AL4 (S), et une ligne « Vérifications manuelles M-AL-1 à M-AL-16 (Marius) ». Ne pas toucher à la ligne « Bundle ».
