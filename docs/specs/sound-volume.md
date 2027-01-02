# Spec : heure par défaut d'un rappel, volume des sonneries (refonte, lot 2, ajouts)

- **Statut** : relue contre le code par un second architecte le 2027-01-02 (3 points importants et 5 mineurs, corrigés). **Validée par Marius le 2027-01-02**, avec I-10 et I-11.
- **Source** : demandes de Marius du 2027-01-02. Complète et amende `reliable-reminders.md` (même vocabulaire, numéros à la suite).
- **Trois sous-lots** : F4 (formulaire), V1 (volume, Rust), V2 (volume, front).
- **Pas de migration, pas de nouvelle dépendance.**

**[V]** = vérifié dans le code ou une source, **[S]** = supposé, à confirmer par l'essai indiqué.

**Décisions de Marius**
- **R-22** Nouveau rappel : date et heure du moment où le formulaire s'ouvre, à la minute près, dans son fuseau. Un rappel existant garde les siennes. Une heure déjà passée pour un rappel unique donne un message clair à côté du champ, sans perdre la saisie.
- **R-23** Volume des sonneries de 10 à 100 %, dans Réglages, à côté de la sourdine, avec un bouton « Tester » qui joue le son une fois. Il vaut pour les rappels, habitudes, Pomodoro, minuteurs et alarmes, même pendant une sonnerie. La sourdine reste séparée : la retirer rend le volume choisi.

**Interprétations validées par Marius (2027-01-02)**
- **I-10** « Tester » joue **même en sourdine** : c'est un geste volontaire, et c'est le seul moyen de régler le volume sans retirer la sourdine. Un texte rappelle alors qu'elle est active.
- **I-11** 100 % est le volume **actuel**, qui reste la valeur par défaut. Le curseur sert à baisser le son, pas à le monter plus haut.

---

## 1. F4 : nouveau rappel à l'heure qu'il est

### 1.1 Ce qui change

Dans `widgets/reminders/reminder-detail.component.ts` :

1. `blankState()` lit l'horloge **une seule fois**, puis prend la date et l'heure dans le même `toLocalDateTime(now, userZone.id())` : `slice(0, 10)` et `slice(11, 16)`. Deux lectures pourraient tomber de part et d'autre de minuit. Les secondes sont abandonnées.
2. `DEFAULT_TIME` et l'usage de `addDays` disparaissent. L'état d'attente devient `newFormState('2000-01-01', '00:00')`.
3. **Référence du contrôle « date passée ».** `scheduleOf` ne contrôle le passé que si la date, l'heure ou la répétition a changé depuis l'ouverture [V]. Aujourd'hui, `initial()` est transmis même pour un nouveau rappel [V] : sans correction, un nouveau rappel dont on ne touche pas l'heure serait enregistré dans le passé **sans message et ne sonnerait jamais**. Les deux appels (`scheduleOf` dans `schedule`, `formToInput` dans `save`) reçoivent donc `null` pour un nouveau rappel **ou un rappel illisible**, et `initial()` sinon. `initial` continue de servir à `dirty` : ouvrir puis fermer sans rien saisir ne demande rien.

Dans `reminder-form.ts`, l'erreur sur l'heure prend sa propre clé. La règle ne change pas : si la date est aujourd'hui, l'erreur est sur l'heure ; sinon, sur la date.

| Clé (`widgets.reminders.errors.*`) | Champ | Texte |
|---|---|---|
| `pastTime` (nouvelle) | heure | Cette heure est déjà passée. Choisissez une heure à venir. |
| `past` (texte modifié) | date | Cette date est déjà passée. Choisissez une date à venir. |

Rien d'autre à écrire pour l'affichage : le message sous le champ, `aria-invalid`, `aria-describedby`, le focus sur le premier champ en erreur, et la saisie gardée existent déjà [V]. À ajouter : `onDate` efface aussi l'erreur de `time`, et `onRepeat` efface aussi celles de `date` et `time`, car ces deux gestes peuvent rendre l'heure valable. Une heure mal formée est signalée de nouveau à l'enregistrement.

### 1.2 Cas limites

