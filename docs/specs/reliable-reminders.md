# Spec : rappels fiables (refonte, lot 2)

- **Statut** : relue par un second architecte le 2026-12-31, corrections intégrées ; toutes les décisions sont prises par Marius (§2.1 et §2.2). Le code attend la fusion de la corbeille et du lot 6.
- **Source** : `docs/specs/redesign.md`, « Lot 2 ». Contexte : `timers-reminders.md`, `timers-ringing.md`, ADR-003 §3.10.
- **Amende** : `timers-reminders.md`, `timers-ringing.md`, `typed-data-commands.md` et `DESIGN.md`, plus une précision dans `trash.md` (liste exacte au §13).
- **Dépend de** : V15 (corbeille, figée) ; corbeille et lot 6 (`tint-contrast.md`) fusionnés avant tout code de ce lot.
- **Ordre de fusion** : corbeille, lot 6, lot 2 (ce lot, migration **V16**), lot 3 (V17).
- **Données à reprendre** : aucune (Marius n'utilise pas l'application avant la fin de la phase 6).

Dans ce document, **[V]** = vérifié dans le code ou une source, **[S]** = supposé, à confirmer par le test indiqué.

**Vocabulaire**
- *Arrêter la sonnerie* : couper le son en cours, sans rien valider.
- *Acquitter* : dire « j'ai vu », par « OK » (rappel) ou « Terminé » (minuteur, alarme).
- *Sourdine* : réglage durable qui empêche toute sonnerie.

## 1. Périmètre

Inclus :
1. Tous les rappels et les fins de phase du Pomodoro sonnent par Homebase, avec le son des minuteurs.
2. Notifications Windows sans son, sauf celles des habitudes.
3. Sourdine générale dans Réglages, visible sur toutes les pages.
4. Arrêt de la sonnerie depuis n'importe quelle page, même avec une fenêtre de dialogue de Homebase ouverte.
5. « Manqués », séparé de « Sonnés » et placé avant, selon que le son a été joué ou non.
6. Avertissement de « Quitter » si un rappel tombe dans les 24 heures.

Exclu : savoir si Windows bloque les notifications ; une option de son par rappel ; un choix de son ou de volume ; la sourdine depuis la zone de notification ; la reprise d'une sonnerie après un redémarrage ; un signal de Rust vers le front ; un raccourci clavier pour arrêter le son (§5.1) ; la page d'accueil (lot 7), qui réutilisera `missed` (§6.1).

## 2. Décisions

### 2.1 Prises par Marius (2026-12-31)

- **R-1** La sonnerie passe par l'application, pas par Windows. Rappels et Pomodoro utilisent le système des minuteurs.
- **R-2** Tous les rappels sonnent, sans option. La notification Windows reste un affichage, sans son.
- **R-3** La sourdine coupe rappels, Pomodoro, minuteurs et alarmes. Les notifications d'habitudes deviennent alors silencieuses. Hors sourdine, elles gardent leur son Windows actuel. Les habitudes ne sonnent jamais et ne comptent pas dans l'avertissement de « Quitter ».
- **R-4** En sourdine, une icône est visible sur toutes les pages.
- **R-5** « Sonnés » si le son a été joué ; « Manqués » si l'application était fermée ou en sourdine.
- **R-6** La sonnerie d'un rappel s'arrête seule après une minute.
- **R-7** Une sonnerie s'arrête depuis n'importe quelle page, même sans le widget concerné.
- **R-8** Un rappel manqué de plus de 5 minutes ne sonne pas au retour.
- **R-9** L'avertissement de « Quitter » et la section « Manqués » restent.
- **R-11** (2027-01-01) Les notifications Windows de Marius sont coupées et le resteront. Sans elles, il doit savoir **quel** rappel ou **quel** Pomodoro sonne dès qu'il ouvre la fenêtre, quelle que soit la page.

### 2.2 Durée de la sonnerie du Pomodoro

- **R-10 (R-Q1, Marius, 2026-12-31)** La fin d'une phase de Pomodoro sonne une minute si personne ne réagit, comme un rappel. C'est la constante `RING_POMODORO`.

### 2.3 À intégrer avant le code, à cause de R-11

Ces points sont à relire par `architect` et à valider par Marius avant R1 et F1.
- Pendant la sonnerie, la barre du §5.1 répond à R-11, mais deux textes sont trop vagues : « « Dentiste » et 1 autre sonnent » cache un nom, et « Le Pomodoro sonne » ne dit pas quelle phase vient de finir.
- Après la minute de sonnerie, la barre disparaît. Un rappel reste visible seulement dans le widget Rappels (« Sonnés »), un Pomodoro nulle part. Fenêtre ouverte trop tard, rien ne dit ce qui a sonné. Proposition : garder la ligne, sans son, avec l'heure, jusqu'à ce que Marius la ferme.

### 2.4 Techniques

- **R-T1.** Le fait « le son a été joué » est enregistré dans une nouvelle colonne `reminder_deliveries.rang`, **après** le démarrage du son. Il ne peut pas l'être avec la livraison : elle est écrite avant [V, `tick.rs`]. Une base sans cette colonne ne saurait pas distinguer un rappel sonné d'un rappel tombé en sourdine : la migration est nécessaire.
- **R-T2.** Une échéance **par élément** remplace l'échéance commune. Une sonnerie s'arrête quand son dernier élément est acquitté, échu ou arrêté.
- **R-T3.** Un Pomodoro qui sonne vit en mémoire seulement. `ringing = 1` est réservé aux minuteurs en base (V13) [V], et cette table n'est pas reconstruite.
- **R-T4.** La sourdine est une ligne de `settings`, lue par Rust sous le verrou `gate` à chaque fois que quelque chose doit sonner ou notifier. Une valeur absente ou illisible fait sonner : un rappel bruyant vaut mieux qu'un rappel perdu.
- **R-T5.** Changer la sourdine prend le même `gate`. Il ne peut donc pas se glisser entre la lecture du réglage et le démarrage du son ou l'envoi d'une notification. `sound_set_muted` est la **seule** commande qui l'écrit : `setting_set` et `setting_delete`, qui ne prennent pas `gate` et n'arrêtent pas le son, refusent cette clé (§3.3).
- **R-T6.** Pour tenir R-T5, les commandes montrent leurs notifications **dans** `settle`, sous `gate`, et non plus après l'avoir libéré. Une passe le fait déjà [V]. Le paramètre `notices` disparaît des 12 appels de `settle` : c'est plus simple qu'aujourd'hui.
- **R-T7.** L'arrêt global ne prend pas `gate`, comme l'entrée de la zone de notification : il est immédiat, même si une passe attend la base.
- **R-T8.** L'arrêt n'acquitte rien (T-D4 conservée). Un rappel reste dans « Sonnés », un minuteur garde sa ligne.
- **R-T9.** Pas de signal de Rust vers le front (D8 conservée). Le front connaît la prochaine échéance et relit (§5.3).
- **R-T10.** Une seule barre, en haut de la colonne de contenu, montre soit la sonnerie, soit la sourdine. Les deux s'excluent : la sourdine coupe la sonnerie. En haut, elle ne rencontre pas le bandeau d'annulation de C4, à placer en bas. La sonnerie est affichée dans la **couche supérieure** du navigateur (`popover="manual"`) : elle passe devant les fenêtres de dialogue de Homebase (§5.1).
- **R-T11.** « Tout marquer comme vu » envoie la liste des lignes affichées. L'actuel `all` marquerait aussi l'autre groupe, les livraisons d'habitudes et un rappel tombé depuis l'affichage [V].
- **R-T12.** L'avertissement de « Quitter » est un dialogue natif : le menu fonctionne fenêtre cachée, et un dialogue web demanderait un événement Rust vers le front et une permission `core:` interdite par `capability_tests.rs`. Il s'ouvre **hors du thread principal et sans fenêtre propriétaire** : un arrêt de Windows et le menu fonctionnent pendant qu'il est ouvert.
- **R-T13.** Au moindre doute, on laisse quitter : base occupée, délai dépassé ou dialogue impossible à afficher ferment l'application sans avertir. Ne plus pouvoir quitter serait pire.

