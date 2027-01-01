# Mini-spec : confirmation Windows avant toute restauration (R1)

- **Statut** : acceptée (DM1 = a, DM2 = a, validées par Marius le 2026-12-29)
- **Date** : 2026-12-29
- **Auteur** : architect (Opus)
- **Tâche** : `docs/ROADMAP.md`, phase 3, « Suivis de la revue, Rust : confirmation native (`TaskDialogIndirect`, « Annuler » par défaut) avant toute restauration (R1) ». Décision de Marius : R1 = a (2026-12-29).
- **Liens** : `docs/specs/backup-restore.md` (D6, D10, §4.8, §4.10, §4.11, §4.13, §4.15, §4.16, §6) ; `docs/specs/http-client.md` (§5.3 à §5.5, N19) ; `docs/specs/app-launchers.md` (A9, A11, T2, T4, §5.4) ; `docs/SECURITY-NOTES.md` ; ADR-003 (le Rust ne lit jamais le fuseau de Windows).
- **Destinataire** : `implementer` (Sonnet), en **deux lots** (§10) : RN1 (Rust), puis RN2 (front). Les deux lots partent dans **la même PR** : RN1 change la signature de `backup_restore`, et le front actuel ne fonctionne plus sans RN2.
- **Hors de ce fichier** (fait par le coordinateur) : amendements des autres documents (§9), case de la ROADMAP.
- **Hors périmètre** : confirmation native de `config_import_apply` (piste de phase 6 maintenue) ; protection des réserves de sauvegarde contre une rotation forcée ; sceau des cibles réseau (§1, constat C3).

Cette spec tient aussi lieu d'ADR : contexte, options, décisions, conséquences et risques.

> Règle : ne pas improviser. Si une supposition (§2.2) se révèle fausse, ou si un critère ne peut pas être tenu sans s'écarter de cette spec, **s'arrêter et rapporter**.

---

## 0. En bref