- **La minute en cours est déjà passée** (`start <= now`) : un rappel unique gardé à l'heure proposée est refusé. C'est voulu, le moteur ne le ferait jamais sonner. Il suffit de changer l'heure.
- **Rappel récurrent, heure proposée gardée** : accepté, comme aujourd'hui. Il sonne à la prochaine occurrence, que l'aperçu affiche. Avec une fin « N fois », le départ déjà passé compte pour une fois (« 10 fois » sonne donc 9 fois si l'heure n'est pas changée) ; s'il n'en reste aucune, l'avertissement existant `notRinging` le dit.
- **Ouvert à 23:59, enregistré après minuit** : la date est celle de la veille, le message est sur la **date**.
- **Formulaire resté ouvert** : l'heure ne bouge pas. Seule l'ouverture compte.
- **Passage à l'heure d'hiver, seconde fois 02:30** : 02:30 désigne la première des deux [V, `compatible`], donc le rappel est refusé ; choisir 03:00 ou plus tard. L'heure sautée au printemps ne peut pas être proposée.
- **Fuseau de l'utilisateur différent de Windows** : `UserTimeZone` décide, et le formulaire affiche déjà le fuseau.
- **Rappel existant** : date et heure gardées, même passées ; on peut encore le renommer.
- **Rappel existant illisible** : même valeur par défaut qu'un nouveau, avec le contrôle du passé.

### 1.3 Formulaires non concernés [V]

- Alarme du widget Minuteurs : formulaire à part, sans date, qui vise toujours la prochaine fois où cette heure arrive.
- Rappel d'une habitude : heure quotidienne, 09:00 par défaut. Elle reste.
- Calendrier : lecture seule.

---

## 2. Volume

### 2.1 Valeur et intensité

- Entier de **10 à 100, par pas de 10**. Par défaut : 100.
- L'oreille entend des rapports, pas des différences. L'amplitude suit donc `gain = 10^((volume − 100) / 90)` : 1 à 100 %, 0,1 à 10 % (−20 dB), environ 2,2 dB par pas. Avec une échelle simple, les pas du haut seraient inaudibles et ceux du bas brutaux.
- À 100 %, l'image du son est identique **à l'octet près** à celle d'aujourd'hui.
- Réglage en base : table `settings`, clé `sound.volume`, valeur JSON `70`. Une valeur absente, illisible, hors bornes ou qui n'est pas un multiple de 10 vaut 100 : mieux vaut trop fort que pas entendu.

### 2.2 Son en mémoire

- Une image WAV par niveau, construite au premier usage : `static CHIMES: [OnceLock<Vec<u8>>; 10]`. `chime_wav` prend le gain en paramètre.
- Aucune image n'est libérée ni modifiée. Windows exige que la mémoire reste valide pendant toute la lecture (`SND_MEMORY | SND_ASYNC`) [V, documentation de `PlaySound`]. `&'static` et le commentaire `SAFETY` restent justes, et il n'y a pas d'`unsafe` de plus. Coût : 176 Ko par niveau utilisé, 1,8 Mo au pire.
- **Écarté** : réécrire l'image pendant qu'elle joue (Windows la lit, c'est interdit) ; `waveOutSetVolume` (avec un identifiant d'appareil, il agit sur toutes les instances de l'appareil [V], et `PlaySoundW` ne donne pas accès à la sienne).

### 2.3 Rust (V1)

**`schedule/volume.rs`** (nouveau) :

```rust
pub struct Volume(u8);            // 10, 20, … 100
impl Volume {
    pub const DEFAULT: Volume;    // 100
    pub fn new(value: u8) -> Option<Volume>;
    pub fn value(self) -> u8;
    pub fn gain(self) -> f64;
}
pub async fn sound_volume(conn: &mut SqliteConnection) -> Result<Volume, ScheduleError>;
pub async fn set_sound_volume(conn: &mut SqliteConnection, volume: Volume, now: &str)
    -> Result<(), ScheduleError>;