## 3. Données

### 3.1 Migration `V16__delivery_rang.sql`

```sql
-- V16__delivery_rang : le son du rappel a-t-il été joué ? (spec reliable-reminders 3.1).
-- rang : écrit après un démarrage réussi de la sonnerie ; 0 = application fermée, sourdine,
-- retard ou son impossible à jouer. Toujours 0 pour un rappel d'habitude, qui ne sonne pas.
-- Immuable dès son premier lancement. Pas de BEGIN/COMMIT ni de PRAGMA ici.

ALTER TABLE reminder_deliveries ADD COLUMN rang INTEGER NOT NULL DEFAULT 0
  CHECK (rang IN (0, 1) AND (rang = 0 OR outcome = 'on_time'));
```

À enregistrer dans `db.rs` (version 16, `delivery_rang`) et dans `migrations/checksums.json`. Même forme que V13 (`ADD COLUMN` + `CHECK` citant une autre colonne) [V] ; les lignes existantes prennent `rang = 0`, que le `CHECK` accepte. La table est `STRICT` et son index partiel ne cite pas `rang` [V]. L'insertion actuelle nomme ses colonnes [V] : `rang` y vaut 0 sans la modifier. Aucun index de plus.

La règle « jamais pour une habitude » n'est pas dans le `CHECK` (elle dépend d'une autre table) : elle est tenue par `Notice::rings()` et testée (CA-6).

### 3.2 « Sonnés » et « Manqués »

- **Sonné** = livraison non vue, `rang = 1`.
- **Manqué** = toute autre livraison non vue : application fermée, PC en veille, sourdine, retard de plus de 5 minutes, son impossible à jouer, plantage entre la livraison et l'écriture de `rang`.
- Les livraisons d'habitudes sont enregistrées comme aujourd'hui, avec `rang = 0`. Elles n'apparaissent dans aucun des deux groupes : `unseen_deliveries` les exclut déjà (`habit_id IS NULL`) [V].
- Une livraison sonnée avec `skipped_count > 0` reste dans « Sonnés » ; son badge « +N » dit que les précédentes ont été manquées.
- `rang` ne revient jamais à 0 : arrêter le son ou activer la sourdine ensuite ne change pas le groupe.

### 3.3 Sourdine

- Table `settings`, clé `sound.muted`, valeur JSON `true` ou `false`. En sourdine **seulement** si la valeur est exactement `true`. La clé est une constante unique côté Rust, `data::validate::SOUND_MUTED_KEY`, utilisée par `schedule/store.rs`, `data/settings.rs` et `backup/config_transfer.rs`.
- Elle survit à un redémarrage et figure dans les sauvegardes complètes. Après une restauration, l'icône montre l'état restauré.
- Elle est **exclue de l'export et de l'import de configuration**, comme `dashboard.last` : importer un tableau ne doit pas rendre l'application muette. Deux listes à compléter : `EXCLUDED_SETTING_KEYS` (`core/backup/config-transfer.ts`, qui sert à l'export et à l'import [V]) et la constante `EXCLUDED_SETTING_KEY` de `backup/config_transfer.rs`, qui devient un tableau. Un import ne supprime aucun réglage absent du fichier [V].
- **Clé réservée** : `setting_set` et `setting_delete` refusent `sound.muted` par `DataError::Forbidden`, avant tout accès au disque. Aujourd'hui, elles acceptent toute clé non secrète [V, `data/settings.rs`, `data/validate.rs`] : sans ce refus, un appel pourrait changer la sourdine sans prendre `gate` ni arrêter le son. `setting_get` et `setting_list` ne changent pas.

## 4. Rust

### 4.1 `ring.rs` : une échéance par élément

```rust
pub enum RingItem {
    Session(String),   // minuteur
    Pomodoro(String),  // nouveau, en mémoire seulement
    Delivery { reminder_id: String, occurrence_key: String },
}
#[derive(Debug, Clone, PartialEq, Eq)] // TickReport dérive aussi PartialEq et Eq
pub struct RingEntry { pub item: RingItem, pub name: String, pub max: Duration }
```

L'état devient une table `RingItem` → (nom, échéance), vide quand rien ne sonne. La règle du fichier reste : état et `Ringer` changent sous le même mutex.

| Fonction | Comportement |
|---|---|
| `add(entries, clock) -> bool` | Liste vide : ne fait rien et rend `false`. Sinon, retire les éléments échus (si c'était le dernier, le son est arrêté avant de repartir), puis ajoute. Si rien ne sonne, appelle `ringer.start()` ; s'il échoue, rien n'est gardé et elle rend `false`. Si le son joue déjà, il n'est pas interrompu et elle rend `true`. Un élément déjà présent est remplacé |
| `expire(clock)` | Retire les éléments échus ; arrête le son avec le dernier |
| `time_left(clock)` | Temps restant jusqu'à la **première** échéance, pour réveiller le thread |
| `forget(items)` | Inchangée |
| `forget_pomodoros()` | Nouvelle : retire tous les `Pomodoro` ; arrête le son avec le dernier élément |
| `active(clock) -> Vec<(RingItem, String, Duration)>` | Nouvelle : pour chaque élément non échu, élément, nom et temps restant, triés par échéance |
| `silence()` | Inchangée |

`active` est écrite et testée dans R1, mais utilisée seulement à partir de R2. En attendant, c'est la **fonction** qui porte `#[cfg_attr(not(test), expect(dead_code, reason = "…"))]`, comme quatre fonctions de `store.rs` [V]. Ne pas poser cette marque sur le champ `name` : `RingEntry` dérive `PartialEq`, le champ compte donc comme lu, `expect` ne serait pas satisfait et clippy (`-D warnings`) échouerait. R2 retire la marque.

**Durées** (`schedule/mod.rs`)

| Constante | Valeur | Pour |
|---|---|---|
| `RING_MAX` | 10 minutes | minuteurs **et alarmes** de Minuteurs (`reminders.alarm`), comme aujourd'hui |
| `RING_REMINDER` | 1 minute | rappels |
| `RING_POMODORO` | `RING_REMINDER` | fins de phase (R-10) |

- Un nouvel élément ne prolonge ni ne raccourcit plus les autres (amende T-D8).
- Assertion à la compilation : `MAX_SLEEP` (30 s) est inférieur à `RING_REMINDER`. Une sonnerie démarrée par une commande qui ne réveille pas le thread est ainsi vue avant sa fin.
- `worker.rs` ne change pas : `capped_by_ring` prend déjà `time_left` [V].
- Précision : l'arrêt a lieu à la passe suivante, donc à l'heure, ou 5 s plus tard environ si une passe attend une base occupée.
- L'horloge est monotone et compte le temps de veille (documentation Microsoft de `QueryPerformanceCounter`) [V pour l'API ; S pour `Instant` de Rust]. Au réveil, une sonnerie échue s'arrête dès la première passe.

`Ringer::start` rend un `bool`. `SystemRinger::start` rend le résultat de `PlaySoundW`, que `play` connaît déjà et qui n'est aujourd'hui que journalisé [V]. La demande d'attention dans la barre des tâches reste, réussie ou non.

### 4.2 Une passe (`tick.rs`) et `settle` (`commands.rs`)

Fonction commune `announce(ctx, conn, now, ringing, notices)`, sous `gate`, connexion ouverte, après les écritures :

1. Rien à annoncer : ne rien lire.
2. Lire la sourdine (`store::sound_muted`). Une erreur est journalisée et vaut « pas de sourdine ».
3. Hors sourdine, `ring.add(ringing)`. S'il rend `true`, `store::mark_rang` met `rang = 1` et `updated_at` sur les livraisons concernées, dans une transaction. Une erreur est journalisée : le son continue et le rappel reste « Manqué ».
4. Montrer les notifications (§4.3).