1. **Les deux chemins** (`internal` et `external`) affichent une fenêtre Windows de confirmation, ouverte par le Rust. Le sélecteur de fichier du chemin externe ne vaut pas accord de restauration (D1).
2. **Ordre** : verrou de sauvegarde, contrôles de la source, verrou de dialogue (`ConsentGate::begin`) et fenêtre **active**, **validation complète** dans `restore-staging.tmp\`, fenêtre Windows, puis seulement la sauvegarde `pre-restore`, le dépôt `restore-pending\` et le redémarrage (D2). Refus : la préparation est supprimée, rien d'autre n'a été écrit.
3. **Dialogue** : le `TaskDialogIndirect` existant (`task_dialog.rs`, inchangé), « Annuler » par défaut ; Entrée, Échap, la croix et tout échec refusent. Texte construit par une fonction pure à partir du **manifeste validé** et du fuseau IANA transmis par le front et validé par `parse_time_zone`. Aucun chemin, aucun texte venu du front (D3, D4).
4. **Pause** : un refus déclenche les 10 s du `ConsentGate` partagé avec l'accès réseau et le lancement d'applications (D4).
5. **Erreurs** : quatre variantes ajoutées à `BackupError` : `declined`, `dialog_busy { retryAfterMs }`, `window_hidden`, `invalid_time_zone` (D5).
6. **Front** : `backup_restore` reçoit en plus `timeZone`. Recommandé : la case à cocher disparaît, la fenêtre Homebase reste comme résumé et suivi (Décision pour Marius DM1).

---

## 1. Contexte

Constat de la revue de fin de phase 3 (2026-12-29), revérifié dans le code :

- `backup_restore` (`apps/desktop/src-tauri/src/backup/commands.rs` l. 76-115) prend le verrou, prépare la restauration (`stage_restore` ou `stage_restore_external`), pose `restart_pending`, puis appelle `app.request_restart()`. **Aucun dialogue natif.** La seule confirmation est la case à cocher du dialogue PrimeNG (`backup-settings.component.ts` l. 239-249), qu'un script contourne en appelant `invoke('backup_restore', …)` directement.
- Un front compromis (XSS) peut donc restaurer l'archive quotidienne de la veille :
  - **perte de données** : tout ce qui a été écrit depuis disparaît (une `pre-restore` est prise, mais un script peut la faire tourner hors de la réserve de sécurité : SECURITY-NOTES, (e)) ;
  - **exécution de code** : les lignes `app_launchers` scellées par la clé de **cette** installation reviennent « prêtes » (A11 : « Restaurer une sauvegarde de cette installation ne demande rien »). Un programme que Marius avait retiré redevient lançable sans aucun dialogue ;
  - **réseau** : les `net_targets` reviennent aussi. Une cible retirée est de nouveau sondée ou lue.

Constats annexes (surprises relevées dans le code) :

| # | Constat | Source |
|---|---|---|
| C1 | `ConsentGate::begin` exige une fenêtre visible et non réduite, **pas active**. Seul `app_launcher_launch` vérifie `is_focused`. | `net/targets/consent.rs` l. 97-118 ; `apps/mod.rs` l. 489 |
| C2 | Les libellés des boutons du dialogue sont codés en dur (« Autoriser », « Annuler ») dans le seul module `unsafe` du crate. `ConsentPrompt::ask` ne reçoit que `(title, body)`. | `net/targets/task_dialog.rs` l. 47-48 ; `consent.rs` l. 27-29 |
| C3 | Les `net_targets` n'ont **aucun sceau** (aucun `mac`, `seal` ni `hmac` sous `src/net`). SECURITY-NOTES l. 70 parle à tort de « cibles réseau scellées sous la même clé d'installation ». Conséquence : une archive **externe** (même d'une autre installation, ou fabriquée) ramène ses cibles comme consenties. C'est le risque R6 accepté de http-client (« cibles restaurées depuis une archive choisie par Marius »). La confirmation native de cette spec devient la preuve que Marius a bien choisi de restaurer cette archive. | `src/net/**` ; SECURITY-NOTES l. 66-70 |
| C4 | `BackupError` n'a pas `rename_all_fields = "camelCase"`. Ses champs actuels (`problem`, `archive`, `supported`, `code`) ne comportent qu'un mot, mais `retry_after_ms` en a besoin. | `backup/error.rs` l. 4-6 |
| C5 | Chemin externe : après un choix légitime, le front connaît le `token`, et un script peut appeler `backup_restore { external, token }` sans passer par la case à cocher. Le jeton protège contre le remplacement du fichier, pas contre l'absence d'accord. | `restore.rs` l. 288-317 |
| C6 | Le DTO du §4.11 de backup-restore montre encore `External` sans `token`. Seul l'amendement B3 du §4.10 le mentionne (dérive de doc). | `backup-restore.md` l. 529 |

---

## 2. Faits et suppositions

### 2.1 Vérifiés (dépôt, 2026-12-29)

| # | Fait | Source |
|---|---|---|
| V1 | `task_dialog::show` : « Annuler » (id 1002) est le bouton par défaut, `TDF_ALLOW_DIALOG_CANCELLATION`, aucun rappel. Consentement seulement si `hr == S_OK && pressed == ID_ALLOW` ; un texte qui contient NUL est refusé | `task_dialog.rs` |
| V2 | `NativePrompt::ask` affiche le dialogue sur le fil principal (`run_on_main_thread`), modal pour `main`. Fenêtre absente, HWND indisponible, panique, échec d'envoi ou canal fermé valent refus. Il est remplacé par un bouchon `false` sous `cfg(test)` | `consent.rs` l. 327-428 |
| V3 | `ConsentGate::begin` : `try_lock`, puis la pause de 10 s après un refus (avec un recul d'horloge géré), puis `can_host_dialog()`. `DialogSession::record_refusal` démarre la pause. Ces éléments sont `pub(crate)`, déjà utilisés par `apps` | `consent.rs` l. 65-140 |
| V4 | `ConsentGate` est un état géré (`lib.rs` l. 261), partagé par l'accès réseau et les lanceurs | `lib.rs` |
| V5 | Les dialogues des lanceurs reçoivent `timeZone` du front (`UserTimeZone.id()`), le valident par `parse_time_zone`, et affichent `JJ/MM/AAAA HH:MM` via `zone.to_datetime` | `apps/mod.rs` l. 338, `consent_text.rs` l. 41-57, `app-launcher-settings.component.ts` l. 397 |
| V6 | `parse_time_zone` : 1 à 64 caractères, forme stricte qui commence par une lettre (aucun décalage fixe), `Etc/Unknown` refusé, puis tzdb intégrée | `time/formats.rs` l. 164-177 |
| V7 | `extract_validated(archive, dest)` renvoie le `Manifest` validé et supprime `dest` en cas d'échec. `Manifest` contient `kind`, `created_at` (instant validé), `app_version` (`[A-Za-z0-9.+-]{1,64}`, `app_version_ok`), `includes_images` et `image_count()` | `backup/validate.rs`, `archive.rs` l. 251-256, `external.rs` l. 37-48 |
| V8 | `stage_restore` enchaîne : suppression de `restore-staging.tmp\`, `extract_validated`, `create_backup(PreRestore)` (avec repli en copie brute), publication `restore-staging.tmp` → `restore-pending`. `stage_restore_external` contrôle avant cela la présence de `picked.zip` (`not_found`) et son SHA-256 (`token_mismatch`) | `restore.rs` l. 221-317 |
| V9 | `startup_sequence`, étape 1 : `restore-staging.tmp\` et `backups\.incoming\` sont supprimés à chaque démarrage | `backup-restore.md` §4.8 |
| V10 | Le front envoie `{ source }` ; `rustErrorSchema` (valibot) convertit toute variante inconnue en `unknown` | `backup.service.ts` l. 22-36, 170-176 |
| V11 | `FixedClock::advance(&self, …)` existe (horloge de test mutable) | `time/clock.rs` l. 34 |

### 2.2 Supposés (à vérifier en RN1 ; si faux : s'arrêter et rapporter)

| # | Supposition | Vérification |
|---|---|---|
| S1 | `jiff::tz::TimeZone::iana_name()` renvoie le nom canonique (`Europe/Paris`) d'une zone obtenue par `TimeZone::get` | test RN1 (`the_date_line_shows_the_zone`). Si `None` : afficher la chaîne validée reçue |
| S2 | Lire l'état de la fenêtre (`is_visible`, `is_minimized`, `is_focused`) depuis la tâche async de la commande est sans risque, comme dans `apps::request` | M-RN-5 |

---

## 3. Options et décisions

### D1. Chemins couverts : interne **et** externe

| Option | Pour | Contre |
|---|---|---|
| A. Interne seulement | Le sélecteur natif du chemin externe est déjà un geste de Marius qu'un script ne peut pas simuler | Choisir un fichier, c'est consentir à le **lire**, pas à **remplacer** les données. Un script peut appeler `backup_pick_external` (un sélecteur surgit) puis restaurer sans accord (C5). Une archive externe ramène des cibles réseau sans sceau (C3). Deux règles différentes à tester et à expliquer |
| **B. Les deux** | Une règle unique, « toute restauration = fenêtre Windows » ; couvre C3 et C5 ; un seul flux de code | Un clic de plus sur le chemin externe |

**Retenu : B.** Le coût (un dialogue de plus, sur une opération rare) est négligeable devant la règle unique.

### D2. Position du dialogue dans la séquence

Contrainte : **après** la validation (les faits affichés sont ceux d'une archive acceptée) et **avant** toute étape irréversible (`pre-restore`, qui peut évincer une archive de la réserve de sécurité, dépôt `restore-pending\`, `restart_pending`, redémarrage).

Séquence retenue (`restore_with_consent`, §4.1) :

1. `parse_time_zone(timeZone)`, sinon `invalid_time_zone`. Aucun verrou n'est pris.
2. `state.try_acquire()` (`restart_pending`, puis `busy`).
3. Contrôles de la source, comme aujourd'hui : `invalid_id` et `not_found` (interne) ; `not_found` et `token_mismatch` (externe).
4. `gate.begin(clock, window)` (`dialog_busy` ou `window_hidden`), **puis** `window.is_focused()`, sinon `window_hidden`. Ces refus n'enregistrent aucune pause.
5. **Validation** : `prepare_restore` (suppression puis `extract_validated` dans `restore-staging.tmp\`), qui renvoie le `Manifest`.
6. `window.can_host_dialog()` est relu (la validation peut durer). S'il est faux : préparation supprimée, `window_hidden`, sans pause.
7. Dialogue (`spawn_blocking`, `prompt.ask`).
8. Refus, échec ou panique : `record_refusal()`, préparation supprimée, `declined`. `picked.zip` est **conservé**, et `.incoming` est vidé au démarrage suivant.
9. La session de dialogue est rendue.
10. `commit_restore` : `pre-restore` (repli en copie brute inchangé), puis publication `restore-pending\`. En cas d'échec, la préparation est supprimée et l'erreur propagée (comportement actuel).
11. Externe : suppression de `picked.zip` (au mieux).
12. `mark_restart_pending()`, puis le verrou est relâché, puis `Ok(())`. La commande appelle ensuite `request_restart()`.

Pourquoi prendre le verrou de dialogue **avant** la validation (étape 4) plutôt que juste avant le dialogue :
- un script qui appelle `backup_restore` en boucle reçoit `dialog_busy` **sans** déclencher de validation (lecture de l'archive, copie de contrôle jusqu'à 1 Gio) ;
- aucune autre fenêtre native (accès réseau, lanceur) ne peut s'intercaler entre la validation et la confirmation.

Le coût est faible : pendant une validation (en général moins d'une seconde), une demande d'accès réseau ou de lanceur reçoit `dialog_busy` (nouvel essai 1 s).

Ordre des verrous : verrou de sauvegarde, **puis** verrou de dialogue. `apps` et `net` ne prennent jamais le verrou de sauvegarde (ils lisent seulement `is_restart_pending`), et les deux sont des `try_lock`. Aucun interblocage n'est possible.

Écartés :
- dialogue **avant** la validation, avec les seules données de la liste (`read_manifest`) : les faits affichés pourraient venir d'une archive refusée ensuite, et le chemin externe n'aurait rien de neuf à montrer ;
- dialogue **après** la `pre-restore` : elle peut évincer une archive de sécurité. C'est une étape irréversible.

### D3. Texte du dialogue

Il ne contient que des faits calculés par le Rust :
- type : enum `BackupKind`, libellé en français codé en dur ;
- date : `created_at` validé, mis en forme dans le fuseau validé, avec le nom IANA du fuseau ;
- source : interne ou externe, selon la variante choisie par le Rust ;
- version : `app_version` du manifeste, limitée à `[A-Za-z0-9.+-]{1,64}` ;
- contenu : `includes_images` et `image_count()`.

Ni libellé, ni nom, ni chemin, ni aucune chaîne venus du front. Seul `timeZone` vient du front, et il est validé contre la tzdb (liste fermée).

**Aucun chemin**, pour trois raisons :
- interne : le dossier est celui de Homebase, son nom n'aide pas à décider ;
- externe : le chemin d'origine n'est pas conservé (seule la copie privée `picked.zip` existe), et Marius vient de choisir le fichier ;
- dans les deux cas, ce qui distingue deux archives, c'est la date, le type et le contenu.

**Fuseau** (ADR-003) : comme pour les lanceurs (V5), le fuseau vient du front. Un script peut seulement **décaler l'heure affichée**. Le nom du fuseau est donc affiché à côté de l'heure : un décalage forgé se voit (« America/Los_Angeles » au lieu de « Europe/Paris »).

**Boutons** : `task_dialog.rs` reste **inchangé** (C2). Les boutons restent « Autoriser » et « Annuler », et la question est formulée en conséquence. La variante avec un bouton « Restaurer » est soumise à Marius (DM2).

Texte exact (§4.2).

### D4. Bouton par défaut, Échap, croix, échecs, pause

- « Annuler » par défaut : Entrée refuse (V1).
- Échap, la croix et Alt+F4 renvoient `IDCANCEL` : refus.
- Échecs : fenêtre `main` absente, HWND indisponible, panique (dans `ask` ou dans la tâche `spawn_blocking`), texte avec NUL, échec d'envoi au fil principal. Tous valent **refus**, et donc `declined` avec la pause (même règle que N19 : échec fermé).
- Pause : celle du `ConsentGate` partagé, 10 s après un refus, `dialog_busy { retryAfterMs }` pendant la pause. Un refus de restauration retarde donc aussi, pendant 10 s, un accord réseau ou de lanceur, et réciproquement. C'est voulu : un seul dialogue natif à la fois dans l'application (A9). Aucun anti-rafale propre à la restauration n'est ajouté : le verrou de dialogue, la pause, le verrou de sauvegarde et la fenêtre active suffisent.
- Fenêtre : visible, non réduite **et active** au début (étape 4, constat C1), puis visible et non réduite juste avant le dialogue (étape 6). Raison de l'exigence d'activité : une restauration est toujours lancée par un clic dans Réglages, la fenêtre est donc active. L'exiger empêche qu'un script fasse surgir le dialogue pendant que Marius travaille dans une autre application. Le contrôle ne coûte rien. On ne l'ajoute pas à `ConsentGate::begin`, pour ne pas changer le comportement de l'accès réseau et des lanceurs.
- Pendant que le dialogue est ouvert : la boucle d'événements est occupée (zone de notification, instance unique), comme pour N19, ce qui est accepté. Le verrou de sauvegarde est tenu, donc le fil quotidien passe ses tours et les autres opérations de sauvegarde répondent `busy`.

### D5. Erreurs

| Option | Pour | Contre |
|---|---|---|
| Réutiliser `Busy` pour la pause et `Io { code: "declined" }` pour le refus | Aucune variante ajoutée | `busy` signifie « autre opération de sauvegarde » : message faux. Un code `io` pour un refus est trompeur |
| **Variantes dédiées, mêmes noms que `AppLauncherError` et `NetCommandError`** | Messages justes, cohérence entre modules, sérialisation testée | Quatre variantes TS et quatre clés i18n de plus |

**Retenu : variantes dédiées.**
```rust
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum BackupError {
    // … variantes existantes, inchangées …
    /// The native restore confirmation was refused, closed, or could not be shown.
    Declined,
    /// Another native dialog is open, or one was refused less than 10 s ago.
    DialogBusy { retry_after_ms: u64 },
    /// The main window is hidden, minimised or not the active window.
    WindowHidden,
    /// `timeZone` is not a valid IANA zone (ADR-003).
    InvalidTimeZone,
}
impl From<GateRefusal> for BackupError { /* Busy → DialogBusy, WindowHidden → WindowHidden */ }
```
JSON : `{"kind":"declined"}`, `{"kind":"dialog_busy","retryAfterMs":10000}`, `{"kind":"window_hidden"}`, `{"kind":"invalid_time_zone"}`. Les formes existantes ne changent pas (`schema_too_new` garde `archive` et `supported`). `lastAutoError` (fil quotidien) ne peut jamais prendre ces valeurs.

### D6. Confirmation du front (case à cocher)

Trois options, soumises à Marius (DM1, §11). Recommandation : **(a)** retirer la case à cocher et garder la fenêtre Homebase (résumé, avertissement, suivi et erreurs). La vraie confirmation devient la fenêtre Windows. Garder la case ferait trois gestes pour une seule décision, et la case n'arrête aucun script. La §4.5 décrit (a). Pour (b), garder la case telle quelle. Pour (c), voir DM1.

---

## 4. Conception détaillée

Chemins Rust relatifs à `apps/desktop/src-tauri/`, chemins TS relatifs à `apps/web/src/app/`.

### 4.1 Rust

**`src/backup/restore.rs`** : découper `stage_restore` sans changer son comportement.
```rust
/// Removes `restore-staging.tmp\`, then validates and extracts `archive` into it (spec 4.7).
pub async fn prepare_restore(root: DataRoot, archive: PathBuf) -> Result<Manifest, BackupError>;
/// `picked.zip` must exist (`NotFound`) and hash to `token` (`Io("token_mismatch")`).
pub async fn check_external_token(root: &DataRoot, token: &str) -> Result<PathBuf, BackupError>;
/// `pre-restore` backup (raw copy fallback unchanged), then publication as `restore-pending\`.
/// On failure the staging folder is removed and the error returned.
pub async fn commit_restore(root: DataRoot, clock: Arc<dyn Clock>, protect: Vec<String>) -> Result<(), BackupError>;
/// Best effort removal of `restore-staging.tmp\` (failure logged with its kind only).
pub async fn discard_staging(root: &DataRoot);
/// Best effort removal of `.incoming\picked.zip`.
pub async fn remove_picked(root: &DataRoot);
```
`stage_restore` = `prepare_restore` + `commit_restore`, et `stage_restore_external` = `check_external_token` + `stage_restore` + `remove_picked`. Elles ne sont plus appelées que par les tests (`restore_tests.rs`, `b3_tests.rs`) : les passer sous `#[cfg(test)]`, sans `#[allow(dead_code)]`. Les tests existants restent **inchangés et verts**.