```

Ces deux requêtes sont ici et non dans `store.rs`, que R4 modifie ; `habit_store.rs` est un précédent [V]. Même forme que `sound_muted` et `set_sound_muted`, dont l'exemption de `MAX_SETTINGS`.

**`ringer.rs`.** Le `Ringer` garde le volume à jouer ; `Ring` garde le dernier transmis, pour comparer. `SystemRinger` et `RecordingRinger` partent de 100 ; `RecordingRinger` a donc un `Default` écrit à la main.

```rust
pub trait Ringer: Send + Sync {
    fn start(&self) -> bool;      // inchangé, au volume courant
    fn stop(&self);               // inchangé
    /// Volume des prochains sons. Si `playing`, la boucle en cours reprend à ce niveau.
    fn set_volume(&self, _volume: Volume, _playing: bool) {}
    /// Une seule fois, sans boucle ni demande d'attention. Ne change pas le volume courant.
    fn play_once(&self, _volume: Volume) -> bool { true }
}
```

- Les corps par défaut évitent de toucher la doublure `GateRinger` de `ringing_tests.rs` (fichier de R4). `SystemRinger` et `RecordingRinger` définissent les deux.
- `SystemRinger::set_volume` garde la valeur et, si `playing`, relance la boucle **sans** redemander l'attention. Un échec de `PlaySoundW` est journalisé, sans autre effet : `rang` reste vrai, le son a bien commencé.
- `play(wav, looped)` : sans boucle, `SND_LOOP` est absent.

**`ring.rs`.** Deux fonctions, sous le mutex existant, qui retirent d'abord les éléments échus :
- `Ring` garde, sous son mutex, le dernier volume transmis (100 au départ). `set_volume(volume, clock)` retire les éléments échus ; si le volume est le même, il s'arrête là ; sinon il le garde et appelle `ringer.set_volume(volume, something_rings)`. Aucune échéance ne bouge : chaque élément garde sa durée. Ce n'est pas un nouveau `start`.
- `test(volume, clock) -> TestOutcome` : `Ringing` si quelque chose sonne (rien n'est joué en plus), sinon `Played` ou `Failed` selon `play_once`.

**`tick.rs`, `announce`.** Hors sourdine, juste avant `ring.add` : lire le volume, puis `ring.set_volume`. Une lecture en échec est journalisée et garde le dernier volume connu (100 au lancement). Rien à faire au démarrage : le volume est relu à chaque sonnerie, donc aussi après une restauration.

**Commandes** (`sound_commands.rs`)

| Commande | Entrée | Sortie | `gate` |
|---|---|---|---|
| `sound_state` | inchangée | gagne `volume: number` | oui |
| `sound_set_volume` | `{ volume: number }` | rien, ou erreur | oui |
| `sound_test` | `{ volume: number }` | `'played'`, `'ringing'` ou `'failed'` | non |

- Un volume hors de la liste est refusé (`invalid_input`, champ `volume`) avant tout accès au disque.
- `sound_set_volume` écrit, **puis** appelle `ring.set_volume`, le tout sous `gate`, comme la sourdine. Écriture en échec : rien ne change, ni en base ni à l'oreille. Elle marche aussi en sourdine.
- `sound_test` ne lit ni n'écrit la base, n'ouvre pas de ligne, ne met pas `rang` et ne demande pas l'attention. Elle prend le volume affiché : le test est juste même si l'écriture n'est pas finie.
- Deux permissions : `allow-sound-set-volume`, `allow-sound-test`. Le compte `allow-sound-` passe de 4 à 6.

**Clé réservée.** `SOUND_VOLUME_KEY`, à côté de `SOUND_MUTED_KEY` dans `data/validate.rs`. `setting_set` et `setting_delete` la refusent (`forbidden`), sinon on pourrait changer le volume sans `gate` ni effet sur le son en cours. Elle n'est **pas** secrète. Comme la sourdine :
- **exclue de l'export et de l'import de configuration** : le bon volume dépend des haut-parleurs de ce PC, et importer un tableau ne doit pas changer le son. Une clé présente dans un fichier est ignorée, le reste est importé ;
- **gardée dans les sauvegardes complètes**.

### 2.4 « Tester »

| Situation | Effet |
|---|---|
| Rien ne sonne | le son est joué une fois (1,3 s), au volume affiché |
| Une sonnerie est en cours | rien de plus : elle joue déjà à ce volume. Texte : « Une sonnerie est déjà en cours, à ce volume. » |
| Une vraie sonnerie commence pendant le test | elle le remplace |
| Sourdine active | il joue (I-10). Texte : « La sourdine reste active : les rappels ne sonneront pas. » |
| Double clic | le second clic est ignoré (`event.detail > 1`) ; un nouveau clic plus tard relance le test |
| « Arrêter la sonnerie » près de l'horloge, sourdine activée, « Quitter » | le test est coupé (`silence`) |
| Application verrouillée | la page est inerte [V] ; rien à ajouter |
| Windows refuse le son | « Impossible de jouer le son. » |

### 2.5 Interface (V2)

Dans la carte « Son » (`sound-settings.component.ts`), sous la sourdine et son aide :

- Étiquette « Volume des sonneries », curseur natif `<input type="range" min="10" max="100" step="10">` (`data-testid="sound-volume"`), valeur visible « 70 % » (`tabular-nums`), bouton ordinaire « Tester » (`sound-test`). La rangée passe à la ligne si la place manque.
- **Clavier** : celui du navigateur (flèches, Début, Fin). `aria-valuetext="70 %"` : sans lui, un lecteur d'écran peut annoncer la position dans la course, soit 67 %.
- Classe `.range` dans `components.css`, à côté de `.switch` : `accent-color: var(--hb-accent)`, hauteur de 24 px, curseur `pointer`, état désactivé comme `.switch`. Aucune couleur en dur ; le focus global s'applique.
- Désactivés tant que l'état n'est pas lu et hors Tauri. **Jamais** désactivés pendant une écriture : le curseur perdrait le focus.
- Le texte de « Tester » et les erreurs sont effacés au geste suivant dans la carte (test, curseur, sourdine). Tant que l'état n'est pas lu, aucun pourcentage n'est affiché.
- Textes de « Tester » en `role="status"`, erreurs en `role="alert"` (`flash-danger`), comme la sourdine.

**Quand écrire**
- `input` (pendant le glissement) ne change que l'affichage, dans un signal local `draft`.
- `change` (au relâchement, ou à chaque touche) écrit, par `SoundStore.setVolume(v)`, qui passe par `act` comme `setMuted` et met `state.volume` à jour dès le succès, **avant** que `draft` soit vidé. Pendant une sonnerie, l'effet s'entend donc au relâchement.
- Une écriture à la fois. Si la valeur change entre-temps, seule la dernière est écrite ensuite : une touche gardée enfoncée n'empile rien.
- L'affichage est `draft ?? state.volume`. À la fin d'une écriture, `draft` n'est vidé que s'il vaut encore la valeur écrite : une relecture ne fait pas sauter le curseur sous la souris.
- Échec : retour à la valeur enregistrée et « Impossible de changer le volume. »

| Clé (`settings.sound.*`) | Texte |
|---|---|
| `volume` (**réutilisée**, ancien texte déplacé) | Volume des sonneries |
| `volumeValue` | {{ value }} % |
| `windowsVolume` | Ce volume s'ajoute à celui de Windows. Homebase ne peut pas savoir si celui de Windows est à zéro. |
| `test` | Tester |
| `testRinging` | Une sonnerie est déjà en cours, à ce volume. |
| `testMuted` | La sourdine reste active : les rappels ne sonneront pas. |
| `testError` | Impossible de jouer le son. |
| `volumeError` | Impossible de changer le volume. |

### 2.6 Cas limites

- **Volume changé pendant une sonnerie** : la mélodie reprend au début, au nouveau niveau. La coupure est celle d'un nouvel appel à `PlaySoundW`, brève [S, M-R-21]. Le son s'arrête toujours à l'heure prévue.
- **Volume changé pendant un test** : le test finit au niveau d'avant ; recliquer.
- **Sourdine puis retrait** : deux clés distinctes, donc le volume est retrouvé.
- **Base occupée** : échec après 5 s, le curseur revient. Une sonnerie en cours garde son niveau.
- **Passe et changement de volume en même temps** : `gate` les ordonne.
- **Restauration d'une sauvegarde** : le volume restauré s'applique à la sonnerie suivante et s'affiche à la relecture.
- **Changement d'heure, fuseaux, hors ligne, doublons, synchronisation, suppression** : sans objet.

### 2.7 Sécurité

Deux commandes, un seul entier borné chacune, pris dans une liste de dix valeurs. Ni SQL, ni clé, ni chemin, ni son ne vient du front. Un script malveillant dans la WebView pourrait baisser le volume à 10 %, pas couper le son par ce moyen ; il pouvait déjà activer la sourdine. Il pourrait aussi répéter le test : gênant, sans accès de plus.

---

## 3. Sous-lots

| Sous-lot | Fichiers | Après |
|---|---|---|
| **F4** | `widgets/reminders/{reminder-detail.component,reminder-form}.ts`, `widgets/reminders/{reminder-form,reminders.component}.spec.ts`, `core/i18n/fr.{json,spec.ts}` | F3 |
| **V1** | `src/schedule/volume.rs` (nouveau), `src/schedule/{ring,ringer,tick,sound_commands,mod}.rs`, `src/schedule/tests/volume_tests.rs` (nouveau), `src/schedule/tests/sound_commands_tests.rs`, `src/data/{validate,settings}.rs`, `src/data/tests/{validate,settings}_tests.rs`, `src/backup/{config_transfer,config_transfer_tests}.rs`, `src/lib.rs`, `build.rs`, `capabilities/default.json`, `permissions/autogenerated/sound_{set_volume,test}.toml`, `src/capability_tests.rs` | R3 |
| **V2** | `core/sound/sound.store.ts`, `data/{models,repositories,index}.ts`, `data/tauri/tauri-sound.repository.ts`, `core/testing/fake-sound.repository.ts`, `features/settings/sound-settings.component.ts`, `core/theme/components.css`, `core/backup/config-transfer.ts`, `core/i18n/fr.{json,spec.ts}`, `core/sound/sound.store.spec.ts`, `features/settings/sound-settings.component.spec.ts`, `data/tauri/tauri-sound.repository.spec.ts`, et les `.spec.ts` de `core/backup/config-transfer*` | F4 |

- F4 et V2 se suivent (`fr.json`). V1 est disjoint de F4, de V2 et de **R4** (`commands.rs`, `store.rs` et leurs tests) : il peut avancer en parallèle, une seule compilation à la fois.
- V1 seul laisse l'application utilisable : l'ancien front ignore `volume`. V2 est réuni **après** V1.

**Vérification.** Chaque sous-lot : tests ciblés seulement, selon les règles de `CLAUDE.md` une fois `main` intégré. La suite complète est lancée **une seule fois**, en fin de lot, par la session principale. Le relecteur ne la relance pas.

## 4. Critères d'acceptation

**F4**
- **CA-50** Horloge UTC `13:32:40Z` en novembre, fuseau Paris : le formulaire s'ouvre au même jour, `14:32`. À `22:59:30Z` : `23:59`, même jour. À `23:00:10Z` : `00:00`, le lendemain. Avec New York, l'heure de New York.
- **CA-51** Titre saisi seul, puis « Enregistrer » : message `pastTime` sous l'heure, `aria-invalid`, focus sur l'heure, titre, date et heure gardés, aucun appel à `create`. Heure avancée d'une minute après l'heure courante : enregistré. Après ce message, choisir demain, ou une répétition : il disparaît sans enregistrer.
- **CA-52** Ouvert à 23:59:50, enregistré à 00:00:10 : message `past` sous la **date**, rien n'est écrit, saisie gardée.
- **CA-53** Le même, récurrent : enregistré sans message. Rappel existant : date et heure inchangées à l'ouverture ; fini, il peut être renommé. Ouvrir puis fermer un nouveau formulaire ne demande rien.
- **CA-54** Seconde fois 02:30 du passage à l'heure d'hiver : 02:30 proposé, refusé ; 03:00 accepté.

**Volume**
- **CA-55** Dix images bien formées. À 100 : identique à l'image d'avant ce lot. Le pic croît avec le volume ; à 10, il vaut le dixième de celui de 100, à 1 près pour l'arrondi. Aucune ne sature ni ne claque au point de boucle. Deux appels au même niveau rendent la même adresse.
- **CA-56** En base `70` : 70. Absente, `"70"`, `true`, `0`, `5`, `75`, `110`, `70.5`, texte non JSON : 100.
- **CA-57** `sound_set_volume` refuse 0, 15 et 110 sans rien écrire. Écriture en échec : base et volume du `Ringer` inchangés.
- **CA-58** Pendant une sonnerie : un changement relance la boucle au nouveau niveau, sans nouveau `start`, sans demande d'attention, et l'élément finit à l'heure prévue au départ. Même valeur : `Ringer::set_volume` n'est pas appelé. Élément échu et pas encore retiré : aucune relance.
- **CA-59** Rappel, habitude, alarme, minuteur et phase de Pomodoro démarrent tous au volume enregistré, y compris à la première sonnerie après un lancement. Sourdine activée puis retirée : même volume. Lecture du volume en échec : le son part quand même.
- **CA-60** `sound_test` : une lecture sans boucle au volume demandé ; aucune ligne, aucun `rang`, base intacte, volume enregistré inchangé. Pendant une sonnerie : `ringing` et aucun son de plus. En sourdine : joue. `silence` le coupe. Une sonnerie qui tombe pendant le test démarre normalement, et sa fin ne dépend pas de lui.
- **CA-61** `sound.volume` : refusée par `setting_set` et `setting_delete`, lisible, non secrète ; absente de l'export ; ignorée à l'import, qui garde le reste, côté front et côté Rust. Exactement 6 permissions `allow-sound-`.
- **CA-62** Réglages : glisser n'écrit rien, relâcher écrit une fois. Trois changements pendant une écriture lente : deux écritures, la première et la dernière. Une relecture pendant le glissement ne bouge pas le curseur. Échec : valeur enregistrée et message. `aria-valuetext` suit l'affichage. Double clic sur « Tester » : un seul appel. Curseur et bouton désactivés hors Tauri.

**Tests existants à adapter**
- `reminders.component.spec.ts` : « creates a one-shot reminder on Save », « shows a refusal of the command on the right field » et « shows a refusal without a field on the form » supposent l'heure de demain à 09:00 [V] : ils saisissent maintenant une date. « creates a weekly series… » attend le mardi, jour du lendemain [V] : il suit le jour courant. « refuses a past date… » : nouveau texte. Comptent aussi sur « demain 09:00 » : « shows the preview even with an empty title », « does not ask the engine again when only the title changes », « waits for the typing to pause before asking the engine », « lets a late answer lose against the latest one », « warns instead of announcing a success when nothing will ring », « shows an invalid rule on the repetition field », « shows an unknown time zone on the form ». Une aide commune ouvre le formulaire et saisit le 2026-11-17 à 09:00. `render` accepte l'instant de départ et rend l'horloge (CA-50, CA-52, CA-54).
- `reminder-form.spec.ts` : `pastTime` pour aujourd'hui. `fr.spec.ts` : clés et textes de F4 et V2.
- `ringer.rs` : les tests de `chime_wav` et de l'image unique portent sur un niveau. `sound_commands_tests.rs` : `volume` dans l'état attendu. `capability_tests.rs` : liste, et compteur à 6.

## 5. Vérifications manuelles (Marius)

- **M-R-20** Nouveau rappel : la date et l'heure sont celles de maintenant. Saisir seulement un titre et enregistrer : le message est sous l'heure et le titre est toujours là. Avancer l'heure de deux minutes, enregistrer : il sonne. Ouvrir un rappel existant : son heure n'a pas changé.
- **M-R-21** Réglages : « Tester » à 100 %, 50 % et 10 % ; à 10 %, le son reste audible. Lancer un minuteur court et changer le volume pendant qu'il sonne : le niveau change tout de suite, sans silence gênant, et la ligne reste. Activer la sourdine, « Tester », la retirer, puis relancer l'application : le volume est toujours celui choisi.

Le son lui-même passe par du code modifié (`ringer.rs`), et ces deux essais le couvrent. Les essais déjà validés (fenêtre fermée par la croix, pendant un jeu, arrêt depuis la barre, arrêt après une minute, arrêt près de l'horloge) ne sont pas à refaire : ce code ne change pas.

## 6. Non vérifié

- Durée de la coupure quand la boucle change de niveau, et confort d'écoute à 10 % (M-R-21).
- Aspect du curseur avec `accent-color` en clair et en sombre : premier curseur de l'application (vérifications communes de fin de lot).
- Aucune compilation ni aucun test n'a été lancé pour écrire cette spec.