- Le son démarre avant l'écriture de `rang` : une base occupée à ce moment ne retarde pas le son, seulement les notifications, d'environ 5 s au plus.
- `tick` appelle `announce` **avant** de fermer sa connexion (aujourd'hui, `ring.add` vient après). Il l'appelle aussi si la passe a échoué en route, pour ce qui a été écrit, comme aujourd'hui.
- `settle` appelle `announce` lui-même (R-T6) ; `show_notices` n'est plus appelée ailleurs. Envoyer une notification ne bloque pas [V] : `gate` n'est pas tenu plus longtemps par elle.
- `TickReport.ringing` contient des `RingEntry`. Pour un rappel, `max` vaut `RING_MAX` si `row.alarm`, sinon `RING_REMINDER`.
- Une lecture du front ne voit jamais l'état intermédiaire « livré, `rang` pas encore écrit », et rien ne peut marquer la livraison vue entre-temps : `reminder_unseen_deliveries` et `reminder_mark_seen` prennent aussi `gate` [V].

**Pomodoro**
- Une phase finie à l'heure ajoute `RingItem::Pomodoro(id)`. Un `Session` ne conviendrait pas : `handled_items` le jugerait acquitté, puisque `ringing` vaut 0, et le premier « OK » venu le couperait [V].
- `handled_items` : un `Pomodoro` est traité si sa session n'existe plus.
- `start_session` appelle `forget_pomodoros()` après l'insertion réussie d'une session de type Pomodoro. Démarrer un minuteur ou un chrono ne coupe rien.
- `delete_session` oublie aussi `Pomodoro(id)`.
- Aucun bouton de plus dans le widget Pomodoro : la barre globale et le démarrage d'une phase suffisent.

### 4.3 Notifications (`notice.rs`)

- `Notice::Reminder.alarm` devient `habit: bool` (`row.habit_id.is_some()`).
- `rings()` : rappel à l'heure qui n'est pas une habitude ; minuteur ou phase de Pomodoro à l'heure.
- `Notice::Summary` gagne `habit: bool` : vrai si le résumé regroupe au moins une habitude.

| Notification | Hors sourdine | En sourdine |
|---|---|---|
| Rappel, alarme, minuteur, Pomodoro, à l'heure ou en retard | muette | muette |
| Habitude, à l'heure ou en retard | `Reminder`, comme aujourd'hui | muette |
| Résumé sans habitude | muet | muet |
| Résumé avec une habitude | `Default`, sauf si un élément de la même passe demande la sonnerie (règle actuelle) | muet |

Textes et regroupement ne changent pas. Une notification sans nom de son est bien **muette**, et pas « son par défaut » : le plugin ne transmet rien, `notify-rust` 4.18.2 passe `None`, et `tauri-winrt-notification` 0.8.1 écrit `<audio silent="true"/>` [V, sources des trois crates].

### 4.4 Commandes (`schedule/sound_commands.rs`, nouveau)

| Commande | Entrée | Sortie | `gate` |
|---|---|---|---|
| `sound_state` | aucune | `{ muted, ringing: [{ kind, name, leftMs }], nextDueAt }` | oui |
| `sound_stop` | aucune | rien ; ne peut pas échouer | non |
| `sound_set_muted` | `{ muted: boolean }` | rien, ou erreur | oui |

- `kind` : `reminder` (alarmes comprises), `countdown` ou `pomodoro`. `name` : titre ou libellé, éventuellement vide. `nextDueAt` : `store::next_due`, instant UTC ou `null` ; il compte les habitudes, ce qui coûte une relecture inutile et rien d'autre.
- `sound_stop` fait la même chose que l'entrée du menu (`ring.silence()`). Commande `async`, comme les autres.
- `sound_set_muted` écrit `settings`, puis, si `muted`, appelle `ring.silence()`, le tout sous `gate`. Si l'écriture échoue, rien ne change et le son continue. Retirer la sourdine ne rejoue rien.
- SQL dans `store.rs` (`sound_muted`, `set_sound_muted`, `mark_rang`). Aucune garde n'interdit `settings` hors de `data/settings.rs` [V].
- Permissions : `allow-sound-state`, `allow-sound-stop`, `allow-sound-set-muted`, rien d'autre. À mettre à jour : `build.rs`, les deux listes `invoke_handler` de `lib.rs`, `default.json`, `permissions/autogenerated/`, `capability_tests.rs`.

### 4.5 `reminder_mark_seen` et `DeliveryDto`

- `DeliveryDto` gagne `rang: bool`. L'ancien front l'ignore.
- `MarkSeenDto` : `One` est inchangé, `Many { items: Vec<SeenKeyDto> }` est **ajouté**. `All` et `SeenTarget::All` restent acceptés jusqu'au sous-lot R4, qui les retire.
  - `SeenKeyDto { reminderId, occurrenceKey }`, `deny_unknown_fields`, chaque champ vérifié comme pour `One`.
  - De 1 à 200 éléments (`LIST_MAX_LIMIT`), vérifiés avant tout accès au disque ; une transaction ; un élément déjà vu ou supprimé est ignoré ; renvoie le nombre marqué. Un élément mal formé refuse tout.

### 4.6 Fenêtre cachée ou réduite

**Rien ne dépend de la fenêtre** [V] : le planificateur a son propre thread (`homebase-scheduler`, `worker.rs`), le son est joué par `PlaySoundW` dans le processus Rust, et la croix cache la fenêtre sans quitter. Seule la demande d'attention cherche la fenêtre, et son échec est ignoré. Une WebView suspendue ne change rien au son. M-T2 de `timers-ringing.md` (minuteur, fenêtre masquée) est déjà cochée : `ROADMAP.md`, « Vérifications manuelles M-T1 à M-T7 (2026-12-30) : aucun défaut ». M-R-1 la refait pour un rappel.

**Limites impossibles à détecter** : volume à zéro, Homebase coupé dans le mélangeur de volume, casque débranché ou éteint. `PlaySoundW` réussit : le rappel est « Sonné » sans avoir été entendu.

## 5. Interface globale

### 5.1 Barre du son (`core/sound/sound-bar.component.ts`)

Elle est chargée à la demande par `LayoutComponent`, seulement dans Tauri, comme le bandeau de sauvegarde [V]. Elle est donc présente sur toutes les pages, y compris l'accueil du lot 7, sans barre latérale.

**Place.** `<main>` est placé dans une colonne `relative flex min-h-0 min-w-0 flex-1 flex-col` ; la barre est au-dessus de lui, dans le flux, **hors de la zone `inert`** et hors du défilement. Vide, elle ne prend aucune place.

| État | Contenu | Hauteur |
|---|---|---|
| Une sonnerie | `pi pi-bell`, texte tronqué (`title` complet, nom dans `<bdi>`), bouton « Arrêter la sonnerie » (`btn btn-compact`, `data-testid="sound-stop"`) | 32 px |
| Sourdine | à droite, lien vers `/settings#sound` : `pi pi-volume-off` et « Sourdine » | 24 px |
| Rien | vide | 0 |

- Quand elle est visible, la marge haute de `<main>` passe de 16 à 4 px (sélecteur de frère adjacent sur un attribut de la barre). La grille perd alors 20 px pendant une sonnerie et 12 px en sourdine, soit 2,5 et 1,5 px par ligne en 800 × 600. Elle se recalcule seule (`ResizeObserver` de `dashboard.component.ts`) [V].
- Sans dialogue ouvert, rien n'est recouvert : ni la grille, ni un bouton, ni l'ascenseur d'une page.
- Couleurs de surface de DESIGN (`bg-canvas`, bordure), pas d'ombre. Le bouton est **ordinaire** : le vert reste à « Terminé » (TC-Q3 refusée au lot 6). Il porte en `title` : « Arrête le son sans rien valider. »
- **Bandeau d'annulation de C4** : il doit être **en bas** de cette colonne, en flottant. `trash.md` ne fixe pas sa place (§13). Les deux peuvent s'afficher ensemble sans se toucher.

**Avec un dialogue de Homebase ouvert.** Le voile d'un dialogue couvrirait la barre et son bouton. L'état « sonnerie » est donc un élément `popover="manual"`, que le navigateur dessine devant tout le reste, voiles compris. Le widget Recherche fait déjà ainsi (`search.component.html`, et `syncPopover` dans `search.component.ts`) [V].
- La barre garde dans le flux un **emplacement vide de 32 px**. Le contenu de la sonnerie se pose dessus : `position: fixed`, en haut, à 16 px du bord droit, 32 px de haut, largeur selon le texte, au plus `calc(100vw - 88px)` pour ne jamais atteindre la barre latérale (56 px). Aucune mesure en JavaScript. Remettre à zéro les styles par défaut du popover (`margin`, `inset`, `padding`, bordure, couleurs).
- `showPopover` et `hidePopover` sont appelés comme dans Recherche, dans un `try/catch` : sans cette API (jsdom), l'élément reste placé et caché par ses classes.
- Pourquoi c'est sûr : tous les dialogues de Homebase sont des `p-dialog`, placés par `z-index` et non dans la couche supérieure ; aucun ne rend le reste de la page `inert`, aucun ne se ferme par un clic au-dehors (`dismissableMask` n'est jamais activé), et leur piège à focus n'agit que sur la touche Tab [V, `primeng-dialog.mjs`, `primeng-focustrap.mjs`]. Le voile de verrouillage de l'application (`z-1000`) est aussi dépassé, et `sound_stop` ne touche pas la base.
- Un clic sur « Arrêter la sonnerie » coupe le son et laisse le dialogue ouvert, avec sa saisie ; le focus revient dans le dialogue.
- Au clavier, Tab reste dans le dialogue. Il faut le fermer (Échap), puis aller au bouton. Pas de raccourci clavier global : il pourrait gêner la saisie en cours et devrait être appris, pour un cas où la souris suffit.
- La **sourdine** reste dans le flux, sous le voile : son icône est visible, son lien n'est pas nécessaire à ce moment.
- **Limite restante, les dialogues de Windows.** Pendant un choix de fichier ou une demande d'autorisation (accès réseau, application, restauration), la fenêtre de Homebase est bloquée. Pour une demande d'autorisation, le menu près de l'horloge attend aussi : le dialogue occupe le thread principal [V, `consent.rs`, `NativePrompt`]. Il faut répondre au dialogue, ou attendre la fin de la sonnerie.
- Ne jamais ouvrir un `<dialog>` par `showModal()` sans revoir ce point : il rendrait la barre inerte.