**`src/backup/restore_consent.rs`** (nouveau) :
```rust
pub const RESTORE_DIALOG_TITLE: &str = "Homebase : restauration d'une sauvegarde";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RestoreOrigin { Internal, External }

/// French label of a kind, identical to `backup.kind.*` of fr.json.
pub fn kind_label(kind: BackupKind) -> &'static str;
/// (title, body) of the confirmation (§4.2). Pure.
pub fn restore_consent_text(manifest: &Manifest, origin: RestoreOrigin, zone: &TimeZone) -> (String, String);

pub(crate) struct RestoreEnv<'a> {
    pub state: &'a BackupState,
    pub gate: &'a ConsentGate,
    pub window: Arc<dyn WindowState>,
    pub prompt: Arc<dyn ConsentPrompt>,
}

/// §3 D2, steps 1 to 12. `Ok` = staged and `restart_pending` set; the caller restarts.
pub(crate) async fn restore_with_consent(
    env: &RestoreEnv<'_>,
    source: RestoreSource,
    time_zone: &str,
) -> Result<(), BackupError>;
```
Règles d'implémentation :
- `prepare_restore` et `commit_restore` tournent chacune dans un `tauri::async_runtime::spawn` détaché, comme le code actuel. Une erreur de jointure donne `Io { code: "join" }`.
- Le dialogue : `spawn_blocking(move || prompt.ask(&title, &body)).await.unwrap_or(false)`.
- `RestoreSource` déménage de `commands.rs` vers `restore_consent.rs` (ou y est importé), avec `deny_unknown_fields` inchangé.
- Interne : `protect = vec![id]` ; externe : `protect = vec![]` (comme aujourd'hui).
- Aucun `unwrap()` ni `expect()` hors des tests, aucun `unsafe`, aucun `windows_sys`.

**`src/backup/commands.rs`** :
```rust
#[tauri::command]
pub async fn backup_restore<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: tauri::State<'_, BackupState>,
    gate: tauri::State<'_, ConsentGate>,
    source: RestoreSource,
    time_zone: String,
) -> Result<(), BackupError>
```
Corps : construire `RestoreEnv` avec `MainWindow(app.clone())` et `NativePrompt(app.clone())`, appeler `restore_with_consent`, puis `app.request_restart()` si `Ok`. Le nom de permission ne change pas (`allow-backup-restore`), ni `build.rs`.

**`src/backup/error.rs`** : D5.

### 4.2 Texte exact

Titre : `Homebase : restauration d'une sauvegarde`

Corps (`\n` = saut de ligne) :
```
Autoriser Homebase à remplacer vos données actuelles par cette sauvegarde ?

Type : {type}
Date : {JJ/MM/AAAA} à {HH:MM} ({fuseau})
Source : {source}
Créée par : Homebase {appVersion}
Contenu : {contenu}

Tout ce qui a été modifié depuis cette sauvegarde sera perdu. Les programmes autorisés au lancement et les accès réseau redeviendront ceux de la sauvegarde, y compris ceux que vous avez retirés depuis. Une sauvegarde de sécurité est faite avant, puis Homebase redémarre.

Ne confirmez que si vous venez de demander cette restauration.
```
- `{type}` : `Manuelle`, `Quotidienne`, `Avant mise à jour`, `Avant restauration`, `Avant import`, `Avant une suppression définitive` (identiques à `backup.kind.*` de fr.json).
- Date : `parse_instant(created_at)`, puis `zone.to_datetime`, puis `{:02}/{:02}/{:04} à {:02}:{:02}`. Si l'instant est illisible (impossible après validation) : `date inconnue` sans heure.
- `{fuseau}` : `zone.iana_name()`, sinon la chaîne reçue (S1).
- `{source}` : `dossier des sauvegardes de Homebase` (interne) ou `fichier choisi sur ce PC` (externe).
- `{contenu}` :

  | Cas | Texte |
  |---|---|
  | `includes_images = false` | `base seulement (les images actuelles sont conservées)` |
  | images, 0 | `base, sans image (les images actuelles seront retirées)` |
  | images, 1 | `base et 1 image (elle remplace les images actuelles)` |
  | images, n ≥ 2 | `base et {n} images (elles remplacent les images actuelles)` |

  Ce tableau suit l'échange du §4.8 : avec `includesImages`, `images\` est déplacé même s'il n'y a aucune image dans l'archive.

Exemple (archive quotidienne du 2026-12-28T15:15:00.000Z, base seule, `Europe/Paris`) :
```
Type : Quotidienne
Date : 28/12/2026 à 16:15 (Europe/Paris)
Source : dossier des sauvegardes de Homebase
Créée par : Homebase 0.0.0
Contenu : base seulement (les images actuelles sont conservées)
```

### 4.3 Front (lot RN2)

- **`core/backup/backup.types.ts`** : ajouter à `BackupErrorDto` `{ kind: 'declined' }`, `{ kind: 'dialog_busy'; retryAfterMs: number }`, `{ kind: 'window_hidden' }` et `{ kind: 'invalid_time_zone' }`.
- **`core/backup/backup.service.ts`** :
  - `rustErrorSchema` reçoit les quatre variantes (`retryAfterMs` : entier ≥ 0) ;
  - `restore(source: RestoreSource, timeZone: string)` envoie `{ source: payload, timeZone }`. La forme de `payload` ne change pas.
- **`core/backup/backup-error-text.ts`** : `dialog_busy` donne `backup.errors.dialog_busy` avec `{ s: max(1, ceil(retryAfterMs / 1000)) }`. Les trois autres passent par le cas par défaut.
- **`features/settings/backup-settings.component.ts`** (option (a) de DM1) :
  - retirer la case, le signal `acknowledged` et sa condition sur « Restaurer… » (le bouton est actif dès l'ouverture, sauf pendant l'opération) ;
  - injecter `UserTimeZone` et appeler `backup.restore(request.source, this.zone.id())` ;
  - `declined` : fermer la fenêtre Homebase, `store.unlock()`, phase `idle`, rendre le focus au déclencheur, puis afficher dans la région `role="status"` déjà présente un message neutre (`flash`, icône `pi pi-info-circle`, clé `backup.restore.declined`). Ce n'est pas une erreur, et ce n'est pas `successKey` (icône de succès) ;
  - toute autre erreur (`dialog_busy`, `window_hidden`, erreurs de validation, `token_mismatch`…) : comportement actuel, la fenêtre reste ouverte avec le message traduit ;
  - `restart_pending` et la réussite : inchangés.
- **`core/i18n/fr.json`** :

  | Clé | Texte |
  |---|---|
  | `backup.restore.warning` (modifiée) | Les données actuelles seront remplacées par cette sauvegarde et les modifications faites depuis seront perdues. Homebase vérifie d'abord la sauvegarde, puis vous demande de confirmer dans une fenêtre Windows. Une sauvegarde de sécurité est faite avant, puis Homebase redémarre. |
  | `backup.restore.confirm` (modifiée) | Restaurer… |
  | `backup.restore.inProgress` (modifiée) | Vérification de la sauvegarde… Confirmez ensuite dans la fenêtre Windows. |
  | `backup.restore.declined` (nouvelle) | Restauration annulée : rien n'a été modifié. |
  | `backup.restore.acknowledge` | **retirée** (option a) |
  | `backup.errors.declined` | Restauration annulée : rien n'a été modifié. |
  | `backup.errors.dialog_busy` | Une fenêtre de confirmation est déjà ouverte ou vient d'être refusée. Réessayez dans {{ s }} s. |
  | `backup.errors.window_hidden` | Affichez la fenêtre de Homebase et restez dessus pour confirmer la restauration. |
  | `backup.errors.invalid_time_zone` | Fuseau horaire invalide : vérifiez Réglages, Fuseau horaire. |

  `backup.errors.declined` existe pour `backupErrorText`, au cas où un autre appelant afficherait l'erreur brute.

---

## 5. Cas limites

| Cas | Comportement |
|---|---|
| Refus (bouton, Entrée, Échap, croix, Alt+F4) | `declined` ; pause de 10 s ; `restore-staging.tmp\` supprimé ; ni `pre-restore`, ni `restore-pending\`, ni `restart_pending` ; source intacte ; externe : `picked.zip` conservé |
| Dialogue impossible (pas de fenêtre, HWND, panique, NUL) | Comme un refus |
| Deuxième demande pendant la pause, ou dialogue déjà ouvert (réseau, lanceur) | `dialog_busy { retryAfterMs }`, **avant** toute validation |
| Fenêtre cachée dans la zone de notification, réduite, ou autre application active | `window_hidden` avant la validation, sans pause |
| Fenêtre réduite pendant la validation | `window_hidden` après la validation ; préparation supprimée ; sans pause |
| Archive invalide | Erreur de validation actuelle (`invalid_archive`, `schema_too_new`…), **aucun dialogue**, aucune pause |
| Fuseau invalide ou vide | `invalid_time_zone`, avant le verrou et avant tout accès disque |
| Changement d'heure | Instant → heure locale par jiff (sans ambiguïté). Une archive du 2026-07-01T10:00Z s'affiche `12:00 (Europe/Paris)`, une du 2026-12-29T15:15Z `16:15 (Europe/Paris)` |
| Fuseau forgé par un script | Seule l'heure affichée change, et le nom du fuseau le révèle |
| Deux archives de la même minute | Même date affichée ; le type et le contenu peuvent suffire à les distinguer. Accepté |
| Processus tué pendant le dialogue | `restore-staging.tmp\` et `.incoming\` sont nettoyés au démarrage suivant (V9). Rien d'irréversible n'a eu lieu |
| Dialogue laissé ouvert longtemps | Verrou de sauvegarde tenu : le fil quotidien saute ses tours, les autres opérations de sauvegarde répondent `busy`. La WebView est figée (dialogue modal) |
| Base absente (R6) | Dialogue inchangé ; la `pre-restore` est sautée comme aujourd'hui (`NoDatabase`) |
| Échec de `pre-restore` ou de la publication après l'accord | Erreur actuelle, préparation supprimée, rien d'autre. Un nouvel essai redemande l'accord |
| Externe : nouveau choix de fichier pendant le dialogue | Impossible : la WebView est figée, et `backup_pick_external` prendrait `busy` après son sélecteur |
| `restart_pending` déjà posé | `restart_pending` à l'étape 2, sans dialogue |
| Hors ligne, fuseaux multiples, doublons, conflits de synchronisation | Sans objet (aucun réseau, mono-utilisateur) |

---

## 6. Sécurité

- **Avant** : un script injecté remplaçait la base par une archive interne sans aucun geste de Marius, ressuscitant des programmes et des cibles retirés (exécution de code, réseau) et effaçant les modifications récentes.
- **Après** : toute restauration passe par une fenêtre Windows ouverte par le Rust, qu'un script ne peut ni cliquer ni rédiger. « Annuler » est par défaut, l'échec est fermé, une seule fenêtre à la fois, 10 s après un refus, fenêtre active exigée.
- **Résiduel** (accepté) :
  - un script peut **faire apparaître** la fenêtre, en concurrence avec le dialogue réseau et celui des lanceurs (même verrou, même pause) ; il faut alors que Marius clique sur « Autoriser » alors qu'il n'a rien demandé, d'où la dernière phrase du texte ;
  - il peut décaler l'heure affichée, mais le nom du fuseau le révèle ;
  - il peut lancer des validations au rythme du verrou de dialogue (une à la fois, et aucune pendant une pause).
- **Surface** : aucune permission ajoutée, aucun `unsafe` ajouté (`task_dialog.rs` inchangé), aucune dépendance ajoutée. `backup_restore` gagne `timeZone`, validé par la tzdb ; toujours aucun chemin.
- **Secrets** : sans objet.
- **Restant hors périmètre** : `config_import_apply` sans dialogue (protégé par `pre-import`), rotation forcée des réserves, sceau des `net_targets` (C3).

---

## 7. Tests

### 7.1 Rust (RN1) : `src/backup/restore_consent_tests.rs` (`#[cfg(test)] mod`)

Doublures : `FakePrompt` (réponse configurable, enregistre `(title, body)`, et peut exécuter une assertion au moment de l'appel) ; `FakeWindow` (`visible`, `minimized`, `focused` modifiables, `is_focused` redéfini) ; `Arc<FixedClock>` partagé avec `BackupState` ; `ConsentGate::default()` ; `TempDir` ; archives réelles (`make_database` + `create_backup`). Aucun test n'atteint le dialogue natif (le bouchon `cfg(test)` existe déjà).

Textes (purs) :
1. `the_internal_text_is_exact` : l'exemple du §4.2, comparé caractère pour caractère, corps complet.
2. `every_kind_has_its_label`, plus `kind_labels_match_fr_json` : lit `../../web/src/app/core/i18n/fr.json` (chemin depuis `CARGO_MANIFEST_DIR`), et les six `backup.kind.*` sont égaux à `kind_label`.
3. `the_content_line_covers_every_case` : base seule, 0, 1 et 12 images.
4. `the_date_line_shows_the_zone` : 2026-12-29T15:15Z à Paris donne `29/12/2026 à 16:15 (Europe/Paris)` ; 2026-07-01T10:00Z à Paris donne `12:00` ; en `UTC` ; en `America/New_York` (S1).
5. `the_external_text_names_no_path` : `Source : fichier choisi sur ce PC` ; aucun `\`, aucun `:\` dans le corps ; `wide(body)` et `wide(title)` valent `Some` (pas de NUL).

Flux (`restore_with_consent`) :

6. Fuseau invalide (`""`, `"Mars/Olympus"`, `"+02:00"`) : `InvalidTimeZone` ; prompt non appelé ; `try_acquire` libre ensuite.
7. `InvalidId`, `NotFound` (interne) ; `NotFound` et `Io("token_mismatch")` (externe) : prompt non appelé, pas de `restore-staging.tmp`.
8. Verrou de sauvegarde déjà pris : `Busy` ; `restart_pending` posé : `RestartPending` ; prompt non appelé.
9. Fenêtre non active, réduite, invisible : `WindowHidden`, prompt non appelé, pas de staging. Un second appel avec une fenêtre active atteint le prompt **sans** `DialogBusy` (aucune pause enregistrée).
10. Session de dialogue déjà tenue (un `gate.begin` gardé par le test) : `DialogBusy { retry_after_ms: 1000 }`, et **aucun** `restore-staging.tmp` n'a été créé (pas de validation).
11. Archive invalide (octets altérés) : `InvalidArchive`, prompt non appelé, pas de staging, aucune archive `pre-restore`.
12. **Ordre** : au moment de l'appel, le `FakePrompt` vérifie que `restore-staging.tmp\homebase.db` existe, qu'aucune archive `*-pre-restore.zip` n'existe, que `restore-pending\` est absent et que `try_acquire` répond `Busy`.
13. Refus : `Declined` ; un seul appel, titre `RESTORE_DIALOG_TITLE` et corps qui contient les faits de l'archive ; ensuite : ni `restore-staging.tmp`, ni `restore-pending`, aucune archive nouvelle (même liste de `backups\`), `try_acquire` libre, source intacte ; externe : `picked.zip` toujours présent.
14. Pause : juste après un refus, `DialogBusy { retry_after_ms }` avec `0 < retry_after_ms ≤ 10_000`, prompt non rappelé. Après `clock.advance(10 s)`, le prompt est rappelé.
15. Panique dans `ask` : `Declined`, pause enregistrée, staging supprimé.
16. Fenêtre réduite **pendant** la validation (le `FakeWindow` change d'état après le premier contrôle, par exemple au deuxième appel de `is_minimized`) : `WindowHidden`, staging supprimé, prompt non appelé.
17. Accord, interne : `Ok` ; `restore-pending\` présent et valide (`verify_pending`) ; une archive `pre-restore` créée ; la source est protégée de la rétention ; `try_acquire` répond `RestartPending`.
18. Accord, externe : idem, et `picked.zip` est supprimé.

Erreurs et gardes :

19. `error.rs` : sérialisation exacte des quatre variantes (§3 D5) ; `From<GateRefusal>` ; les formes existantes restent inchangées (`serialization_shape` reste vert).
20. `capability_tests.rs`, `backup_restore_opens_the_native_confirmation` : dans `src/backup/commands.rs`, le texte du bloc `backup_restore` appelle `restore_with_consent` et ne contient ni `stage_restore` ni `request_restart()` avant cet appel. `stage_restore` et `stage_restore_external` ne sont référencés hors des tests que par `restore.rs`.
21. Tests existants (`restore_tests.rs`, `b3_tests.rs`, `external.rs`, `task_dialog.rs`, `consent.rs`, `apps/tests.rs`) : inchangés et verts.

### 7.2 Front (RN2), Vitest

- `backup.service.spec.ts` : `restore(source, 'Europe/Paris')` envoie `{ source: {…}, timeZone: 'Europe/Paris' }` pour les deux sources ; les quatre variantes sont rejetées en `BackupError` avec le bon `dto` ; `{ kind: 'dialog_busy' }` sans `retryAfterMs` donne `unknown`.
- `backup-error-text` (nouveau `backup-error-text.spec.ts` ou spec existante) : `dialog_busy` avec 10 000, 1 et 0 donne « 10 s », « 1 s », « 1 s » ; les trois autres variantes donnent leur texte traduit, jamais la clé.
- `backup-settings.component.spec.ts` :
  - aucune case à cocher ; « Restaurer… » est actif dès l'ouverture ;
  - le clic appelle `restore` avec la source et `UserTimeZone.id()` ;
  - `declined` : fenêtre fermée, message `backup.restore.declined` dans la région `role="status"`, focus rendu au déclencheur, `store` déverrouillé ;
  - `dialog_busy` : fenêtre ouverte, message avec les secondes, bouton de nouveau actif ;
  - réussite et `restart_pending` : « Redémarrage… » comme avant.
- `fr.spec.ts` reste vert (clés ajoutées, `acknowledge` retirée et plus référencée).

---

## 8. Vérifications manuelles (Marius, `npm run dev` puis exe release)

- **M-RN-1** Réglages, « Restaurer… » sur une sauvegarde : la fenêtre Homebase n'a plus de case (option a). Clic sur « Restaurer… » : une fenêtre **Windows** s'ouvre, avec le titre « Homebase : restauration d'une sauvegarde ». Le type, la date (même heure que la liste, suivie de « (Europe/Paris) »), la source « dossier des sauvegardes de Homebase », la version et le contenu sont justes. Aucun chemin n'apparaît. « Annuler » a le focus.
- **M-RN-2** Entrée : refus. Le message « Restauration annulée : rien n'a été modifié. » s'affiche, aucune « Avant restauration » nouvelle, pas de redémarrage. Refaire avec Échap, la croix et Alt+F4 : refus à chaque fois. Relancer moins de 10 s après un refus : message « Réessayez dans N s », sans fenêtre Windows.
- **M-RN-3** Tab jusqu'à « Autoriser », puis Entrée : redémarrage, bandeau « Restauration effectuée », une « Avant restauration » existe (M3 de backup-restore).
- **M-RN-4** « Restaurer depuis un fichier… », choisir une archive exportée : résumé, puis « Restaurer… », puis la fenêtre Windows montre « Source : fichier choisi sur ce PC », sans chemin. Refuser : rien ne change. Recommencer et accepter : redémarrage.
- **M-RN-5** Build debug, DevTools : `invoke('backup_restore', { source: { kind: 'internal', id: '<id d'une ligne>' }, timeZone: 'Europe/Paris' })` fenêtre au premier plan : la fenêtre Windows s'ouvre (le script ne peut rien cliquer) ; refuser. Dans un `setTimeout` de 5 s, après avoir caché Homebase dans la zone de notification : `window_hidden`, aucune fenêtre. Idem après avoir cliqué sur une autre application : `window_hidden`.
- **M-RN-6** (scénario de la revue) Autoriser un programme dans Réglages, Applications, puis créer une sauvegarde manuelle. Retirer le programme. Par les DevTools (M-RN-5), restaurer cette sauvegarde : la fenêtre Windows mentionne les programmes et accès réseau. Refuser : le programme reste retiré.
- **M-RN-7** Réglages, Fuseau horaire = `America/New_York` : la date du dialogue est décalée et suivie de « (America/New_York) ». Remettre le fuseau d'origine.
- **M-RN-8** Dialogue ouvert : le menu de la zone de notification attend. Il répond de nouveau après la réponse (accepté, comme M-OH2-8).

---

## 9. Amendements à appliquer par le coordinateur

1. **`docs/SECURITY-NOTES.md`** :
   - « Accès aux données du front », résiduel **(d)**, remplacer par : « (d) ~~`backup_restore` sans dialogue~~ : fermé par la spec restore-native-confirm (2026-12-29). Toute restauration, interne ou externe, passe par une fenêtre Windows ouverte par le Rust (« Annuler » par défaut, une à la fois, 10 s après un refus, fenêtre active exigée). »
   - « À réévaluer à l'audit de phase 6 » : retirer « et la restauration » de la première piste.
   - « Réseau sortant », l. 70 : remplacer le « Risque connu » par : « Restauration : les `net_targets` n'ont pas de sceau ; toute archive restaurée (interne ou externe) ramène ses cibles comme consenties. Depuis la spec restore-native-confirm, une restauration exige l'accord de Marius dans une fenêtre Windows qui le rappelle. » Cela corrige aussi la mention erronée « cibles réseau scellées » (C3).
   - « Lancement d'applications », « Risque connu » (l. 135) : remplacer par : « Restaurer une archive de cette installation ramène ses lignes scellées « prêtes », y compris un programme retiré depuis. Cela exige désormais l'accord de Marius dans la fenêtre Windows de restauration, qui le dit explicitement (spec restore-native-confirm). »
2. **`docs/specs/backup-restore.md`** (amendements datés « *Amendement (spec restore-native-confirm, 2026-12-29)* ») :
   - D6 et §4.8 « Préparation » : insérer entre les étapes 1 et 2 : « verrou de dialogue partagé, fenêtre active, puis confirmation Windows (refus : préparation supprimée, `declined`) », et préciser que la validation précède le dialogue ;
   - D10 et §4.15 : la case à cocher est retirée (selon DM1), la vraie confirmation est la fenêtre Windows ;
   - §4.11 : `backup_restore`, arguments `source: RestoreSource, timeZone: String`. Corriger le DTO `RestoreSource` en `External { token }` (C6) ;
   - §4.13 : les quatre variantes et `rename_all_fields = "camelCase"` ;
   - §4.16 : les clés du §4.3 ;
   - §6, puce XSS : « elle peut restaurer » devient « elle peut demander une restauration, que Marius doit confirmer dans une fenêtre Windows » ;
   - §9, M3 et M6 : renvoyer à M-RN-1 à M-RN-4.
3. **`docs/specs/app-launchers.md`**, A9 et A11 : le `ConsentGate` est aussi celui de la confirmation de restauration. « Restaurer une sauvegarde de cette installation ne demande rien » devient « … ne demande rien de plus que la confirmation Windows de la restauration ».
4. **`docs/specs/http-client.md`**, §5.4 : le verrou et la pause sont partagés avec les lanceurs et la restauration.
5. **`docs/ROADMAP.md`** : cocher R1 dans la ligne « Suivis de la revue, Rust » à la fusion, avec « (spec `docs/specs/restore-native-confirm.md` ; vérifications M-RN-1 à M-RN-8 par Marius) ».

---

## 10. Lots

**Règles communes**
- Lire `CLAUDE.md` (Sécurité, Conventions), puis cette spec en entier, `docs/specs/backup-restore.md` §4.8 et §4.13, et `src/net/targets/consent.rs`.
- Interdits : `unwrap()` et `expect()` hors des tests, `any`, `#[allow(dead_code)]`, toute migration, toute permission, toute dépendance, toute modification de `task_dialog.rs` ou de `ConsentGate`.
- Commandes de vérification, **depuis `F:/` avec la lettre en majuscule** (`cd F:/Marius/Projects/homebase`) ; toutes doivent être vertes :
  ```
  npm run rust:fmt:check
  npm run rust:lint
  npm run rust:test
  npm run format:check
  npm run lint
  npm run test
  ```
- Rapport : fichiers touchés, résultats des commandes, suppositions vérifiées (S1, S2), écarts.

### Lot RN1 : Rust

Fichiers :
- **créer** `src/backup/restore_consent.rs` et `src/backup/restore_consent_tests.rs` ;
- **modifier** `src/backup/mod.rs` (déclaration des modules), `restore.rs` (§4.1, découpage), `commands.rs` (signature et corps), `error.rs` (D5), `capability_tests.rs` (test 20).

Critères :
- **CA-RN1.1** Les tests 1 à 21 du §7.1 existent et passent, et les six commandes sont vertes (le front est encore cassé tant que RN2 n'est pas fait : `npm run test` doit quand même passer, car aucun test front n'appelle la vraie commande).
- **CA-RN1.2** Dans `restore_with_consent`, aucun appel à `create_backup`, `commit_restore`, `mark_restart_pending` ni à une publication de `restore-pending` ne précède le dialogue, et aucun dialogue ne précède `prepare_restore` (revue de code, et tests 10 à 12).
- **CA-RN1.3** `git diff --stat` ne touche ni `task_dialog.rs`, ni `consent.rs`, ni `Cargo.toml`, ni `Cargo.lock`, ni `capabilities/`, ni `build.rs`.
- **CA-RN1.4** Le texte affiché ne dépend que du `Manifest`, de la `RestoreOrigin` et du `TimeZone` (signature de `restore_consent_text`).

Arrêt : S1 infirmée sans repli possible ; un test existant qui casse ; besoin de modifier `ConsentGate` ou `task_dialog.rs`.

### Lot RN2 : front

Fichiers : `core/backup/backup.types.ts`, `backup.service.ts`, `backup-error-text.ts` (et sa spec), `backup.service.spec.ts`, `features/settings/backup-settings.component.ts` et sa spec, `core/i18n/fr.json`.

Critères :
- **CA-RN2.1** Les tests du §7.2 passent ; les six commandes sont vertes.
- **CA-RN2.2** `rg "acknowledg" apps/web/src/app/features/settings/backup-settings.component.ts` ne trouve rien (option a) ; `rg "backup.restore.acknowledge" apps/web/src` ne trouve rien.
- **CA-RN2.3** Aucun texte en dur, aucune couleur brute (DESIGN.md). Le message de refus est dans la région `role="status"`, les erreurs restent `role="alert"`.

Arrêt : `fr.spec.ts` exige une clé anglaise ou un autre format ; un test de `settings.page.spec.ts` dépend de la case.

---

## 11. Décisions pour Marius (tranchées le 2026-12-29 : DM1 = a, DM2 = a)

**DM1. Confirmation dans la fenêtre Homebase (case à cocher)**
- (a) **Recommandé** : retirer la case et garder la fenêtre Homebase (résumé, avertissement, suivi « Vérification… », erreurs). Parcours : « Restaurer… », puis « Restaurer… », puis la fenêtre Windows.
- (b) Tout garder : case, puis bouton, puis fenêtre Windows. Trois gestes pour une décision ; la case n'arrête aucun script.
- (c) Supprimer la fenêtre Homebase : le bouton de la ligne appelle directement la commande, et la fenêtre Windows est la seule confirmation. C'est le plus court, mais le suivi et les erreurs passent dans la carte, et le composant change davantage (plus de tests à réécrire).

**DM2. Libellé du bouton de la fenêtre Windows**
- (a) **Recommandé** : garder « Autoriser » et « Annuler », avec la question « Autoriser Homebase à remplacer vos données actuelles par cette sauvegarde ? ». Le seul module `unsafe` (`task_dialog.rs`) n'est pas touché, et les trois fenêtres natives se ressemblent.
- (b) Bouton « Restaurer » : il faut paramétrer les libellés dans `task_dialog.rs` et dans `ConsentPrompt::ask`, retoucher les tests de ces modules et les deux autres appelants. C'est plus parlant, mais cela touche le module `unsafe` pour un gain de libellé seulement.

---

## 12. Conséquences et risques

**Positives**
- Le risque connu R1 de la revue est fermé sur les deux chemins.
- Aucune permission, dépendance ni ligne `unsafe` ajoutée. Le code existant (dialogue, verrou, pause, bouchons de test) est réutilisé.
- Les faits affichés sont ceux de l'archive **validée**, et rien d'irréversible n'a lieu avant l'accord.

**Coûts**
- Un geste de plus par restauration.
- Quatre variantes d'erreur (Rust, TS, i18n).
- `backup_restore` change de signature (RN1 et RN2 dans la même PR).
- Pendant le dialogue : sauvegardes bloquées et boucle d'événements occupée.

**Risques**

| Risque | Impact | Mitigation |
|---|---|---|
| R-RN1. Habituation : Marius clique « Autoriser » par réflexe sur une fenêtre surgie | Restauration non voulue | « Annuler » par défaut ; fenêtre active exigée ; dernière phrase du texte ; `pre-restore` |
| R-RN2. Validation longue sur une grosse base, pendant laquelle les dialogues réseau et lanceur répondent `dialog_busy` | Gêne passagère | Nouvel essai au bout de 1 s ; opération rare |
| R-RN3. Fuseau forgé | Heure trompeuse | Nom du fuseau affiché ; type, source et contenu calculés par le Rust |
| R-RN4. Dialogue laissé ouvert | Sauvegarde quotidienne retardée | Elle reprend au tour suivant après la réponse |