**Textes** (`sound.*`)

| Cas | Texte |
|---|---|
| Un élément nommé | « {{ name }} » sonne |
| Minuteur, Pomodoro ou rappel sans nom | Un minuteur sonne / Le Pomodoro sonne / Un rappel sonne |
| Plusieurs | {{ first }} et {{ count }} autre(s), au singulier et au pluriel : « Dentiste » et 1 autre sonnent |
| Bouton | Arrêter la sonnerie |
| Échec | Impossible d'arrêter la sonnerie. Utilisez l'icône de Homebase près de l'horloge. |
| Sourdine (`aria-label` du lien) | Sourdine active. Ouvrir les réglages du son. |

L'entrée « Couper la sonnerie » de la zone de notification devient « Arrêter la sonnerie » : même mot pour le même geste, et pas de confusion avec la sourdine.

**Clavier et lecteur d'écran**
- Ordre de tabulation : barre latérale, barre du son, contenu. L'affichage dans la couche supérieure ne change pas la position dans le document.
- La barre ne prend **jamais** le focus. Une zone `role="status"` permanente et invisible (hors du popover) annonce le texte, plus « Bouton « Arrêter la sonnerie » en haut de la page. ». Elle annonce aussi « Sourdine active » et « Sourdine désactivée » quand l'état change. Le temps restant n'est ni affiché ni annoncé.
- Le bouton disparaît alors qu'il a le focus (clic, fin de la minute) : le focus revient à l'élément qui l'avait avant, s'il existe encore, sinon à `<main>`, qui reçoit `tabindex="-1"`.

### 5.2 Réglages

Nouvelle carte « Son » (`id="sound"`, composant `features/settings/sound-settings.component.ts`), après « Fuseau horaire ». Le lot 11 la rangera dans Système.

- Interrupteur `role="switch"` « Sourdine », `data-testid="sound-muted"`, même forme que le démarrage automatique. Désactivé tant que l'état n'est pas lu et hors Tauri. En cas d'échec, il revient à sa valeur et un message `flash-danger` s'affiche : « Impossible de changer la sourdine. »
- Aide : « Coupe la sonnerie des rappels, du Pomodoro, des minuteurs et des alarmes, ainsi que le son des notifications d'habitudes. Les notifications s'affichent toujours. Un rappel qui tombe en sourdine va dans « Manqués ». »
- Seconde ligne : « Homebase ne peut pas savoir si le volume de Windows est à zéro. »

### 5.3 Quand la barre apparaît et disparaît

`core/sound/sound.store.ts` (`providedIn: 'root'`, importé seulement par la barre et les Réglages) expose `state` (`null` avant la première lecture), `stop()`, `setMuted()` et `refresh()`. Il réutilise `DueRefresher`, qui relit au retour de la fenêtre et 1 s après l'instant armé, et ne programme rien fenêtre cachée [V].

Après chaque lecture, il arme l'instant le plus proche entre `nextDueAt`, 29 s plus tard, et, si quelque chose sonne, le plus court de 4 s et du temps restant. Les instants se calculent avec `addDuration` (`core/time/zoned.ts`).

| Événement, fenêtre visible | Délai au plus |
|---|---|
| Échéance connue : la barre apparaît | environ 1 s après le son |
| Échéance mal suivie (réveil du PC, horloge changée, base occupée) | environ 30 s |
| « Arrêter la sonnerie », sourdine, « OK », « Terminé », nouvelle phase | immédiat |
| Fin de la minute ou des 10 minutes | environ 1 s |
| Arrêt par la zone de notification | environ 5 s |
| Retour de la fenêtre | immédiat (une lecture) |

- `core/sound/sound-changes.ts`, compteur minimal sur le modèle de `CalendarChanges`, est notifié par `ReminderStore.act()` et `TimeSessionStore.act()` après chaque action, réussie ou non. Le `SoundStore` relit alors. Sans cela, un minuteur de 5 s créé après la dernière lecture ne serait vu qu'au bout de 30 s.
- Après `stop()` et `setMuted()`, il relit aussitôt.
- **Lectures croisées** : chaque lecture et chaque action prend un numéro, et une réponse dépassée est ignorée, comme `ReminderStore.sequence` [V]. Sinon, une lecture partie avant l'arrêt pourrait réafficher la barre après lui.
- Lecture en échec : le dernier état connu reste affiché et la relecture est réarmée à 29 s. Si l'erreur est `unavailable` (hors Tauri), aucune barre et plus aucune relecture.

## 6. « Manqués » et « Sonnés » dans Rappels

### 6.1 Front

- `ReminderDelivery.rang: boolean`. `MarkSeenTarget` : `{ kind: 'many', items }` remplace `{ kind: 'all' }`.
- `ReminderStore` expose `missed` (`!rang`, par `dueAt` décroissant) et `rung` (`rang`, ordre actuel). `unseen` reste : le compteur du lot 3 le lit. Le lot 7 lira `missed`.

### 6.2 Interface

- Ordre : « Manqués », « Sonnés », puis les sections actuelles. Une section vide n'est pas rendue.
- « Manqués » : ligne identique à « Sonnés », avec « Prévu : jeu. 31 déc., 10:00 » (jour toujours affiché). Le préfixe « manqué · » disparaît, le titre de section le dit.
- Chaque section a son « Tout marquer comme vu », limité aux lignes affichées, 200 au plus ; les suivantes apparaissent après la relecture.
- Après « OK », le focus va au premier « OK » restant des deux sections, sinon au titre (mécanisme `data-focus-key="rung"`, commun aux deux).
- Une alarme en retard ou tombée en sourdine apparaît dans « Manqués » et dans le bloc de Minuteurs, qui montre toute alarme `on_time` ou `late` non vue (`timers.component.ts`) : comportement conservé.
- Le formulaire d'un rappel et les gabarits de Minuteurs et de Pomodoro ne changent pas.

| Clé (`widgets.reminders.*`) | Texte |
|---|---|
| `missedSection` | Manqués |
| `plannedAt` | Prévu : {{ text }} |
| `markAllMissedOf` (`aria-label`) | Tout marquer comme vu : manqués |
| `markAllRungOf` (`aria-label`) | Tout marquer comme vu : sonnés |

Clés retirées : `missed`, `missedAt` (aussi de la liste attendue de `core/i18n/fr.spec.ts`).

### 6.3 Résumé des comportements

| Cas | Son | Notification | Groupe |
|---|---|---|---|
| Rappel à l'heure, fenêtre visible, réduite ou cachée | 1 minute | muette | Sonnés |
| Même cas, notifications coupées ou « Ne pas déranger » | 1 minute | selon Windows | Sonnés |
| « OK » ou « Tout marquer comme vu » | cesse avec le dernier élément | | vu |
| « Arrêter la sonnerie », ou une minute passée | cesse | | Sonnés |
| Sourdine active à l'heure du rappel | aucun | muette | Manqués, aussitôt |
| Sourdine activée pendant la sonnerie | cesse | | Sonnés |
| Sourdine retirée ensuite | rien n'est rejoué | | inchangé |
| Retour, 5 minutes de retard au plus | 1 minute | muette | Sonnés |
| Retour, plus de 5 minutes et moins de 7 jours | aucun | « Rappel manqué », muette | Manqués |
| Retour, plus de 7 jours | aucun | aucune | Manqués |
| `PlaySoundW` échoue | aucun | muette | Manqués |
| Redémarrage pendant la sonnerie | cesse | | Sonnés |
| Rappel supprimé pendant la sonnerie | cesse | | aucun |
| Minuteur (10 min) et rappel (1 min) ensemble | un seul son, jusqu'à la fin du dernier | muettes | Sonnés |

## 7. « Quitter »

### 7.1 Déroulement (`src/quit.rs`, nouveau)

`tray.rs` appelle `quit::request(app)` au lieu de `app.exit(0)`. La fonction rend la main tout de suite :
1. Un état atomique : libre, lecture en cours, dialogue ouvert. Un second « Quitter » pendant la lecture est ignoré ; pendant que le dialogue est ouvert, il ferme l'application (`app.exit(0)`) : l'utilisateur a insisté.
2. Dans une tâche asynchrone, lecture des rappels proches, bornée à **2 s au total** (attente du verrou comprise). Nouvelle fonction de `store.rs`, seul fichier à contenir ce SQL : `enabled = 1`, `habit_id IS NULL`, `next_fire_at IS NOT NULL`, `next_fire_at <= maintenant + 24 h`. Une échéance déjà passée et pas encore traitée compte. Les alarmes comptent ; les habitudes, les minuteurs et le Pomodoro en cours, non.
3. Aucun rappel, erreur ou délai dépassé : `app.exit(0)`.
4. Sinon, dialogue natif dans `spawn_blocking`.
5. « Quitter », ou dialogue impossible à afficher : `app.exit(0)`. « Réduire », Échap ou croix : la fenêtre `main` est cachée, comme par la croix de l'application, et l'état redevient libre.

24 heures sont une durée écoulée, pas un jour civil : comparaison d'instants UTC. `until` est écrit par `time::formats::format_instant` (`….mmmZ`), la seule forme que V7 accepte dans `next_fire_at` : la comparaison de textes n'est juste qu'à format égal [V]. La sourdine ne change rien à l'avertissement.

**Découpage.** `store::imminent_reminders(conn, until: &str) -> Result<Option<Imminent>, ScheduleError>`, avec `Imminent { count: u32, title: String, time_zone: String, key: String }` (premier par `next_fire_at`, puis `id`). `schedule::imminent(ctx, within)` l'appelle par `locked!` : verrou et connexion sont **libérés avant** le dialogue, sinon le planificateur serait figé tant qu'il est ouvert. `quit.rs` contient les fonctions pures `next_step(&Result<Option<Imminent>, _>) -> Step::{Exit, Ask}` et `quit_text(&Imminent, now, system: &TimeZone)`, plus un trait `QuitPrompt { fn ask(&self, title, body) -> Answer }`. Son implémentation native est sous `cfg(all(windows, not(test)))`, avec une doublure de test, comme `consent.rs`. Un panic ou une tâche perdue vaut `Failed`.

`key` est `next_fire_key` : toujours présent quand `next_fire_at` l'est (contrainte de V7) [V].

### 7.2 Dialogue

`net/targets/task_dialog.rs` est généralisé : `show(hwnd, title, body, labels) -> Answer` avec `Answer::{Proceed, Stay, Failed}`. `Failed` est distinct de `Stay` : le consentement réseau traite les deux comme un refus (comportement inchangé), « Quitter » traite `Failed` comme un départ (R-T13). Le bouton par défaut et Échap restent ceux de l'action sûre. Toujours un seul bloc `unsafe`, pas d'hyperlien. `hwnd` vaut 0 pour « Quitter » : la règle « thread propriétaire de la fenêtre » ne s'applique alors pas.

`decision(hr, pressed)` : `Proceed` si `S_OK` et bouton d'action ; `Stay` si `S_OK` et tout autre identifiant ; `Failed` si l'appel échoue ou si un texte contient un NUL. `task_dialog::wide` reste exporté pour les tests existants (`apps/consent_text.rs`, `backup/restore_consent_tests.rs`). `NativePrompt::ask`, seul appelant actuel de `show` et commun au réseau, aux applications et à la restauration [V], renvoie `true` seulement pour `Proceed`.

| Élément | Texte |
|---|---|
| Titre | Quitter Homebase ? |
| Un rappel | Le rappel « {titre} » est prévu {quand}. Si vous quittez Homebase, vous ne serez pas prévenu à l'heure. |
| Plusieurs | {n} rappels sont prévus dans les 24 prochaines heures. Le premier, « {titre} », est prévu {quand}. Si vous quittez Homebase, vous ne serez pas prévenu à l'heure. |
| Suite commune | « Réduire » garde Homebase dans la zone de notification : les rappels continuent. |
| Boutons | Quitter, Réduire (par défaut) |

- `{quand}` = « aujourd'hui à HH:MM », « demain à HH:MM » ou « le JJ/MM à HH:MM ». Le jour est comparé dans le fuseau du rappel (`jiff`) ; la ville suit si ce fuseau n'est pas celui du système. Ville = dernier segment de l'identifiant IANA, `_` remplacé par une espace : « demain à 09:00 (New York) ». Fuseau illisible : « à HH:MM » seul.
- L'heure est l'heure nominale (`next_fire_key`), comme dans les notifications. Une échéance déjà passée garde le même texte.
- `{titre}` : chaque caractère de `data::validate::is_hidden_char` (NUL, saut de ligne, contrôle de sens d'écriture) est remplacé par une espace, puis le titre est coupé à 80 caractères avec « … ». Les commandes refusent ces caractères, mais pas les contraintes de V7 [V] : une base restaurée peut en contenir, et un NUL ferait quitter sans avertir.
- Textes natifs en français dans le code, comme le reste du menu.

### 7.3 Sorties qui n'avertissent jamais

| Sortie | Pourquoi |
|---|---|
| Arrêt ou déconnexion de Windows | `tao` 0.38.0 ne traite pas `WM_QUERYENDSESSION` ; à `WM_ENDSESSION`, il termine le processus sans passer par le menu [V]. Ne **pas** brancher l'avertissement sur `RunEvent::ExitRequested` ou `Exit`. |
| Redémarrage après une restauration | `request_restart()` ne passe pas par le menu [V]. |
| Mise à jour ou désinstallation | L'installateur ferme le processus sans passer par le menu [S]. |
| Croix de la fenêtre | Elle réduit déjà. |
| Gestionnaire des tâches, plantage | Impossible à intercepter ; « Manqués » prend le relais au retour. |

## 8. Cas limites

- **Changement d'heure, fuseaux** : aucun calcul nouveau. `next_fire_at` est un instant UTC calculé par le moteur ; « Manqués » affiche l'heure dans le fuseau de l'utilisateur, avec le suffixe existant « (09:00 Paris) » si le rappel a un autre fuseau.
- **Veille** : réveil à moins de 5 minutes de l'heure, le rappel sonne et va dans « Sonnés » ; au-delà, « Manqués », sans son. La passe a lieu 30 s au plus après le réveil.
- **Horloge avancée** : les rappels franchis de plus de 5 minutes sont « Manqués ». **Horloge reculée** : règles de l'ADR-003 inchangées ; la clé (rappel, occurrence) empêche un doublon. Une sonnerie en cours garde sa durée [V].
- **Rappel récurrent, plusieurs jours d'absence** : une seule ligne, la dernière occurrence, avec « +N ». Dans « Sonnés » si elle a moins de 5 minutes, sinon dans « Manqués ».
- **Deux occurrences rapprochées d'un même rappel** : chacune a sa propre livraison et sa propre échéance ; aucune ne prolonge l'autre.
- **Ponctuel échu depuis plus de 399 jours** : aucune livraison (inchangé).
- **Plus de 200 livraisons non vues** : les plus anciennes, manquées comprises, n'apparaissent qu'après avoir marqué les autres (inchangé).
- **Plusieurs rappels à la même heure** : un seul son, tous `rang = 1`, chacun son « OK ».
- **Rappel qui tombe pendant une sonnerie de minuteur** : le son joue déjà, donc `rang = 1`.
- **Rappel qui tombe pendant « Tout marquer comme vu »** : absent de la liste envoyée, il reste affiché et continue de sonner.
- **Rappel qui tombe à l'instant de « Arrêter la sonnerie »** : il peut sonner juste après, comme toute nouvelle échéance (comportement actuel du menu).
- **Sourdine activée pendant une passe** : la commande attend `gate`. Le son démarre peut-être, puis s'arrête aussitôt ; le rappel est « Sonné ».
- **Base occupée en activant la sourdine** : échec après 5 s, interrupteur rétabli. « Arrêter la sonnerie » marche quand même.
- **Base illisible** : une passe ne peut rien lire, donc rien ne sonne ; aujourd'hui aussi. Seul le réglage illisible fait sonner.
- **Phase de Pomodoro démarrée alors que la précédente vient de finir** : `settle` termine la première, puis le démarrage coupe son son. Un bref début de son est possible.
- **Redémarrage pendant un Pomodoro qui sonne** : silence ; la phase est dans l'historique, rien n'est à valider.
- **Rappel modifié pendant sa sonnerie** : elle continue jusqu'à « OK » ou sa minute, avec l'ancien nom dans la barre.
- **Rappel qui tombe pendant qu'un formulaire en dialogue est ouvert** : la barre passe devant le voile, l'arrêt ne ferme pas le formulaire.
- **Rappel qui tombe pendant le dialogue de « Quitter »** : le planificateur a son propre thread ; il sonne et s'enregistre normalement.
- **Corbeille** : les rappels sont communs à l'application et sonnent même sans widget (CA-3 de `trash.md`). La barre est alors le seul endroit de l'application pour arrêter le son.
- **Glissement d'une carte quand la barre apparaît** : la grille se recalcule pendant le geste. `angular-gridster2` relit sa position à chaque mouvement de la souris, donc la carte ne reste pas décalée ; elle peut seulement revenir un instant sur sa case, jusqu'au mouvement suivant [V dans le code de la bibliothèque ; à voir en M-R-3].
- **Restauration d'une sauvegarde plus ancienne** : V16 s'applique, `rang = 0` partout ; les livraisons non vues vont dans « Manqués ».
- **Hors ligne, synchronisation, conflits** : sans objet, application locale à un utilisateur.

## 9. Sécurité

- Trois commandes sans plugin ni permission large. Une seule prend un argument, un booléen. Aucun SQL, nom de table, clé de réglage ni chemin ne vient du front.
- `sound.muted` ne se change que par `sound_set_muted` : les commandes génériques de réglages et l'import la refusent ou l'ignorent (§3.3).
- Un script malveillant dans la WebView pourrait activer la sourdine ou arrêter une sonnerie. L'icône rend la sourdine visible et les rappels concernés vont dans « Manqués ». Il pouvait déjà supprimer les rappels.
- Gardes de `capability_tests.rs` : liste exacte des permissions, exactement 3 `allow-sound-`. Les compteurs actuels (16 `allow-reminder-` et `allow-session-`, 7 `allow-habit-`) et les interdits (`core:`, `notification:`, `sql:`) restent. `unsafe` reste limité à `ringer.rs` et `task_dialog.rs`.
- Titres et libellés affichés par interpolation, jamais en HTML. Aucun titre dans les journaux.
- Le titre du rappel entre dans un dialogue natif : texte brut, sans hyperlien, caractères invisibles remplacés, coupé (§7.2). Un NUL qui passerait quand même donne `Failed`.
- Le dialogue de consentement et celui de « Quitter » peuvent coexister ; « Quitter » ne passe volontairement pas par `ConsentGate`. La barre du son ne peut pas couvrir un dialogue de consentement : c'est une fenêtre de Windows, pas de la page.
- `items` est borné et refuse les champs inconnus.

## 10. Critères d'acceptation

**Sonnerie**
- **CA-1** Un rappel ordinaire, une alarme, un minuteur et chacune des trois phases de Pomodoro sonnent à l'heure et à 5 minutes de retard exactement ; pas à 5 min 1 s.
- **CA-2** Un rappel seul cesse de sonner à 60 s, une alarme et un minuteur à 10 minutes, une phase à `RING_POMODORO`.
- **CA-3** Minuteur à 0 s et rappel à 3 min : le rappel quitte la liste à 4 min, le son continue jusqu'à 10 min. Rappel à 0 s et minuteur à 30 s : le son continue jusqu'à 10 min 30 s. Un seul démarrage dans les deux cas. Le thread se réveille à la première échéance.
- **CA-4** Un « OK » sur un rappel ne coupe pas un Pomodoro qui sonne en même temps ; démarrer une phase le coupe, démarrer un minuteur non.
- **CA-5** `rang` vaut 1 après un démarrage réussi ou si le son jouait déjà ; 0 en sourdine, en retard, si `start` rend `false`, ou si l'écriture échoue (le son continue). Un `start` en échec ne laisse aucun état ; l'élément suivant réessaie. `add` d'une liste vide n'appelle rien et rend `false`.
- **CA-6** Une habitude à l'heure ne sonne pas, garde `rang = 0` et n'apparaît ni dans « Manqués » ni dans « Sonnés ».
- **CA-7** La base refuse `rang = 2`, et `rang = 1` avec `late` ou `missed`.
- **CA-8** Le tableau du §4.3 est couvert ligne par ligne, y compris un résumé avec et sans habitude.

**Sourdine**
- **CA-9** En sourdine : aucun appel à `start`, toutes les notifications muettes, rappel dans « Manqués », minuteur toujours à valider.
- **CA-10** L'activer pendant une sonnerie l'arrête ; le rappel reste dans « Sonnés ». La retirer ne rejoue rien.
- **CA-11** Valeurs `false`, `1`, `"true"`, absente, ou lecture en erreur : l'application sonne.
- **CA-12** Test à deux tâches : quand `sound_set_muted(true)` a rendu la main, aucun `start` ni son d'habitude ne suit, et rien ne joue.
- **CA-13** `sound.muted` est absent de l'export ; un import qui le contient l'ignore, côté front et côté Rust. Il survit à un redémarrage. `setting_set` et `setting_delete` refusent cette clé (`forbidden`) sans rien écrire.

**Interface globale**
- **CA-14** Sans aucun widget sur le tableau, et depuis Ressources et Réglages, la barre apparaît en 1 s environ et « Arrêter la sonnerie » coupe le son. Le rappel reste dans « Sonnés », le minuteur garde « Terminé » en vert.
- **CA-15** Les délais du §5.3 sont testés avec une horloge factice, fenêtre cachée comprise : aucune minuterie, puis une lecture au retour. Une lecture partie avant `stop()` et revenue après ne réaffiche pas la barre.
- **CA-16** La barre n'est jamais dans une zone `inert`, ne prend pas le focus, et le rend selon le §5.1. L'icône de sourdine est sur toutes les pages.
- **CA-17** En 800 × 600, clair et sombre, avec un titre de 200 caractères : aucun défilement du tableau, bouton entier, cibles de 24 px au moins ; la barre et le bandeau d'annulation ne se recouvrent pas.
- **CA-18** `sound_state` en échec, ou l'application hors Tauri : aucune exception ; dernier état connu gardé, interrupteur désactivé s'il n'y en a pas.
- **CA-29** Avec une fenêtre de dialogue de Homebase ouverte (tableau, widget, thème, lien, confirmation) : la barre est devant le voile ; un clic coupe le son, le dialogue reste ouvert avec sa saisie et retrouve le focus. En test unitaire : `popover="manual"`, `showPopover` puis `hidePopover` appelés au début et à la fin d'une sonnerie, aucune exception sans cette API, dialogue toujours visible après le clic. L'affichage réel est vu en M-R-3.

**Manqués, sonnés**
- **CA-19** Application quittée à 9 h, rappel à 10 h, relance à 11 h : dans « Manqués », premier groupe, « Prévu : », sans son.
- **CA-20** « Tout marquer comme vu » de « Manqués » laisse « Sonnés » intact, et inversement ; une livraison d'habitude et une livraison arrivée depuis l'affichage restent non vues.
- **CA-21** `reminder_mark_seen` refuse 0 ou 201 éléments et un champ inconnu, sans rien écrire ; `{"kind":"all"}` est refusé à partir de R4.

**Quitter**
- **CA-22** « Quitter » avec un rappel à 24 h : dialogue. Avec un rappel à 24 h et 1 ms, désactivé, ou d'habitude : fermeture directe.
- **CA-23** Dans le dialogue, Entrée, Échap et la croix réduisent ; seul le bouton « Quitter » ferme.
- **CA-24** Base verrouillée : « Quitter » ferme en 2 s environ (hors temps d'arrêt actuel), sans dialogue.
- **CA-25** Second « Quitter » dans le menu, dialogue ouvert : l'application se ferme. Second « Quitter » pendant la lecture : ignoré.
- **CA-26** Tests de `quit_text` : aujourd'hui, demain, autre date, ville d'un autre fuseau, titre de 200 caractères, titre contenant un NUL ou un saut de ligne.
- **CA-27** Une garde vérifie que `tray.rs` n'appelle plus `exit(` et que `quit::` n'apparaît pas dans le bloc `.run(` de `lib.rs`.

**Commun**
- **CA-28** Vérifications communes de `redesign.md` : clair et sombre, 12 teintes, 800 × 600, tailles minimales, clavier, titres longs. Bundle initial à ±2 kB sans relever la référence (estimation non mesurée : moins de 1 kB, surtout des textes).

Commandes, depuis `F:/Marius/Projects/homebase` : `npm run format:check`, `npm run lint`, `npm run test`, `npm run rust:fmt:check`, `npm run rust:lint`, `npm run rust:test`, puis `npm run web:build` et `npm run web:check-bundle`.

## 11. Sous-lots

Chaque sous-lot : Sonnet, revue Opus. En parallèle, un worktree par agent (sinon les compilations se gênent).

| Sous-lot | Contenu | Fichiers | Après |
|---|---|---|---|
| **R1** | V16, échéances par élément (avec `active`), tous les rappels et le Pomodoro, `rang`, lecture de la sourdine, notifications muettes, `many` | `migrations/V16__delivery_rang.sql`, `migrations/checksums.json`, `src/db.rs`, `src/schedule/{ring,ringer,tick,notice,commands,habit_commands,store,mod}.rs`, `src/schedule/tests/*` existants, `src/data/validate.rs` (constante `SOUND_MUTED_KEY` seule), `src/backup/{sqlite,rows_tests,validate_tests}.rs`, `apps/web/src/app/data/migrations.spec.ts` | corbeille et lot 6 fusionnés, R-Q1 tranchée |
| **F1** | Barre du son, réglage | `core/sound/*` (nouveau), `core/layout/layout.component.{html,ts}`, `features/settings/{sound-settings.component,settings.page}.ts`, `data/{models,repositories,index,schedule.tokens}.ts`, `data/tauri/tauri-sound.repository.ts` (nouveau), `core/testing/fake-sound.repository.ts` (nouveau), `core/reminders/reminder.store.ts` et `core/timers/time-session.store.ts` (notification seule), `core/backup/config-transfer.ts`, leurs `.spec.ts`, `core/reminders/schedule-tokens.spec.ts`, `core/i18n/fr.{json,spec.ts}` | corbeille et lot 6 fusionnés |
| **R2** | Trois commandes, permissions, exclusion à l'import, clé réservée | `src/schedule/{sound_commands,mod,store,ring}.rs`, `src/schedule/tests/sound_commands_tests.rs`, `src/lib.rs`, `build.rs`, `capabilities/default.json`, `permissions/autogenerated/sound_*.toml`, `src/capability_tests.rs`, `src/backup/{config_transfer,config_transfer_tests}.rs`, `src/data/{settings,validate}.rs`, `src/data/tests/{settings,validate}_tests.rs` | R1 |
| **F2** | « Manqués » et « Sonnés » | `data/{models,repositories,index}.ts`, `data/tauri/tauri-reminder.repository.ts`, `core/testing/fake-reminder.repository.ts`, `core/reminders/reminder.store.ts`, `widgets/reminders/*`, leurs `.spec.ts`, `widgets/timers/timers.component.spec.ts`, `core/i18n/fr.{json,spec.ts}` | R1, F1 |
| **R3** | « Quitter », libellé du menu | `src/quit.rs` (nouveau), `src/tray.rs`, `src/lib.rs` (`mod`, garde CA-27), `src/net/targets/{task_dialog,consent}.rs`, `src/schedule/{store,mod}.rs`, `src/schedule/tests/store_tests.rs` | R2 |
| **R4** | Retrait de `All`, de `SeenTarget::All` et de leurs tests | `src/schedule/{commands,store}.rs`, `src/schedule/tests/{commands,ringing,store}_tests.rs` | R3, F2 |

- **Vague 1** : R1 et F1 en parallèle (F1 s'appuie sur le contrat du §4.4). **Vague 2** : R2 et F2 en parallèle. **Vague 3** : R3. **Vague 4** : R4. Les fichiers sont disjoints dans chaque vague.
- Chaque étape laisse l'application utilisable. Après R1, l'ancien front marche : il ignore `rang` et envoie `all`. F1 sans R2 : aucune barre, interrupteur désactivé.

**Conflits avec les autres lots**
- **Corbeille**, fusionnée avant. C3 touche `config_transfer.rs` ; C4 et C5 touchent `layout.component.*`, `fr.json`, Réglages, `lib.rs`, `build.rs`, `default.json` et `capability_tests.rs`. F1 garde la place du bandeau de C4, en bas de la colonne, et l'y met s'il est ailleurs.
- **Lot 6**, fusionné avant : partir de ses gabarits. Ne pas réintroduire `btn-primary` dans Rappels, et ne pas toucher au « Terminé » vert de Minuteurs.
- **Lot 3**, fusionné après (V17). Le `<h3>` de Rappels y devient `sr-only` mais garde `id="headingId"` et `tabindex="-1"` : les replis de focus de ce lot continuent sans changement.
- **Lot 4** : sa barre de 48 px est dans la page, sous la barre du son. **Lot 7** : l'accueil doit rester dans `LayoutComponent`. **Lot 9** : son bouton d'arrêt de minuteur acquitte ; garder « Terminé » pour le distinguer.

## 12. Tests existants à adapter

- `schedule/tests/ringing_tests.rs` (R1) : `ordinary_reminders_and_pomodoros_do_not_ring` s'inverse ; `the_summary_of_a_ringing_pass_…_keep_their_sound`, `a_ring_nobody_answers_stops_after_ten_minutes_…`, `a_new_item_joins_the_ring_…_gives_ten_more_minutes` et `a_late_timer_or_alarm_waits_without_sound` suivent les nouvelles règles. La doublure locale de `Ringer` rend un `bool` ; `RecordingRinger` peut simuler un échec. Les appels directs de `ring.add` passent des `RingEntry`.
- `schedule/tests/worker_tests.rs` (R1) : l'appel direct `ring.add(vec![RingItem::Session(…)])` passe une `RingEntry` de durée `RING_MAX`.
- `plan_tests.rs`, `tick_tests.rs`, `commands_tests.rs`, `habit_commands_tests.rs` et, si besoin, `habit_plan_tests.rs`, `habit_store_tests.rs`, `store_tests.rs` (R1) : `alarm` devient `habit` dans `Notice::Reminder`, `habit` dans `Summary`, sons attendus, liste des champs de `DeliveryDto`, tests de `Many`, signature de `settle`.
- Commentaires devenus faux à corriger dans R1 : en tête de `ring.rs` et de `habit_commands.rs`, et dans `schedule/mod.rs` (durée commune, notifications montrées après `gate`).
- `backup/sqlite.rs` : version attendue 16. `rows_tests.rs`, `validate_tests.rs` : lignes V16 valides, `rang = 2` et `rang = 1` avec `late` refusés.
- `backup/validate_tests.rs` : `supported: 15` devient 16 (vers l. 636) ; le cas « archive 15 et migration 16 » devient « archive 16 et migration 17 ». Nouveau test « archive V15 acceptée et migrée, `rang = 0` », sur le modèle de `a_v13_archive_…`.
- `migrations.spec.ts` : bloc V16 sur le modèle de V13.
- `config_transfer_tests.rs`, `config-transfer.service.spec.ts` : `sound.muted` à côté de `dashboard.last`.
- `data/tests/{settings,validate}_tests.rs` (R2) : `sound.muted` refusée à l'écriture et à la suppression, ligne existante intacte, toujours lisible.
- `lib.rs`, `capability_tests.rs` (R2) : listes de commandes et de permissions.
- `task_dialog.rs` (R3) : les tests de `decision` portent sur `Answer` ; ceux des libellés, sur les libellés passés. Le consentement ne change pas.
- `layout.component.spec.ts`, `settings.page.spec.ts`, `reminder.store.spec.ts`, `time-session.store.spec.ts`, `schedule-tokens.spec.ts`, `fr.spec.ts` (F1 : clés `sound.*` et de Réglages).
- `reminder-label.spec.ts` (plus de préfixe « manqué · »), `reminders.component.spec.ts`, `reminder.store.spec.ts`, `tauri-reminder.repository.spec.ts`, `timers.component.spec.ts`, `fr.spec.ts` (qui attend aujourd'hui `missed` et `missedAt`) et les fabriques de `ReminderDelivery` (F2) : champ `rang`, cible `many`.
- `schedule/tests/{commands,ringing,store}_tests.rs` (R4) : les tests de `All` passent à `Many`, ou sont retirés s'ils font double emploi.

## 13. Documents à amender (coordinateur)

**`docs/DESIGN.md`** §3, après « Erreurs », dans le même commit que F1 :
> - **Barre du son** *(amendement, spec reliable-reminders, refonte lot 2)* : en haut de la colonne de contenu, sur toutes les pages, dans le flux et hors du défilement. Une sonnerie : `pi pi-bell`, texte tronqué, bouton ordinaire compact « Arrêter la sonnerie » (32 px), affichés devant les fenêtres de dialogue. La sourdine : lien discret `pi pi-volume-off` et « Sourdine », à droite (24 px). Vide, elle ne prend aucune place. Elle ne prend jamais le focus. Le bandeau d'annulation, lui, flotte en bas. « Arrêter » coupe le son ; « OK » et « Terminé » valident.

**`timers-reminders.md`** : M7 et D9 (sons), §4.4 (`reminder_mark_seen`, `DeliveryDto`), §4.5 (colonne `sound`), §4.8 (« Sonnés », libellé « manqué »), L6 et R4 (« visible dans « Sonnés » » devient « Manqués »), MV2, MV3 et PV2 (son du toast).

**`timers-ringing.md`** : T-D1 (rappels et Pomodoro sonnent aussi), T-D2 (une minute pour un rappel et le Pomodoro ; barre globale parmi les gestes), T-D4 (nouveau libellé), T-D8 (chaque élément garde sa propre durée), §4 (`Ringer::start` rend un `bool`, toasts muets, ordre écriture puis son puis `rang`).

**`typed-data-commands.md`** §4.4 (tableau des clés de réglage), avec R2 : « `sound.muted` est réservée à `sound_set_muted` : `setting_set` et `setting_delete` répondent `forbidden`. »

**`trash.md`** §6.2, avant C4 : « Le bandeau flotte en bas de la colonne de contenu. Le haut est réservé à la barre du son du lot 2. »

## 14. Vérifications manuelles (Marius)

Avec l'application **installée**, haut-parleurs allumés.

- **M-R-1** Rappel à deux minutes, fenêtre réduite près de l'horloge : le son part à l'heure et s'arrête seul après une minute. Refaire en laissant la fenêtre cachée une heure avant l'échéance.
- **M-R-2** Même essai avec les notifications coupées dans Windows, puis en « Ne pas déranger » : le son part quand même. Notifications rétablies : la notification s'affiche sans son à elle.
- **M-R-3** Depuis Ressources, puis Réglages : la barre apparaît et arrête le son. Refaire avec une fenêtre de dialogue ouverte et un texte commencé : la barre est devant, le bouton marche, le texte est toujours là. Sur un tableau, faire glisser une carte au moment où un rappel tombe : la carte suit toujours la souris.
- **M-R-4** Sourdine active : un rappel, un minuteur, une phase de Pomodoro et une habitude tombent sans aucun son. L'icône est visible partout, le rappel est dans « Manqués ». L'activer pendant une sonnerie : silence immédiat.
- **M-R-5** Pomodoro : la fin sonne ; démarrer la phase suivante coupe le son.
- **M-R-6** Quitter, laisser passer un rappel, relancer dix minutes plus tard : « Manqués », sans son.
- **M-R-7** « Quitter » avec un rappel proche, fenêtre visible puis cachée : le dialogue passe au premier plan ; « Réduire », puis « Quitter ». Puis « Quitter » deux fois de suite sans répondre au dialogue : l'application se ferme et son icône disparaît.
- **M-R-8** Dialogue de « Quitter » ouvert, arrêter Windows : l'arrêt n'est pas bloqué. Même essai sans dialogue.
- **M-R-9** Au Narrateur, en écrivant dans une note : la sonnerie est annoncée et le curseur reste dans la note.
- **M-R-10** (remplace M-C-2 de `trash.md`) Notifications Windows coupées. Créer un rappel à deux minutes, supprimer le widget Rappels : le rappel sonne dans l'application et son nom s'affiche. Refaire en supprimant le tableau entier. Refaire fenêtre cachée, puis l'ouvrir pendant la sonnerie sur une autre page : on voit quel rappel sonne. Même essai avec un Pomodoro.

## 15. Non vérifié

- `Instant` de Rust s'appuie sur `QueryPerformanceCounter`, qui compte la veille : source de Rust non relue. L'effet se limite à la fin d'une sonnerie interrompue par une veille.
- Son audible quand la session Windows est verrouillée (à écouter pendant M-R-1).
- Barre réellement visible et cliquable devant un dialogue dans WebView2 : déduit du code, à voir en M-R-3. Si cela échouait, il faudrait fermer le dialogue ou utiliser le menu près de l'horloge.
- Annonce de la sonnerie par le Narrateur quand un dialogue est ouvert : un lecteur d'écran peut ignorer ce qui est hors du dialogue.
- Aspect de la grille pendant un glissement (M-R-3).
- Réaction du dialogue natif à un arrêt de Windows, et son passage au premier plan sans fenêtre propriétaire (M-R-7, M-R-8). `TDF_NO_SET_FOREGROUND` est l'option inverse, à ne pas poser.
- Fermeture par `app.exit(0)` alors que le dialogue est encore ouvert dans son thread (M-R-7).
- Aucune compilation ni aucun test n'a été lancé pour écrire ou relire cette spec.
