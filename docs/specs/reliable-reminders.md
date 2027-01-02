# Spec : rappels fiables (refonte, lot 2)

- **Statut** : **validée par Marius le 2027-01-01**, avec les interprétations I-1 à I-8 et quatre changements (R-18 à R-21), intégrés ici. Relue une seconde fois le même jour : aucun problème technique. Le code commence après la fusion de la PR 66 et l'intégration de `main` dans la branche. Deux ajouts du 2027-01-02 (R-22, R-23) sont dans `sound-volume.md`.
- **Source** : `docs/specs/redesign.md`, « Lot 2 ». Contexte : `timers-reminders.md`, `timers-ringing.md`, `habits.md`, ADR-003 §3.10.
- **Amende** : `timers-reminders.md`, `timers-ringing.md`, `habits.md`, `typed-data-commands.md`, `redesign.md` et `DESIGN.md` (liste exacte au §13).
- **Dépend de** : V15 (corbeille, figée) ; corbeille et lot 6 (`tint-contrast.md`) fusionnés avant tout code de ce lot.
- **Ordre de fusion** : corbeille, lot 6, lot 2 (ce lot, migration **V16**), lot 3 (V17).
- **Données à reprendre** : aucune (Marius n'utilise pas l'application avant la fin de la phase 6).

Dans ce document, **[V]** = vérifié dans le code ou une source, **[S]** = supposé, à confirmer par le test indiqué.

**Vocabulaire**
- *Arrêter la sonnerie* : couper le son en cours, sans rien valider. Depuis la barre, cela retire aussi la ligne de ce qui y est nommé (R-19).
- *Élément* : un rappel, un rappel d'habitude, un minuteur ou une phase de Pomodoro arrivé à l'heure.
- *Ligne* : ce que la barre du son dit d'un élément. Elle est *ouverte* jusqu'à ce qu'on l'arrête, la ferme ou traite l'élément.
- *Résumé* : la ligne unique qui regroupe les rappels tombés en notre absence, « 3 rappels manqués ».
- *Fermer* : retirer la ligne de la barre, sans valider l'élément.
- *Acquitter* : dire « j'ai vu », par « OK » (rappel) ou « Terminer » (minuteur, alarme).
- *Cocher* : marquer l'habitude faite pour un jour, dans le widget Habitudes. C'est la façon de traiter son rappel.
- *Sourdine* : réglage durable qui empêche toute sonnerie.

Sauf précision, « rappel » désigne un rappel du widget Rappels, et « rappel d'habitude » celui d'une habitude.

Le bouton du widget Minuteurs s'appelle « **Terminer** » ; « Terminé » est le texte d'état affiché à côté [V, `widgets.timers.acknowledge` et `widgets.timers.finished`]. `DESIGN.md` et `tint-contrast.md` écrivent « Terminé » pour le bouton : il s'agit du même.

## 1. Périmètre

Inclus :
1. Tous les rappels, ceux des habitudes et les fins de phase du Pomodoro sonnent par Homebase, avec le son des minuteurs.
2. Notifications Windows toutes sans son.
3. Sourdine générale dans Réglages, visible sur toutes les pages.
4. Arrêt de la sonnerie depuis n'importe quelle page, même avec une fenêtre de dialogue de Homebase ouverte.
5. Barre du son : dit ce qui sonne. Si le son s'arrête tout seul, elle dit ce qui a sonné jusqu'à ce qu'on ferme la ligne, même après un redémarrage.
6. Résumé, sur une seule ligne, des rappels tombés pendant que l'application était fermée, avec leur liste.
7. « Manqués », séparé de « Sonnés » et placé avant, selon que le son a été joué ou non.
8. Avertissement de « Quitter » si un rappel tombe dans les 24 heures.
9. Nouveau rappel à l'heure qu'il est, et volume des sonneries : `sound-volume.md`.

Exclu : savoir si Windows bloque les notifications ; une option de son par rappel ou par habitude ; un choix de son ; un volume par rappel ou par habitude ; la sourdine depuis la zone de notification ; la **reprise du son** après un redémarrage (la ligne, elle, est retrouvée) ; un signal de Rust vers le front ; un raccourci clavier pour arrêter le son (§5.1) ; acquitter un rappel ou cocher une habitude depuis la barre ; les rappels d'habitudes dans le widget Rappels ; la page d'accueil (lot 7), qui réutilisera `missed` (§6.1).

## 2. Décisions

### 2.1 Prises par Marius

Le 2026-12-31 :
- **R-1** La sonnerie passe par l'application, pas par Windows. Rappels et Pomodoro utilisent le système des minuteurs.
- **R-2** Tous les rappels sonnent, sans option. La notification Windows reste un affichage, sans son.
- **R-3** La sourdine coupe rappels, Pomodoro, minuteurs et alarmes. *Remplacé par R-18 : les habitudes gardaient leur son Windows et ne sonnaient jamais dans Homebase.* Reste vrai : elles ne comptent pas dans l'avertissement de « Quitter ».
- **R-4** En sourdine, une icône est visible sur toutes les pages.
- **R-5** « Sonnés » si le son a été joué ; « Manqués » si l'application était fermée ou en sourdine.
- **R-6** La sonnerie d'un rappel s'arrête seule après une minute.
- **R-7** Une sonnerie s'arrête depuis n'importe quelle page, même sans le widget concerné.
- **R-8** Un rappel manqué de plus de 5 minutes ne sonne pas au retour.
- **R-9** L'avertissement de « Quitter » et la section « Manqués » restent.

Le 2027-01-01. Les notifications Windows de Marius sont coupées et le resteront : la barre est son seul affichage hors des widgets.
- **R-11** Il doit savoir **quel** rappel ou **quel** Pomodoro sonne dès qu'il ouvre la fenêtre, quelle que soit la page.
- **R-12** Une fois la sonnerie finie **toute seule**, la ligne reste dans la barre, sans son, avec l'heure, jusqu'à ce qu'il la ferme (précisé par R-19).
- **R-13** En sourdine, la même ligne s'affiche, sans son, avec l'heure prévue.
- **R-14** Au lancement, **une seule ligne** résume les rappels tombés pendant que l'application était fermée, par exemple « 3 rappels manqués », avec un accès à la liste.
- **R-15** Si plusieurs lignes s'accumulent, la barre reste compacte et propose « Tout fermer ». Elle ne masque pas le tableau et ne casse pas l'affichage en 800 × 600.
- **R-16** Fermer une ligne ne supprime pas le rappel : il reste dans « Sonnés » ou « Manqués ». S'il est traité dans le widget, sa ligne disparaît.
- **R-17** Les lignes encore ouvertes sont retrouvées après un redémarrage de l'application.

Le 2027-01-01, en validant la spec :
- **R-18** Les rappels d'habitudes sonnent dans l'application et apparaissent dans la barre, comme les autres rappels. La sourdine les coupe aussi. Ils restent hors de l'avertissement de « Quitter ». Si l'habitude est déjà cochée, le rappel ne sonne pas. Manqués, ils n'entrent pas dans le résumé au lancement.
- **R-19** « Arrêter la sonnerie » retire aussi la ligne de la barre, « puisque je l'ai vue ». La ligne reste seulement si le son s'arrête tout seul. Le rappel reste dans « Sonnés ».
- **R-20** Fenêtre étroite : **un seul nom** après le résumé dès que la place manque. Les autres restent dans la liste.
- **R-21** Une habitude « N fois par semaine » dont l'objectif de la semaine est atteint **ne sonne plus et n'ouvre plus de ligne jusqu'à la semaine suivante**. Si un jour est décoché et que l'objectif n'est plus atteint, les rappels reprennent. Même début de semaine et même fuseau que le widget Habitudes.

Le 2027-01-02 (détail dans `sound-volume.md`) :
- **R-22** Nouveau rappel : date et heure de l'ouverture du formulaire ; une heure déjà passée est refusée avec un message à côté du champ.
- **R-23** Volume des sonneries de 10 à 100 %, dans Réglages, avec « Tester ». La sourdine reste séparée.

### 2.2 Durée de la sonnerie du Pomodoro

- **R-10 (R-Q1, Marius, 2026-12-31)** La fin d'une phase de Pomodoro sonne une minute si personne ne réagit, comme un rappel. C'est la constante `RING_POMODORO`.

### 2.3 Interprétations

**Validées par Marius le 2027-01-01**
- **I-1** Démarrer une phase de Pomodoro retire la ligne de la phase précédente : c'est une façon de la traiter.
- **I-2** Un minuteur ou un Pomodoro fini pendant que l'application était fermée a **sa propre ligne**, avec son nom et son heure. Il n'entre pas dans le résumé, qui parle des rappels.
- **I-3** Un rappel en retard de **5 minutes au plus** au retour sonne et a sa propre ligne (suite de R-8). Il n'est pas « manqué ».
- **I-4** La **veille du PC** compte comme une absence : les rappels tombés pendant la veille, à plus de 5 minutes de retard, entrent dans le même résumé.
- **I-5** « Arrêter la sonnerie » **depuis le menu près de l'horloge** coupe le son, mais la ligne **reste**. Ce menu ne montre aucun nom et la fenêtre peut être cachée : il n'a pas vu ce qui sonnait, donc sa raison (« je l'ai vue ») ne s'applique pas.
- **I-6** Depuis la barre, seules partent les lignes des éléments **nommés dans la rangée** au moment du clic. Ce qui est caché derrière « et N autres », ou arrivé juste après l'affichage, se tait mais garde sa ligne.
- **I-7** Une habitude a **au plus une ligne** : le nouveau rappel d'une habitude remplace la ligne des jours d'avant. Sans cela, une habitude quotidienne jamais cochée en ajouterait une par jour.
- **I-8** Un rappel d'habitude **manqué** (plus de 5 minutes de retard) ne laisse aucune trace dans la barre ni dans Rappels : ni son, ni ligne, ni résumé. Seule la case non cochée du widget Habitudes le montre.
- **I-9** *Remplacée par R-21.*

### 2.4 Techniques

- **R-T1.** Le fait « le son a été joué » est enregistré dans une nouvelle colonne `reminder_deliveries.rang`, **après** le démarrage du son. Il ne peut pas l'être avec la livraison : elle est écrite avant [V, `tick.rs`]. Une base sans cette colonne ne saurait pas distinguer un rappel sonné d'un rappel tombé en sourdine : la migration est nécessaire. Il est écrit aussi pour les habitudes : la barre en a besoin pour dire « a sonné » ou « sans son ».
- **R-T2.** Une échéance **par élément** remplace l'échéance commune. Une sonnerie s'arrête quand son dernier élément est traité, fermé, échu ou arrêté.
- **R-T3.** Un Pomodoro qui sonne est un `RingItem::Session`, comme un minuteur, avec sa propre durée. `ringing = 1` reste réservé aux minuteurs en base (V13) [V]. Un élément attend encore l'utilisateur tant que sa ligne est ouverte (`alert_open`, R-T14) : une seule règle pour tous.
- **R-T4.** La sourdine est une ligne de `settings`, lue par Rust sous le verrou `gate` à chaque fois que quelque chose doit sonner. Une valeur absente ou illisible fait sonner : un rappel bruyant vaut mieux qu'un rappel perdu.
- **R-T5.** Changer la sourdine prend le même `gate`. Il ne peut donc pas se glisser entre la lecture du réglage et le démarrage du son. `sound_set_muted` est la **seule** commande qui l'écrit : `setting_set` et `setting_delete`, qui ne prennent pas `gate` et n'arrêtent pas le son, refusent cette clé (§3.3).
- **R-T6.** *Retirée le 2027-01-01.* Elle déplaçait l'envoi des notifications sous `gate` pour que la sourdine coupe à coup sûr le son des habitudes. Toutes les notifications sont maintenant muettes : leur moment n'importe plus. `settle` garde son paramètre `notices`, et les notifications restent montrées comme aujourd'hui.
- **R-T7.** Couper le son ne prend pas `gate` et ne touche pas la base, comme l'entrée de la zone de notification : c'est immédiat et cela ne peut pas échouer, même si une passe attend la base.
- **R-T8.** Le bouton de la barre fait **deux appels distincts**, dans cet ordre : `sound_stop` (silence), puis `sound_close` avec les éléments nommés (R-19, I-6). Le silence n'attend donc jamais la base. Si la seconde étape échoue, le son est coupé et la ligne reste, avec « Fermer ». Aucune commande de plus. Rien n'est acquitté (T-D4 conservée) : un rappel reste dans « Sonnés », un minuteur garde « Terminer », une habitude reste à cocher.
- **R-T9.** Pas de signal de Rust vers le front (D8 conservée). Le front connaît la prochaine échéance et relit (§5.3).
- **R-T10.** Une seule barre, **sur une seule rangée de 32 px au plus**, en haut de la colonne de contenu. Elle montre ce qui sonne, ou bien les lignes sans son et la sourdine côte à côte. Sonnerie et sourdine s'excluent : la sourdine coupe la sonnerie. Le bandeau d'annulation de la corbeille flotte en bas de la même colonne [V, `layout.component.html`] : ils ne se rencontrent pas. Pendant la sonnerie, la barre est dans la **couche supérieure** du navigateur (`popover="manual"`) : elle passe devant les fenêtres de dialogue de Homebase (§5.1).
- **R-T11.** « Tout marquer comme vu » et « Tout fermer » envoient la liste des éléments affichés. Un « tout » décidé par Rust traiterait aussi un rappel tombé depuis l'affichage ; l'actuel `all` marque en plus l'autre groupe et les livraisons d'habitudes [V].
- **R-T12.** L'avertissement de « Quitter » est un dialogue natif : le menu fonctionne fenêtre cachée, et un dialogue web demanderait un événement Rust vers le front et une permission `core:` interdite par `capability_tests.rs`. Il s'ouvre **hors du thread principal et sans fenêtre propriétaire** : un arrêt de Windows et le menu fonctionnent pendant qu'il est ouvert.
- **R-T13.** Au moindre doute, on laisse quitter : base occupée, délai dépassé ou dialogue impossible à afficher ferment l'application sans avertir. Ne plus pouvoir quitter serait pire.
- **R-T14.** Une ligne ouverte est un drapeau **positif** en base, `alert_open`, dans `reminder_deliveries` et dans `time_sessions`, à 0 par défaut. Il est mis à 1 par l'écriture même qui enregistre la livraison ou la fin de la session : un plantage ne perd pas la ligne. Pourquoi pas l'inverse (« fermée le… ») : tout l'historique paraîtrait ouvert après la migration. Pourquoi pas `seen_at` : fermer vaudrait « OK », ce que R-16 interdit. Pourquoi pas une table à part : deux colonnes suffisent, et la suppression en cascade vient avec.
- **R-T15.** Ligne à soi ou résumé : cela se déduit de `outcome`, sans rien enregistrer de plus. `on_time` (sonné, en sourdine ou son impossible) a sa propre ligne. `late` et `missed` (application fermée, PC en veille, plus de 5 minutes de retard) entrent dans **un seul** résumé pour un rappel, et n'ouvrent **rien** pour une habitude. Un résumé non fermé et de nouveaux manqués forment un seul résumé, avec le nouveau total.
- **R-T16.** La liste est un **panneau ouvert depuis la barre**, et rien d'autre. Un lien vers le widget Rappels ne marcherait pas s'il n'existe pas ou s'il est sur un autre tableau ; une page serait à refaire au lot 7.
- **R-T17.** Tout ce qui sonne a une ligne ouverte. Fermer une ligne qui sonne coupe donc aussi son son : il ne reste jamais un son dont la barre ne dit rien.
- **R-T18.** « Habitude déjà cochée » n'a besoin d'aucun code dans le planificateur : cocher écrit le jour dans les exceptions du rappel, dans la même transaction [V, `set_habit_check`, `sync_habit_reminder`, `habit_exdates`]. Une occurrence exclue n'est pas livrée, donc ne sonne pas, même après une veille ou un redémarrage.

## 3. Données

### 3.1 Migration `V16__sound_bar.sql`

```sql
-- V16__sound_bar : son joué et lignes ouvertes de la barre du son (spec reliable-reminders 3.1).
-- rang : écrit après un démarrage réussi de la sonnerie, rappels d'habitudes compris ; 0 =
-- application fermée, sourdine, retard ou son impossible à jouer.
-- alert_open : 1 = la ligne est encore dans la barre du son. 0 par défaut : l'historique déjà
-- présent n'ouvre aucune ligne. Jamais 1 pour un rappel d'habitude en retard (tenu par le Rust).
-- Immuable dès son premier lancement. Pas de BEGIN/COMMIT ni de PRAGMA ici.

ALTER TABLE reminder_deliveries ADD COLUMN rang INTEGER NOT NULL DEFAULT 0
  CHECK (rang IN (0, 1) AND (rang = 0 OR outcome = 'on_time'));

ALTER TABLE reminder_deliveries ADD COLUMN alert_open INTEGER NOT NULL DEFAULT 0
  CHECK (alert_open IN (0, 1) AND (alert_open = 0 OR seen_at IS NULL));

ALTER TABLE time_sessions ADD COLUMN alert_open INTEGER NOT NULL DEFAULT 0
  CHECK (alert_open IN (0, 1) AND (alert_open = 0
    OR (kind <> 'stopwatch' AND end_reason IS NOT NULL AND end_reason = 'completed')));

CREATE INDEX reminder_deliveries_alert_open_idx ON reminder_deliveries (due_at)
  WHERE alert_open = 1;
CREATE INDEX time_sessions_alert_open_idx ON time_sessions (ends_at) WHERE alert_open = 1;
```

Les changements du 2027-01-01 ne modifient que les commentaires de ce fichier : colonnes, `CHECK` et index restent bons pour les habitudes, dont une livraison qui sonne est aussi `on_time` et non vue.

À enregistrer dans `db.rs` (version 16, `sound_bar`) et dans `migrations/checksums.json`. Même forme que V13 (`ADD COLUMN` + `CHECK` citant une autre colonne) [V] ; les lignes existantes prennent 0 partout, que les `CHECK` acceptent. Les deux tables sont `STRICT` [V].

- **Index.** La barre relit toutes les 30 s environ, et rien ne purge ni les livraisons ni `time_sessions` [V] : les deux index partiels évitent de relire tout l'historique. L'index existant des livraisons non vues ne convient pas : les livraisons d'habitudes restent non vues, et il grossit sans fin. La requête écrit `alert_open = 1` **en littéral**, pas en paramètre lié : sinon, SQLite n'utilise pas un index partiel.
- L'insertion d'une session nomme ses colonnes [V] : `alert_open` y vaut 0 sans la modifier.
- La règle « pas de ligne pour une habitude en retard » n'est pas dans le `CHECK` (elle dépend d'une autre table) : elle est tenue par l'insertion, et testée (CA-6).

**Qui écrit `alert_open`**

| Écriture | Effet |
|---|---|
| Livraison d'un rappel (`record_firing_detailed`) | 1 dans le même `INSERT`, quel que soit `outcome` |
| Livraison d'un rappel d'habitude | 1 si `outcome` vaut `on_time`, et 0 sur les autres livraisons du même rappel, dans la même transaction (I-7) ; `late` ou `missed` : 0, et rien d'autre ne change |
| Fin d'un minuteur ou d'une phase (`complete_session`) | 1 dans le même `UPDATE` si la fin date de 7 jours au plus (`CATCHUP_WINDOW`), la condition actuelle de `ringing` ; sinon 0 |
| `mark_seen` (`One`, `Many` ; `All` retiré par R4) | 0 dans le même `UPDATE` ; le `CHECK` l'exige |
| `acknowledge_session`, et donc « Terminer » et « Relancer » | 0 dans le même `UPDATE` |
| Démarrage d'une phase de Pomodoro (`insert_session`) | 0 sur les autres phases, dans la transaction de l'insertion : au plus une ligne de Pomodoro (I-1) |
| Cocher un jour (`set_habit_check`, `done = true`) | 0 sur la livraison de **ce jour**, dans la transaction de la coche |
| Archiver une habitude | 0 sur toutes ses livraisons, dans la même transaction |
| `sound_close` | 0 |
| Suppression d'un rappel, d'une habitude ou d'une session | la ligne part avec sa rangée (cascade existante) [V, V7 et V8] |

Un minuteur dont la ligne est ouverte a toujours `ringing = 1` : les deux sont mis ensemble, et « Terminer » retire les deux. L'inverse est possible : ligne fermée, minuteur encore à terminer.

**Sauvegarde, restauration, purge, export**
- Les contrôles d'une archive comparent tout le schéma et rejouent les `CHECK` [V, `validate.rs`] : V16 est couverte sans code de plus.
- Archive V15 : V16 s'applique, aucune ligne ne s'ouvre. Archive V16 : les lignes ouvertes au moment de la sauvegarde reviennent, comme le reste.
- La purge de la corbeille ne touche ni aux livraisons ni aux sessions [V, `trash_purge.rs`]. L'export de configuration ne les contient pas [V].

### 3.2 « Sonnés » et « Manqués »

- **Sonné** = livraison non vue, `rang = 1`.
- **Manqué** = toute autre livraison non vue : application fermée, PC en veille, sourdine, retard de plus de 5 minutes, son impossible à jouer, plantage entre la livraison et l'écriture de `rang`.
- **Les habitudes ne sont dans aucun des deux groupes**, même sonnées : `unseen_deliveries` les exclut (`habit_id IS NULL`) [V] et ce filtre reste. Marius ne l'a pas demandé, et leur widget est Habitudes (`habits.md`, H6).
- Une livraison sonnée avec `skipped_count > 0` reste dans « Sonnés » ; son badge « +N » dit que les précédentes ont été manquées.
- `rang` ne revient jamais à 0 : arrêter le son, fermer la ligne ou activer la sourdine ensuite ne change pas le groupe.
- Le résumé de la barre et la section « Manqués » ne comptent pas la même chose : un rappel tombé en sourdine est dans « Manqués », mais il a sa propre ligne dans la barre (R-13).

### 3.3 Sourdine

- Table `settings`, clé `sound.muted`, valeur JSON `true` ou `false`. En sourdine **seulement** si la valeur est exactement `true`. La clé est une constante unique côté Rust, `data::validate::SOUND_MUTED_KEY`, utilisée par `schedule/store.rs`, `data/settings.rs` et `backup/config_transfer.rs`.
- Elle survit à un redémarrage et figure dans les sauvegardes complètes. Après une restauration, l'icône montre l'état restauré.
- Elle est **exclue de l'export et de l'import de configuration**, comme `dashboard.last` : importer un tableau ne doit pas rendre l'application muette. Deux listes à compléter : `EXCLUDED_SETTING_KEYS` (`core/backup/config-transfer.ts`, qui sert à l'export et à l'import [V]) et la constante `EXCLUDED_SETTING_KEY` de `backup/config_transfer.rs`, qui devient un tableau. Un import ne supprime aucun réglage absent du fichier [V].
- **Clé réservée** : `setting_set` et `setting_delete` refusent `sound.muted` par `DataError::Forbidden`, avant tout accès au disque. Aujourd'hui, elles acceptent toute clé non secrète [V, `data/settings.rs`, `data/validate.rs`] : sans ce refus, un appel pourrait changer la sourdine sans prendre `gate` ni arrêter le son. `setting_get` et `setting_list` ne changent pas.
  - Le refus est dans `validate::setting_key_for_write` et dans `settings::delete_setting`. **Jamais** dans `is_secret_setting_key` : l'import l'utilise et refuserait alors le fichier entier (`SecretSetting`) [V, `config_transfer.rs`], au lieu d'ignorer la clé.
  - Le commentaire de `DataError::Forbidden` (`data/error.rs`), « "Secret" setting key », devient « clé secrète ou réservée » (en anglais dans le code).
- **Volume** : clé `sound.volume`, réservée et exclue de l'export et de l'import comme `sound.muted` (`sound-volume.md` §2.3).

## 4. Rust

### 4.1 `ring.rs` : une échéance par élément

```rust
pub enum RingItem {            // inchangé
    Session(String),           // minuteur ou phase de Pomodoro
    Delivery { reminder_id: String, occurrence_key: String }, // rappel ou habitude
}
#[derive(Debug, Clone, PartialEq, Eq)] // TickReport dérive aussi PartialEq et Eq
pub struct RingEntry { pub item: RingItem, pub max: Duration }
```

L'état devient une table `RingItem` → échéance, vide quand rien ne sonne. Aucun nom n'y est gardé : les textes viennent de la base (§4.4). La règle du fichier reste : état et `Ringer` changent sous le même mutex.

| Fonction | Comportement |
|---|---|
| `add(entries, clock) -> bool` | Liste vide : ne fait rien et rend `false`. Sinon, retire les éléments échus (si c'était le dernier, le son est arrêté avant de repartir), puis ajoute. Si rien ne sonne, appelle `ringer.start()` ; s'il échoue, rien n'est gardé et elle rend `false`. Si le son joue déjà, il n'est pas interrompu et elle rend `true`. Un élément déjà présent est remplacé |
| `expire(clock)` | Retire les éléments échus ; arrête le son avec le dernier |
| `time_left(clock)` | Temps restant jusqu'à la **première** échéance, pour réveiller le thread |
| `items()` | Inchangée : `forget_handled` s'en sert [V] |
| `forget(items)` | Inchangée : arrête le son avec le dernier élément, et n'appelle **pas** `stop` si rien ne sonnait |
| `active(clock) -> Vec<(RingItem, Duration)>` | Nouvelle : éléments non échus et temps restant |
| `silence()` | Inchangée |

`active` est écrite et testée dans R1, mais utilisée seulement à partir de R2. En attendant, c'est la **fonction** qui porte `#[cfg_attr(not(test), expect(dead_code, reason = "…"))]`, comme quatre fonctions de `store.rs` [V]. R2 retire la marque.

**Durées** (`schedule/mod.rs`)

| Constante | Valeur | Pour |
|---|---|---|
| `RING_MAX` | 10 minutes | minuteurs **et alarmes** de Minuteurs (`reminders.alarm`), comme aujourd'hui |
| `RING_REMINDER` | 1 minute | rappels et rappels d'habitudes |
| `RING_POMODORO` | `RING_REMINDER` | fins de phase (R-10) |

- Un nouvel élément ne prolonge ni ne raccourcit plus les autres (amende T-D8).
- Assertion à la compilation : `MAX_SLEEP` (30 s) est inférieur à `RING_REMINDER`. Une sonnerie démarrée par une commande qui ne réveille pas le thread est ainsi vue avant sa fin.
- `worker.rs` ne change pas : `capped_by_ring` prend déjà `time_left` [V].
- Précision : l'arrêt a lieu à la passe suivante, donc à l'heure, ou 5 s plus tard environ si une passe attend une base occupée.
- L'horloge est monotone et compte le temps de veille (documentation Microsoft de `QueryPerformanceCounter`) [V pour l'API ; S pour `Instant` de Rust]. Au réveil, une sonnerie échue s'arrête dès la première passe.

`Ringer::start` rend un `bool`. `SystemRinger::start` rend le résultat de `PlaySoundW`, que `play` connaît déjà et qui n'est aujourd'hui que journalisé [V]. La demande d'attention dans la barre des tâches reste, réussie ou non. Le volume ajoute `set_volume` et `play_once` au trait (`sound-volume.md` §2.3).

### 4.2 Une passe (`tick.rs`) et `settle` (`commands.rs`)

Fonction commune `announce(ctx, conn, now, ringing)`, sous `gate`, connexion ouverte, après les écritures. Elle remplace les deux appels actuels de `ring.add` :

1. Rien à sonner : ne rien lire.
2. Lire la sourdine (`store::sound_muted`). Une erreur est journalisée et vaut « pas de sourdine ».
3. Hors sourdine, lire le volume et l'appliquer (`sound-volume.md` §2.3), puis `ring.add(ringing)`. S'il rend `true`, `store::mark_rang` met `rang = 1` et `updated_at` sur les livraisons concernées, habitudes comprises, dans une transaction. Une erreur est journalisée : le son continue et le rappel reste « Manqué ».

- Le son démarre avant l'écriture de `rang` : une base occupée à ce moment ne retarde pas le son.
- `tick` appelle `announce` **avant** de fermer sa connexion (aujourd'hui, `ring.add` vient après), puis montre les notifications comme aujourd'hui. Il l'appelle aussi si la passe a échoué en route, pour ce qui a été écrit, comme aujourd'hui.
- `settle` appelle `announce` à la place de `ring.add`. Sa signature ne change pas, et les commandes montrent toujours leurs notifications après avoir libéré `gate` (R-T6 retirée).
- `TickReport.ringing` contient des `RingEntry`. Pour une livraison, `max` vaut `RING_MAX` si `row.alarm` et pas d'habitude, sinon `RING_REMINDER`. Pour une session, `RING_MAX` si c'est un minuteur, sinon `RING_POMODORO`.
- La ligne (`alert_open`) est écrite avec la livraison ou la fin de session, donc **avant** le son et que l'on soit en sourdine ou non (R-13).
- Une lecture du front ne voit jamais l'état intermédiaire « livré, `rang` pas encore écrit », et rien ne peut marquer la livraison vue entre-temps : `reminder_unseen_deliveries` et `reminder_mark_seen` prennent aussi `gate` [V], comme `sound_state` et `sound_close`.

**Ce qui fait sortir un élément de la sonnerie.** `handled_items` a une seule règle : un élément attend encore l'utilisateur si sa rangée existe et a `alert_open = 1`. Aujourd'hui, elle regarde `ringing` pour une session et `seen_at` pour une livraison [V] : un Pomodoro serait jugé acquitté dès le premier « OK » venu, et une habitude cochée continuerait de sonner. Toutes les façons de traiter un élément remettent `alert_open` à 0 (§3.1).

**Pomodoro**
- Une phase finie à l'heure ajoute `RingItem::Session(id)` avec `RING_POMODORO`.
- Après une insertion réussie, `start_session` appelle `forget_handled` pour une phase de Pomodoro : la précédente, dont la ligne vient d'être fermée dans la transaction, se tait. Démarrer un minuteur ou un chrono ne coupe rien.
- Insertion refusée (limite, phase déjà en cours) : la transaction est annulée, la ligne et le son restent.
- Aucun bouton de plus dans le widget Pomodoro : la barre et le démarrage d'une phase suffisent.

**Habitudes** (`habit_commands.rs`)
- Le planificateur ne change pas : une occurrence d'un jour coché est déjà exclue (R-T18).
- `set_habit_check` avec `done = true` appelle `store::close_habit_alerts(conn, habit_id, Some(day))` dans sa transaction, **que la coche soit nouvelle ou non**, puis `forget_handled` après la validation. Le jour se compare aux 10 premiers caractères de `occurrence_key`, qui est l'heure nominale dans le fuseau du rappel, comme `habit_exdates` [V]. Décocher ne rouvre rien.
- `set_habit_archived(true)` appelle `close_habit_alerts(conn, habit_id, None)`, puis `forget_handled`. `update_habit` et `delete_habit` appellent `forget_handled` : le rappel a pu être supprimé. Aucune de ces quatre fonctions ne le fait aujourd'hui [V], parce qu'une habitude ne sonnait pas.
- `forget_handled`, privée à `commands.rs`, devient `pub(super)`. Elle est appelée **après** `tx.commit()` (ou après le `DELETE`) et **avant** la relecture du DTO, dans le bloc `locked!` : une relecture en échec n'empêche pas le silence.
- La signature de `record_firing_detailed` ne change pas : le SQL lit `habit_id` du rappel dans la même transaction. `alert_open` vaut 1 si `outcome = 'on_time'` ou si `habit_id IS NULL`. Les anciennes lignes d'une habitude ne sont fermées que si la livraison vient d'être **insérée** (`rows_affected() > 0`) avec `on_time`.
- `HabitRow`, les DTO et les sept commandes ne changent pas.

### 4.3 Notifications (`notice.rs`, `notifier.rs`)

**Toutes les notifications Windows de Homebase deviennent muettes**, habitudes comprises : Homebase joue lui-même le son. C'est plus simple qu'aujourd'hui :
- le champ `Toast.sound`, les sons `Reminder`, `Alarm` et `Default`, et les deux règles qui les retiraient (`render`, `show_notices`) disparaissent ; `notifier.rs` n'appelle plus `.sound()` [V : seul usage] ;
- `Notice::Reminder.alarm` disparaît aussi ;
- `rings()` : rappel ou rappel d'habitude à l'heure ; minuteur ou phase de Pomodoro à l'heure.

Textes et regroupement ne changent pas. Une habitude en retard affiche encore « Rappel manqué », si Windows accepte les notifications. Une notification sans nom de son est bien **muette**, et pas « son par défaut » : le plugin ne transmet rien, `notify-rust` 4.18.2 passe `None`, et `tauri-winrt-notification` 0.8.1 écrit `<audio silent="true"/>` [V, sources des trois crates].

### 4.4 Commandes (`schedule/sound_commands.rs`, nouveau)

| Commande | Entrée | Sortie | `gate` |
|---|---|---|---|
| `sound_state` | aucune | `{ muted, volume, alerts: AlertDto[], total, nextDueAt }` | oui |
| `sound_stop` | aucune | rien ; ne peut pas échouer | non |
| `sound_set_muted` | `{ muted: boolean }` | rien, ou erreur | oui |
| `sound_close` | `{ items: AlertKey[] }`, 1 à 200 | nombre de lignes fermées, ou erreur | oui |
| `sound_set_volume` | `{ volume: number }` | rien, ou erreur (`sound-volume.md` §2.3) | oui |
| `sound_test` | `{ volume: number }` | `'played'`, `'ringing'` ou `'failed'` | non |

```ts
type AlertDto =
  | { kind: 'reminder'; reminderId: string; occurrenceKey: string; habit: boolean;
      name: string; timeZone: string; dueAt: string;
      outcome: 'on_time' | 'late' | 'missed'; rang: boolean;
      skippedCount: number; leftMs: number | null }
  | { kind: 'session'; id: string; sessionKind: TimeSessionKind; name: string;
      dueAt: string; leftMs: number | null };
type AlertKey =
  | { kind: 'reminder'; reminderId: string; occurrenceKey: string }
  | { kind: 'session'; id: string };
```

**`sound_state`**
- `alerts` : lignes ouvertes, par `dueAt` décroissant, 200 au plus (`LIST_MAX_LIMIT`). `total` : leur nombre réel. Une alarme de Minuteurs est un `reminder`. `habit` vaut vrai pour un rappel d'habitude.
- `leftMs` : temps de sonnerie restant, lu dans `ring.active()` ; `null` si l'élément ne sonne pas. C'est la seule chose qui vienne de la mémoire. `name` est le titre ou le libellé **actuel**, éventuellement vide. `dueAt` d'une session est `ends_at`.
- `nextDueAt` : `store::next_due`, instant UTC ou `null` ; il compte aussi les habitudes [V], ce qui est maintenant nécessaire.
- Lecture seule : elle ne lance pas de passe.

**`sound_stop`** fait la même chose que l'entrée du menu (`ring.silence()`). Commande `async`, comme les autres. Elle ne ferme aucune ligne : c'est la barre qui appelle ensuite `sound_close` (R-T8).

**`sound_set_muted`** écrit `settings`, puis, si `muted`, appelle `ring.silence()`, le tout sous `gate`. Si l'écriture échoue, rien ne change et le son continue. Retirer la sourdine ne rejoue rien.

**`sound_close`**
- `deny_unknown_fields` ; chaque champ est vérifié comme pour `MarkSeenDto::One` (identifiant, clé d'occurrence), et le nombre aussi, avant tout accès au disque. Un élément mal formé refuse tout.
- Une transaction met `alert_open = 0` et `updated_at` sur les lignes encore ouvertes. Une ligne déjà fermée, vue ou supprimée est ignorée, sans erreur.
- **Ensuite** seulement, `forget_handled(ctx, conn, items)`, toujours sous `gate` : elle retire les éléments reçus, puis tout élément en mémoire dont la ligne n'est plus ouverte. Le son s'arrête si plus rien ne sonne.
- Écriture en échec : les lignes restent, et le son aussi s'il jouait. « Arrêter la sonnerie » coupe toujours le son.
- Elle n'écrit jamais `seen_at`, `ringing` ni une coche d'habitude.

SQL dans `store.rs` (`sound_muted`, `set_sound_muted`, `mark_rang`, `open_alerts`, `close_alerts`, `close_habit_alerts`), seul fichier à contenir du SQL sur ces tables. `open_alerts` exige `alert_open = 1` en littéral (§3.1) et lit `habit_id` pour remplir `habit` ; elle ne filtre **pas** les habitudes. Aucune garde n'interdit `settings` hors de `data/settings.rs` [V].

Permissions : `allow-sound-state`, `allow-sound-stop`, `allow-sound-set-muted`, `allow-sound-close`, puis `allow-sound-set-volume` et `allow-sound-test` (V1), rien d'autre. À mettre à jour : `build.rs`, les deux listes `invoke_handler` de `lib.rs`, `default.json`, `permissions/autogenerated/`, `capability_tests.rs`.

### 4.5 `reminder_mark_seen` et `DeliveryDto`

- `DeliveryDto` gagne `rang: bool`. L'ancien front l'ignore.
- `MarkSeenDto` : `One` est inchangé, `Many { items: Vec<SeenKeyDto> }` est **ajouté**. `All` et `SeenTarget::All` ont été retirés par R4.
  - `SeenKeyDto { reminderId, occurrenceKey }`, `deny_unknown_fields`, chaque champ vérifié comme pour `One`.
  - De 1 à 200 éléments (`LIST_MAX_LIMIT`), vérifiés avant tout accès au disque ; une transaction ; un élément déjà vu ou supprimé est ignoré ; renvoie le nombre marqué. Un élément mal formé refuse tout.
- Marquer vu ferme aussi la ligne (§3.1).

### 4.6 Fenêtre cachée ou réduite

**Rien ne dépend de la fenêtre** [V] : le planificateur a son propre thread (`homebase-scheduler`, `worker.rs`), le son est joué par `PlaySoundW` dans le processus Rust, et la croix cache la fenêtre sans quitter. Seule la demande d'attention cherche la fenêtre, et son échec est ignoré. Une WebView suspendue ne change rien au son. La ligne est en base : elle attend l'ouverture de la fenêtre. M-T2 de `timers-ringing.md` (minuteur, fenêtre masquée) est déjà cochée : `ROADMAP.md`, « Vérifications manuelles M-T1 à M-T7 (2026-12-30) : aucun défaut ». M-R-1 la refait pour un rappel.

**Limites impossibles à détecter** : volume à zéro, Homebase coupé dans le mélangeur de volume, casque débranché ou éteint. `PlaySoundW` réussit : le rappel est « Sonné » sans avoir été entendu. Le son s'arrête alors tout seul et la ligne reste dans la barre : c'est le filet.

### 4.7 Objectif de la semaine atteint (R-21)

- Même moyen que pour un jour coché (`habits.md`, D3) : des exceptions dérivées, recalculées par `sync_habit_reminder` dans la transaction de la coche ou de l'habitude. Le planificateur ne change pas.
- Semaine = semaine ISO, du lundi au dimanche, comme `startOfIsoWeek`. Une coche est une date murale : sa semaine ne dépend d'aucun fuseau. Exigence = celle de `weekRequired` (`core/habits/habit-stats.ts`) : N, ou `min(N, jours restants)` dans la semaine de début ; les coches d'avant `start_on` ne comptent pas.
- Pour chaque semaine qui touche `[J−1, J+1]`, si l'exigence est atteinte, **tous les jours de cette semaine** s'ajoutent aux jours cochés avant `habit_exdates`, qui ne garde que ce qui est à venir. 14 exceptions au plus. La semaine suivante n'est jamais touchée : les rappels y reprennent seuls.
- Quand une coche ou une modification de l'habitude fait atteindre l'exigence, les lignes ouvertes de l'habitude se ferment (`close_habit_alerts(conn, habit_id, None, now)`) et le son cesse. Si c'est une semaine **passée** qui devient atteinte (un jour oublié, coché le lundi), seules les lignes de ses sept jours se ferment : le rappel du jour continue.
- **Limite acceptée** : les exceptions ne sont recalculées qu'à une écriture. Un objectif déjà atteint au moment de la mise à jour, ou dans une sauvegarde plus ancienne restaurée, n'est pris en compte qu'à la coche ou à la modification suivante, au plus tard le lundi.
- **Fuseau** : J et l'heure du rappel suivent le fuseau enregistré dans le rappel, qui est celui de l'utilisateur à sa création. Les deux ne diffèrent que si le fuseau est changé ensuite : approximation déjà acceptée (`habits.md`, L13).

## 5. Interface globale

### 5.1 Barre du son (`core/sound/sound-bar.component.ts`)

Elle est chargée à la demande par `LayoutComponent`, seulement dans Tauri, comme le bandeau de sauvegarde [V]. Elle est donc présente sur toutes les pages, y compris l'accueil du lot 7, sans barre latérale.

**Place.** `<main>` est déjà dans une colonne `relative flex min-h-0 min-w-0 flex-1 flex-col` [V] ; la barre est au-dessus de lui, dans le flux, **hors de la zone `inert`** et hors du défilement. Vide, elle ne prend aucune place.

| État | Contenu, de gauche à droite | Hauteur |
|---|---|---|
| Sonnerie | `pi pi-bell`, « Sonne : », 3 noms au plus, « et N autres », « Arrêter la sonnerie » (`data-testid="sound-stop"`), « Voir la liste (4) » | 32 px |
| Une seule ligne, sans son | `pi pi-bell`, texte complet avec l'heure, « Fermer » | 32 px |
| Résumé seul, 2 rappels ou plus | « 3 rappels manqués », « Voir la liste (3) », « Fermer » | 32 px |
| Plusieurs lignes sans son, barre large | le **résumé d'abord** s'il existe, puis les **2 lignes les plus récentes** en forme courte, « et N autres », « Voir la liste (6) », « Tout fermer » | 32 px |
| Plusieurs lignes sans son, barre étroite (R-20) | la même chose avec **1 seule** ligne récente, et « et N autres » qui compte une ligne de plus | 32 px |
| Sourdine seule | à droite, lien vers `/settings#sound` : `pi pi-volume-off` et « Sourdine » | 24 px |
| Rien | vide | 0 |

Avec des lignes sans son, la sourdine est à droite de la même rangée, réduite à son icône (le lien garde son `aria-label` et un `title`).

- **Hauteur maximale : 32 px, une rangée, quel que soit le nombre de lignes** (R-15). Boutons `btn btn-compact` (28 px).
- Quand elle est visible, la marge haute de `<main>` passe de 16 à 4 px (sélecteur de frère adjacent sur un attribut de la barre). La grille perd alors 20 px, ou 12 px en sourdine seule, soit 2,5 et 1,5 px par rangée en 800 × 600. Elle se recalcule seule (`ResizeObserver` de `dashboard.component.ts`) [V]. Ces 20 px durent tant qu'une ligne est ouverte ; `widget-cards.md` compte déjà avec.
- Sans dialogue ouvert, rien n'est recouvert : ni la grille, ni un bouton, ni l'ascenseur d'une page.
- Couleurs de surface de DESIGN (`bg-canvas`, bordure), pas d'ombre. Tous les boutons sont **ordinaires** : le vert reste à « Terminer » (TC-Q3 refusée au lot 6).

**Barre large ou étroite (R-20)**
- Seuil : **960 px** de largeur de la barre (`60rem`), soit une fenêtre d'environ 1 040 px. Au-dessus, chacun des deux noms a au moins 100 px même dans le cas le plus chargé (sourdine, résumé, dates d'un autre jour) [S, calcul sur des largeurs estimées, vu en M-R-11]. En dessous, un seul nom.
- **CSS seul**, sans mesure en JavaScript : le `@container` est sur la seule rangée des lignes sans son ; la sonnerie et la liste, en `position: fixed`, sont **en dehors**. La seconde ligne porte `@max-[60rem]:hidden`. « et N autres » est rendu **deux fois**, avec ses deux nombres exacts : l'un `@max-[60rem]:hidden`, l'autre `hidden @max-[60rem]:inline`. Un nombre nul n'est pas rendu. Même procédé que dans Objectifs [V, `goals.component.html`]. `display: none` retire aussi la version cachée au lecteur d'écran.
- La règle est la même avec ou sans résumé.
- Elle ne s'applique **pas** à une sonnerie : ses noms, 3 au plus, sont les mêmes à toute largeur, chacun tronqué pour soi. La barre doit savoir lesquels elle a écrits pour « Arrêter la sonnerie » (I-6), et une règle CSS ne le dit pas au code.

**Les nombres, toujours la même règle**
- « **et N autres** » compte ce que la rangée **ne dit pas**. Pendant une sonnerie : seulement les éléments qui **sonnent** et ne sont pas nommés. Hors sonnerie : les éléments ouverts qui ne sont pas écrits ; un résumé écrit n'y entre pas, puisqu'il dit déjà son nombre. À 0, le texte disparaît.
- « **Voir la liste (4)** » porte le nombre **total** d'éléments ouverts, manqués compris. Le bouton est là dès 2 éléments ouverts, sonnerie ou non.
- Exemple : un minuteur sonne et trois rappels ont été manqués. La rangée dit « Sonne : minuteur « Pâtes » » et « Voir la liste (4) », sans « et 3 autres », qui ferait croire que quatre choses sonnent.
- Plus de 200 éléments ouverts : la lecture est coupée, donc le résumé écrit le nombre lu suivi de « + » (« 200+ rappels manqués »). Le bouton et « et N autres » utilisent `total`.

**Un titre long ne cache rien d'utile.** Chaque nom est dans son propre `<bdi>` tronqué, avec le titre complet en `title`. Le résumé, les heures, « et N autres » et les boutons ne rétrécissent jamais. En 800 × 600, la rangée a 720 px et le nom écrit après le résumé garde environ 75 à 120 px [S, M-R-11].

**« Arrêter la sonnerie » depuis la barre (R-19)**
1. Au clic, la barre retient les éléments **nommés** dans la rangée, puis appelle `sound_stop`. Le silence est immédiat.
2. Les lignes nommées disparaissent aussitôt de l'écran, et `sound_close` les ferme en base. Le reste de ce qui sonnait devient des lignes sans son (I-6).
3. Si `sound_close` échoue (base occupée 5 s), les lignes reviennent, sans son, avec « Fermer » et le message « Son arrêté, mais la ligne n'a pas pu être retirée. »
4. Si `sound_stop` échoue, `sound_close` n'est pas appelée et rien ne change à l'écran, sauf le message d'échec.
5. Application verrouillée (restauration) : seul le silence a lieu, les lignes restent.

**Clics répétés** (« Fermer » et « Tout fermer », dans la barre et dans la liste)
1. Un clic dont `event.detail > 1` est ignoré : c'est la fin d'un double clic, et la rangée a pu bouger entre les deux. Même règle que dans Minuteurs [V, `timers.component.ts`, `repeated`].
2. Tout geste, souris ou clavier, est ignoré pendant **500 ms après un changement que l'utilisateur n'a pas fait en fermant** : arrivée d'un élément, départ dû à autre chose, début ou fin de sonnerie (« Arrêter la sonnerie » compris). Sans cela, « Fermer » pourrait apparaître sous la souris au moment du clic.
3. Sa **propre** fermeture ne déclenche pas ce délai : si la relecture ne retire que ce qu'il vient de fermer, « Fermer » reste actif tout de suite. Fermer plusieurs lignes à la suite reste donc confortable, au clavier comme à la souris, au rythme de simples clics.
4. Garder Entrée enfoncée ne ferme qu'une ligne (`event.repeat` ignoré).

Ces gestes ignorés le sont sans message ni changement d'aspect. « Arrêter la sonnerie » n'est jamais ignoré pour couper le son ; son second clic ne trouve plus rien à fermer. Un double clic dessus retire donc les lignes nommées, et aucune autre.

**Une erreur** (arrêt ou fermeture) remplace le texte de la rangée, sans la grandir, jusqu'au prochain geste ou au prochain changement de la liste.

**Textes** (`sound.*`)

| Cas | Texte complet | Forme courte (à plusieurs) |
|---|---|---|
| Rappel qui a sonné | « Dentiste » a sonné, prévu à 10:00 | « Dentiste » 10:00 |
| Rappel à l'heure sans son (sourdine, son impossible) | « Dentiste », prévu à 10:00, sans son | « Dentiste » 10:00 |
| Habitude qui a sonné | Habitude « Méditer » : rappel de 20:00 | habitude « Méditer » 20:00 |
| Habitude sans son | Habitude « Méditer » : rappel de 20:00, sans son | habitude « Méditer » 20:00 |
| Minuteur | Minuteur « Pâtes » terminé à 10:05 | minuteur « Pâtes » 10:05 |
| Minuteur sans nom | Minuteur terminé à 10:05 | minuteur 10:05 |
| Pomodoro avec un libellé | Pomodoro « Rédaction » : travail terminé à 10:25 | Pomodoro « Rédaction », travail 10:25 |
| Pomodoro sans libellé | Pomodoro : travail terminé à 10:25 (ou pause courte terminée, pause longue terminée) | Pomodoro, travail 10:25 (ou pause courte, pause longue) |
| Résumé, un rappel | Rappel manqué : « Dentiste », prévu à 10:00 | 1 rappel manqué |
| Résumé, plusieurs | 3 rappels manqués | 3 rappels manqués |

| Cas | Texte |
|---|---|
| Sonnerie | Sonne : {éléments séparés par des virgules} |
| Élément qui sonne | « Dentiste » ; habitude « Méditer » ; minuteur « Pâtes » ; minuteur ; Pomodoro « Rédaction », travail terminé ; Pomodoro, travail terminé ; Pomodoro, pause courte terminée ; Pomodoro, pause longue terminée |
| Exemple à plusieurs, barre large | 3 rappels manqués, « Dentiste » 10:00, minuteur « Pâtes » 10:05 et 2 autres |
| Le même, barre étroite | 3 rappels manqués, « Dentiste » 10:00 et 3 autres |
| Suite | et {{ count }} autre(s), au singulier et au pluriel |
| Boutons | Arrêter la sonnerie ; Voir la liste ({{ total }}) ; Fermer ; Tout fermer |
| `title` d'« Arrêter la sonnerie » | Arrête le son et retire la ligne, sans rien valider. |
| `title` de « Fermer » et « Tout fermer » | Retire de la barre sans rien valider. |
| Échec d'un arrêt | Impossible d'arrêter la sonnerie. Utilisez l'icône de Homebase près de l'horloge. |
| Arrêt réussi, ligne non retirée | Son arrêté, mais la ligne n'a pas pu être retirée. |
| Échec d'une fermeture | Impossible de fermer. Réessayez. |
| Sourdine (`aria-label` du lien) | Sourdine active. Ouvrir les réglages du son. |

- L'heure est celle qui était **prévue** (`dueAt`), dans le fuseau de l'utilisateur. Si ce n'est pas aujourd'hui, le jour est ajouté : « prévu le jeu. 31 déc. à 10:00 », « rappel du jeu. 31 déc. à 20:00 », et en forme courte « 31 déc. 10:00 ». Le jour est réévalué à chaque lecture, donc après minuit. Un rappel d'un autre fuseau garde le suffixe « (09:00 Paris) » dans le texte complet et dans la liste, pas dans la forme courte.
- Un rappel sans titre s'écrit « rappel ». Le nom d'une habitude est le titre de son rappel, toujours celui de l'habitude [V, `habit_commands.rs`].
- Le libellé d'un Pomodoro est celui saisi au démarrage ; le widget n'en donne qu'aux phases de travail [V, `pomodoro.component.ts`]. Les phases reprennent ses noms réels : Travail, Pause courte, Pause longue [V].
- La liste et l'annonce utilisent les mêmes textes, libellé du Pomodoro compris. Le cœur n'importe pas un widget : textes et calcul sont dans `core/sound/sound-label.ts`, avec `TimeDisplay`, `toLocalDate` et `zoneCity`.

L'entrée « Couper la sonnerie » de la zone de notification devient « Arrêter la sonnerie » : même mot pour le même geste sur le son, et pas de confusion avec la sourdine. Elle ne retire aucune ligne (I-5).

#### Les gestes

| Geste | Son | Ligne | Rappel, habitude, minuteur, Pomodoro |
|---|---|---|---|
| « Arrêter la sonnerie », **dans la barre** | tout s'arrête | celles des éléments **nommés** disparaissent ; les autres restent, sans son | rappel dans « Sonnés » ; minuteur et alarme attendent toujours « Terminer » ; habitude toujours à cocher ; Pomodoro : rien d'autre à faire |
| « Arrêter la sonnerie », **près de l'horloge** | tout s'arrête | toutes restent, sans son, avec l'heure | inchangé |
| Fin de la minute ou des 10 minutes | l'élément se tait | reste, sans son, avec l'heure | inchangé |
| « Fermer » | l'élément se tait ; le son cesse avec le dernier | disparaît pour de bon | comme « Arrêter » dans la barre ; un rappel sans son reste dans « Manqués » |
| « Fermer » du résumé | sans effet | le résumé disparaît | rappels toujours dans « Manqués » |
| « Tout fermer » | ce qui est affiché et sonne se tait | tous les éléments ouverts et lus disparaissent, écrits dans la rangée ou non | rien n'est validé |
| « OK », « Tout marquer comme vu » (Rappels) | l'élément se tait | disparaît | vu |
| Cocher le jour (Habitudes) | l'élément se tait | celle de ce jour disparaît | habitude faite |
| Décocher (Habitudes) | rien ne reprend | rien ne revient | si l'heure est encore à venir, le rappel sonnera |
| « Terminer », « Relancer » (Minuteurs) | l'élément se tait | disparaît | validé ; « Relancer » démarre un nouveau minuteur |
| Démarrer une phase de Pomodoro | la phase précédente se tait | sa ligne disparaît (I-1) | nouvelle phase |
| Supprimer le rappel, l'habitude ou la session ; archiver l'habitude | l'élément se tait | disparaît | supprimé ou archivé |
| Activer la sourdine | tout s'arrête | **reste** | inchangé |

- Activer la sourdine ne retire pas de ligne : c'est un réglage, pas une réponse à ce qui sonne.
- « Tout fermer » n'est pas sur la rangée pendant une sonnerie : la rangée n'offre alors que l'arrêt, le geste attendu. Il est dans la liste, et coupe le son de ce qu'il ferme (R-T17).
- **Minuteurs et alarmes** : arrêter, fermer ou laisser finir le son ne valide jamais le minuteur. Le widget garde « Terminer » en vert ; c'est lui qui le fait.
- Un élément arrivé entre l'affichage et le clic n'est pas dans la liste envoyée : sa ligne reste (R-T11, I-6).

#### La liste (`core/sound/sound-list.component.ts`)

« Voir la liste » ouvre un panneau sous la barre. Il marche sur toutes les pages, sans le widget Rappels (R-14).

- **Contenu** : titre « Rappels et minuteurs » ; les lignes, habitudes comprises, de la plus récente à la plus ancienne, avec le nom entier sur plusieurs lignes si besoin, « sonne » si c'est le cas, et « Fermer » pour chacune ; puis le groupe « Manqués pendant que Homebase était fermé ou en veille », avec « Prévu : jeu. 31 déc., 10:00 », « +N » s'il y a des occurrences sautées, et **un seul** « Fermer » pour le groupe ; enfin « Tout fermer ». Un groupe vide n'est pas rendu. Une habitude n'a jamais « +N ».
- Au-delà de 200 : « Les 200 plus récents sur {{ total }} ». Les suivants apparaissent après fermeture.
- **Place** : `popover="manual"`, `position: fixed`, à 36 px du haut et 16 px du bord droit, largeur `min(480px, calc(100vw - 88px))`, hauteur au plus `min(320px, 60dvh)`, défilement à l'intérieur. En 800 × 600, il s'arrête à 356 px : le bandeau d'annulation, en bas, reste libre.
- Il couvre une partie du tableau **seulement** quand l'utilisateur l'ouvre, et ne s'ouvre jamais seul.
- **Masquer le panneau** : bouton `pi pi-times` (« Masquer la liste »), Échap, clic au-dehors, changement de page, ou plus rien à montrer. Masquer la liste ne ferme aucune ligne. Un clic sur la rangée de la barre n'est pas « au-dehors ».
- **Échap** : tant que la liste est ouverte, un écouteur `keydown` sur `document`, en phase de **capture**, la masque et arrête la propagation (`preventDefault`, `stopPropagation`), **où que soit le focus**. Modèle : `widget-menu.component.ts` (`listen`) [V], retiré avec un `AbortController`. Ce sont les dialogues de Homebase eux-mêmes qui écoutent `(document:keydown.escape)`, et non `p-dialog`, qui a toujours `[closeOnEscape]="false"` [V, `dashboard-form-dialog.component.ts` et les sept autres]. Traiter Échap seulement dans le panneau ne suffirait pas : avec le focus sur `<body>`, le dialogue se fermerait.
- Une touche **maintenue** ne compte que pour un appui : Échap gardée enfoncée masque la liste et ne ferme pas le dialogue dessous. Un appui ne ferme qu'une couche (`stopImmediatePropagation`).
- **Précisions de F3** : « Voir la liste » est désactivé au verrouillage ; un second clic masque la liste ; « +N » s'affiche aussi sur une ligne sonnée ; « Tout fermer » est en pied fixe, et le « Fermer » des manqués à droite de leur titre. Au-delà de 200, une ligne ancienne qui remonte après une fermeture n'est ni une arrivée ni une annonce.
- Aucun bouton « OK » ni case à cocher : valider reste au widget. La liste dit ce qui s'est passé, elle ne le remplace pas.

#### Avec un dialogue de Homebase ouvert

Le voile d'un dialogue couvrirait la barre et son bouton. L'état « sonnerie » est donc un élément `popover="manual"`, que le navigateur dessine devant tout le reste, voiles compris. Le widget Recherche fait déjà ainsi (`search.component.html`, et `syncPopover` dans `search.component.ts`) [V].
- La barre garde dans le flux un **emplacement vide de 32 px**. Le contenu de la sonnerie se pose dessus : `position: fixed`, en haut, à 16 px du bord droit, 32 px de haut, largeur selon le texte, au plus `calc(100vw - 88px)` pour ne jamais atteindre la barre latérale (56 px). Aucune mesure en JavaScript. Remettre à zéro les styles par défaut du popover (`margin`, `inset`, `padding`, bordure, couleurs).
- `showPopover` et `hidePopover` sont appelés comme dans Recherche, dans un `try/catch` : sans cette API (jsdom), l'élément reste placé et caché par ses classes.
- Pourquoi c'est sûr : tous les dialogues de Homebase sont des `p-dialog`, placés par `z-index` et non dans la couche supérieure ; aucun ne rend le reste de la page `inert`, aucun ne se ferme par un clic au-dehors (`dismissableMask` n'est jamais activé), et leur piège à focus n'agit que sur la touche Tab [V, `primeng-dialog.mjs`, `primeng-focustrap.mjs`]. Le voile de verrouillage de l'application (`z-1000`) est aussi dépassé, et `sound_stop` ne touche pas la base.
- Un clic sur « Arrêter la sonnerie » coupe le son, retire la ligne et laisse le dialogue ouvert, avec sa saisie ; le focus revient dans le dialogue.
- Au clavier, Tab reste dans le dialogue. Il faut le fermer (Échap), puis aller au bouton. Pas de raccourci clavier global : il pourrait gêner la saisie en cours et devrait être appris, pour un cas où la souris suffit.
- **Les lignes sans son et la sourdine** restent dans le flux, sous le voile : visibles, mais à fermer après le dialogue. Rien ne presse plus.
- **Application verrouillée** (restauration, `AppLock`) : « Fermer », « Tout fermer » et le lien de la sourdine sont désactivés et la liste se masque ; « Arrêter la sonnerie » coupe toujours le son, sans retirer de ligne.
- **Limite restante, les dialogues de Windows.** Pendant un choix de fichier ou une demande d'autorisation (accès réseau, application, restauration), la fenêtre de Homebase est bloquée. Pour une demande d'autorisation, le menu près de l'horloge attend aussi : le dialogue occupe le thread principal [V, `consent.rs`, `NativePrompt`]. Il faut répondre au dialogue, ou attendre la fin de la sonnerie.
- Ne jamais ouvrir un `<dialog>` par `showModal()` sans revoir ce point : il rendrait la barre inerte.

#### Clavier et lecteur d'écran

- Ordre de tabulation : barre latérale, barre du son, liste si elle est ouverte, contenu. L'affichage dans la couche supérieure ne change pas la position dans le document.
- La barre ne prend **jamais** le focus d'elle-même. Ouvrir la liste met le focus sur son titre (`tabindex="-1"`) ; le bouton porte `aria-expanded` et `aria-controls`.
- Chaque « Fermer » de la liste a un nom complet : « Fermer : « Dentiste » », « Fermer : habitude « Méditer » », « Fermer : rappels manqués ».
- **Focus après un geste** : fermer une ligne dans la liste le donne au « Fermer » suivant, sinon au précédent, sinon au titre. Masquer la liste le rend à « Voir la liste », ou, **si un dialogue est ouvert, à l'élément de ce dialogue qui l'avait** avant l'ouverture de la liste ; un clic au-dehors laisse le focus là où l'on a cliqué. Si l'élément qui a le focus disparaît (arrêt, fermeture, fin de la minute, liste vide), il revient à l'élément qui l'avait avant la barre, s'il existe encore, sinon à `<main>`, qui reçoit `tabindex="-1"`.
- Une zone `role="status"` permanente et invisible (hors des popovers) annonce chaque **nouvel** élément ouvert, avec son texte complet, et au premier affichage ce que la barre montre (résumé du lancement compris). Une sonnerie ajoute : « Bouton « Arrêter la sonnerie » en haut de la page. » Elle annonce aussi « Sourdine active » et « Sourdine désactivée » quand l'état change. Rien n'est annoncé quand le son finit seul, est arrêté ou quand une ligne se ferme. Une ligne revenue après un échec n'est pas « nouvelle » : c'est l'erreur qui est lue.
- Une erreur est en `role="alert"`. Le temps restant n'est ni affiché ni annoncé.

### 5.2 Réglages

Nouvelle carte « Son » (`id="sound"`, composant `features/settings/sound-settings.component.ts`), après « Fuseau horaire ». Le lot 11 la rangera dans Système.

- Interrupteur `role="switch"` « Sourdine », `data-testid="sound-muted"`, même forme que le démarrage automatique. Désactivé tant que l'état n'est pas lu et hors Tauri. En cas d'échec, il revient à sa valeur et un message `flash-danger` s'affiche : « Impossible de changer la sourdine. »
- Aide : « Coupe la sonnerie des rappels, des habitudes, du Pomodoro, des minuteurs et des alarmes. Ce qui tombe en sourdine s'affiche toujours en haut de la page, et les rappels vont dans « Manqués ». »
- Volume et « Tester », puis seconde ligne : « Ce volume s'ajoute à celui de Windows. Homebase ne peut pas savoir si celui de Windows est à zéro. » (`sound-volume.md` §2.5)

### 5.3 Quand la barre apparaît et disparaît

`core/sound/sound.store.ts` (`providedIn: 'root'`, importé seulement par la barre, la liste et les Réglages) expose `state` (`null` avant la première lecture), `stop(named)`, `close(keys)`, `setMuted()`, `setVolume()`, `test()` et `refresh()`. `stop(named)` enchaîne `sound_stop` et `sound_close` (§5.1). Il réutilise `DueRefresher`, qui relit au retour de la fenêtre et 1 s après l'instant armé, et ne programme rien fenêtre cachée [V].

Après chaque lecture, il arme l'instant le plus proche entre `nextDueAt`, 29 s plus tard, et, si quelque chose sonne, le plus court de 4 s et du temps restant. Les instants se calculent avec `addDuration` (`core/time/zoned.ts`).

| Événement, fenêtre visible | Délai au plus |
|---|---|
| Échéance connue : la ligne apparaît, avec ou sans son | environ 1 s après l'heure |
| Lancement, réveil : résumé et lignes retrouvées | environ 1 s après la première passe |
| Échéance mal suivie (réveil du PC, horloge changée, base occupée) | environ 30 s |
| « Arrêter la sonnerie » dans la barre, « Fermer », « Tout fermer », sourdine, « OK », cocher, « Terminer », nouvelle phase | immédiat |
| Fin de la minute ou des 10 minutes | environ 1 s |
| Arrêt par la zone de notification | environ 5 s |
| Retour de la fenêtre | immédiat (une lecture) |

- **Lancement** : la première lecture peut précéder la première passe. `nextDueAt` est alors déjà passé, et `DueRefresher` relit après 1 s, puis 2, 4… jusqu'à 30 s [V].
- `core/sound/sound-changes.ts`, compteur minimal sur le modèle de `CalendarChanges`, est notifié par `ReminderStore.act()`, `TimeSessionStore.act()`, **`HabitStore.act()` et `HabitStore.setCheck()`** (qui ne passe pas par `act` [V]) après chaque action, réussie ou non, **dès la fin de la commande et avant la relecture du store lui-même** : sinon, la barre attendrait deux lectures de plus. Le `SoundStore` relit alors. C'est ce qui fait disparaître la ligne après « OK », une coche ou « Terminer » (R-16). Sans cela, un minuteur de 5 s créé après la dernière lecture ne serait vu qu'au bout de 30 s.
- Après `stop()`, `close()` et `setMuted()`, il relit aussitôt, réussite ou échec. L'inverse n'est pas nécessaire : fermer une ligne ne change rien de ce que lisent les widgets.
- **Lectures croisées.** Chaque lecture prend un numéro, et une réponse dépassée est ignorée, comme `ReminderStore.sequence` [V]. Une action rend périmées les lectures déjà parties. **Tant qu'une action est en cours, aucune lecture ne part** : la demande est retenue, et une seule lecture a lieu quand la dernière action se termine, réussie ou non. `stop()` est une seule action, de l'appel de `sound_stop` à la fin de `sound_close`. Un compteur suffit, car deux fermetures peuvent se suivre. Conséquence acceptée : base occupée, un nouvel élément s'affiche jusqu'à 5 s plus tard ; il sonne quand même à l'heure.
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
- Le widget ne montre pas si la ligne de la barre est ouverte ou fermée : cela ne change rien à ce qu'il faut faire.
- Les gabarits de Minuteurs, de Pomodoro et d'Habitudes ne changent pas. Le formulaire d'un rappel change seulement d'heure par défaut et de message (`sound-volume.md` §1).

| Clé (`widgets.reminders.*`) | Texte |
|---|---|
| `missedSection` | Manqués |
| `plannedAt` | Prévu : {{ text }} |
| `markAllMissedOf` (`aria-label`) | Tout marquer comme vu : manqués |
| `markAllRungOf` (`aria-label`) | Tout marquer comme vu : sonnés |

Clés retirées : `missed`, `missedAt` (aussi de la liste attendue de `core/i18n/fr.spec.ts`).

### 6.3 Résumé des comportements

| Cas | Son | Barre | Groupe (Rappels) |
|---|---|---|---|
| Rappel à l'heure, fenêtre visible, réduite ou cachée | 1 minute | « Sonne : », puis ligne avec l'heure si le son finit seul | Sonnés |
| Même cas, notifications Windows coupées ou « Ne pas déranger » | 1 minute | identique | Sonnés |
| « OK » ou « Tout marquer comme vu » | cesse avec le dernier élément | ligne retirée | vu |
| « Arrêter la sonnerie » dans la barre | cesse | lignes nommées retirées, les autres sans son | Sonnés |
| « Arrêter la sonnerie » près de l'horloge, ou une minute passée | cesse | ligne sans son | Sonnés |
| « Fermer » | cesse pour lui | ligne retirée | inchangé |
| Sourdine active à l'heure du rappel | aucun | ligne « sans son », heure prévue | Manqués, aussitôt |
| Sourdine activée pendant la sonnerie | cesse | ligne « a sonné » | Sonnés |
| Sourdine retirée ensuite | rien n'est rejoué | inchangée | inchangé |
| Retour (lancement ou réveil), 5 minutes de retard au plus | 1 minute | ligne à lui (I-3) | Sonnés |
| Retour, plus de 5 minutes, ou plus de 7 jours | aucun | dans le résumé (I-4 pour la veille) | Manqués |
| `PlaySoundW` échoue | aucun | ligne « sans son » | Manqués |
| Redémarrage pendant la sonnerie | ne reprend pas | ligne « a sonné » retrouvée | Sonnés |
| Redémarrage, lignes ouvertes | aucun | lignes retrouvées, et le résumé devant s'il y a des manqués | inchangé |
| Rappel supprimé | cesse | ligne retirée | aucun |
| Minuteur (10 min) et rappel (1 min) ensemble | un seul son, jusqu'à la fin du dernier | les deux noms, puis « Sonne : » le minuteur seul | Sonnés |
| Minuteur ou Pomodoro fini pendant la fermeture, 7 jours au plus | aucun | ligne à lui, avec son heure (I-2) | |
| Minuteur ou Pomodoro fini depuis plus de 7 jours | aucun | aucune | |
| **Habitude** à l'heure, jour non coché, ou 5 minutes de retard au plus | 1 minute | « Sonne : habitude « … » », puis ligne avec l'heure si le son finit seul | aucun |
| Habitude, jour déjà coché | aucun | aucune | aucun |
| Habitude cochée pendant la sonnerie ou ligne ouverte | cesse | ligne retirée | aucun |
| Habitude en sourdine | aucun | ligne « sans son » | aucun |
| Habitude, plus de 5 minutes de retard (I-8) | aucun | aucune, et hors du résumé | aucun |
| Habitude, redémarrage avec sa ligne ouverte | aucun | ligne retrouvée | aucun |

Toutes les notifications de ce tableau sont muettes (§4.3) ; un retour de plus de 5 minutes et de moins de 7 jours affiche « Rappel manqué » si Windows les accepte, et rien au-delà.

Un minuteur ou un Pomodoro fini pendant la fermeture garde une ligne ordinaire (I-2) : R-14 parle des rappels, et il y en a rarement plus d'un ou deux. La barre tient de toute façon sur une rangée.

## 7. « Quitter »

### 7.1 Déroulement (`src/quit.rs`, nouveau)

`tray.rs` appelle `quit::request(app)` au lieu de `app.exit(0)`. La fonction rend la main tout de suite :
1. Un état atomique : libre, lecture en cours, dialogue ouvert. Un second « Quitter » pendant la lecture est ignoré ; pendant que le dialogue est ouvert, il ferme l'application (`app.exit(0)`) : l'utilisateur a insisté.
2. Dans une tâche asynchrone, lecture des rappels proches, bornée à **2 s au total** (attente du verrou comprise). Nouvelle fonction de `store.rs`, seul fichier à contenir ce SQL : `enabled = 1`, `habit_id IS NULL`, `next_fire_at IS NOT NULL`, `next_fire_at <= maintenant + 24 h`. Une échéance déjà passée et pas encore traitée compte. Les alarmes comptent ; les habitudes (R-18), les minuteurs et le Pomodoro en cours, non.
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
| Gestionnaire des tâches, plantage | Impossible à intercepter ; le résumé et « Manqués » prennent le relais au retour. |

## 8. Cas limites

**Temps**
- **Changement d'heure, fuseaux** : aucun calcul nouveau. `next_fire_at` est un instant UTC calculé par le moteur ; « Manqués » et la barre affichent l'heure dans le fuseau de l'utilisateur, avec le suffixe existant « (09:00 Paris) » si le rappel a un autre fuseau. Si l'utilisateur change de fuseau, les lignes ouvertes changent d'heure affichée, pas d'instant.
- **Veille** : réveil à moins de 5 minutes de l'heure, le rappel sonne, a sa ligne et va dans « Sonnés » ; au-delà, il entre dans le résumé et dans « Manqués », sans son. La passe a lieu 30 s au plus après le réveil.
- **Horloge avancée** : les rappels franchis de plus de 5 minutes sont « Manqués » et dans le résumé. **Horloge reculée** : règles de l'ADR-003 inchangées ; la clé (rappel, occurrence) empêche un doublon, et une ligne fermée n'est pas rouverte. Une sonnerie en cours garde sa durée [V].
- **Minuit passé, ligne ouverte** : le jour est ajouté au texte à la lecture suivante.

**Habitudes**
- **Cochée le matin, rappel le soir** : aucune livraison, donc ni son ni ligne, même après une veille ou un redémarrage.
- **Cochée puis décochée avant l'heure** : l'exception est retirée [V], le rappel sonne à l'heure. Décochée après l'heure : rien ne revient ce jour-là.
- **Cochée à la seconde même de l'échéance** : la commande traite d'abord ce qui est dû (règle L3 de `habits.md`) [V], donc le son peut partir un instant, puis il se tait et la ligne s'en va.
- **Ligne d'un jour passé encore ouverte** : elle dit le jour. Elle part avec « Fermer », en cochant **ce jour-là** dans l'historique, ou quand le rappel suivant de la même habitude tombe à l'heure (I-7). Cocher aujourd'hui ne la retire pas : c'est un autre jour.
- **Rappel suivant manqué, ancienne ligne ouverte** : l'ancienne reste, le manqué n'ouvre rien.
- **Plusieurs jours d'absence, retour dans les 5 minutes** : la dernière occurrence sonne, sans « +N ».
- **Coche refusée** (base occupée) : le son et la ligne restent, comme la case, qui revient à son état.
- **Heure du rappel changée, ligne ouverte** : elle reste, avec l'heure d'origine. Si le nouveau rappel tombe dans la minute, il la remplace, et le son de l'ancien finit sa minute avec lui.
- **Habitude archivée** : le son cesse, la ligne part, le rappel est désactivé ; il le reste si on la restaure (H7).
- **Rappel d'habitude dont le fuseau n'est pas celui de l'utilisateur** : le jour coché vise le jour du rappel dans **son** fuseau, approximation déjà acceptée (L13). Dans le pire cas, la ligne reste et « Fermer » la retire.
- **Nombre de lignes** : une par habitude, donc 100 au plus (`MAX_HABITS`). Une habitude ne peut pas remplir la barre à elle seule.

**Accumulation**
- **Rappel récurrent, plusieurs jours d'absence** : une seule livraison, la dernière occurrence, avec « +N ». Elle compte pour **un** dans « N rappels manqués » ; « +N » est dans la liste. « Sonnés » et ligne à elle si elle a moins de 5 minutes, sinon « Manqués » et résumé.
- **Rappel quotidien jamais fermé, application ouverte** : une ligne par jour, toutes dans la liste ; la barre ne grandit pas. Cela ne vaut pas pour les habitudes (I-7).
- **Deux occurrences rapprochées d'un même rappel** : chacune a sa propre livraison, sa propre échéance et sa propre ligne ; aucune ne prolonge l'autre.
- **Résumé encore ouvert et nouvelle absence** : un seul résumé, avec le nouveau total. Résumé fermé puis nouvelle absence : il ne compte que les nouveaux.
- **Lignes ouvertes avant la fermeture, et manqués pendant** : le résumé est écrit en premier, puis les lignes les plus récentes (2, ou 1 en barre étroite), puis « et N autres ». Une ligne plus récente ne cache jamais le résumé.
- **Sonnerie pendant qu'un résumé est ouvert** : la rangée ne dit que ce qui sonne ; le résumé revient quand le son cesse, et « Arrêter la sonnerie » ne le retire pas. « Voir la liste » le montre en attendant.
- **Plus de 200 lignes ouvertes, ou plus de 200 livraisons non vues** : les plus anciennes n'apparaissent qu'après avoir traité les autres. Le résumé écrit « 200+ » ; la liste dit le vrai total. Si plus de 200 éléments sonnaient à la même minute, ceux qui débordent sonneraient sans nom : accepté.
- **Ponctuel échu depuis plus de 399 jours** : aucune livraison, donc aucune ligne (inchangé).
- **Plusieurs rappels à la même heure** : un seul son, tous `rang = 1`, chacun son « OK » et sa ligne.

**Gestes et concurrence**
- **Cinq éléments sonnent, clic sur « Arrêter la sonnerie »** : les trois nommés partent, les deux autres deviennent des lignes sans son, avec leur nom.
- **Rappel qui tombe juste avant le clic, pas encore affiché** : il se tait aussi, mais garde sa ligne.
- **Rappel qui tombe juste après le clic** : il sonne, comme toute nouvelle échéance (comportement actuel du menu). Le second appel ne ferme que les éléments nommés au clic.
- **Base occupée en arrêtant depuis la barre** : silence immédiat ; 5 s plus tard, la ligne revient avec « Fermer » et un message.
- **Application quittée entre les deux appels** : le son est coupé, la ligne est retrouvée au retour.
- **Rappel qui tombe pendant une sonnerie de minuteur** : le son joue déjà, donc `rang = 1`.
- **Rappel qui tombe pendant « Tout marquer comme vu » ou « Tout fermer »** : absent de la liste envoyée, il reste affiché et continue de sonner.
- **Rappel qui arrive à l'écran juste avant un clic sur « Fermer »** : le clic est ignoré pendant 500 ms (§5.1) ; il suffit de recliquer.
- **Fermeture et arrivée dans la même relecture** : ce n'est plus seulement la fermeture de l'utilisateur, donc le délai de 500 ms s'applique.
- **Le son finit seul à l'instant du clic sur « Arrêter la sonnerie »** : si « Fermer » a déjà pris sa place, le clic est ignoré et la ligne reste ; recliquer la ferme.
- **Ligne fermée dans la barre et « OK » ou coche dans le widget au même moment** : `gate` les ordonne ; la seconde action ne trouve plus de ligne et réussit.
- **Base occupée en fermant une ligne** : échec après 5 s, message, ligne et son inchangés ; « Arrêter la sonnerie » coupe le son.
- **Sourdine activée pendant une passe** : la commande attend `gate`. Le son démarre peut-être, puis s'arrête aussitôt ; le rappel est « Sonné ».
- **Base occupée en activant la sourdine** : échec après 5 s, interrupteur rétabli. « Arrêter la sonnerie » marche quand même.
- **Base illisible** : une passe ne peut rien lire, donc rien ne sonne ; aujourd'hui aussi. Seul le réglage illisible fait sonner.
- **Plantage entre la livraison et le son** : la ligne est déjà en base ; au retour, elle dit « sans son ».

**Éléments modifiés ou supprimés**
- **Phase de Pomodoro démarrée alors que la précédente vient de finir** : `settle` termine la première, puis le démarrage ferme sa ligne et coupe son son. Un bref début de son est possible.
- **Redémarrage pendant un Pomodoro qui sonne** : le son ne reprend pas, la ligne « Pomodoro : travail terminé à 10:25 » est retrouvée. Elle part avec « Fermer » ou avec la phase suivante.
- **Rappel modifié ou désactivé, ligne ouverte** : elle reste, avec le nouveau titre et l'heure d'origine ; la sonnerie en cours continue. Même chose pour une habitude renommée.
- **Rappel supprimé, ou session supprimée de l'historique, ligne ouverte** : la ligne part avec lui.
- **Fermeture d'une ligne dont le rappel vient d'être supprimé** : ignorée, sans erreur.

**Écran**
- **Fenêtre élargie ou rétrécie, lignes ouvertes** : la seconde ligne et le nombre changent ensemble, sans relecture.
- **Rappel qui tombe pendant qu'un formulaire en dialogue est ouvert** : la barre passe devant le voile, l'arrêt ne ferme pas le formulaire.
- **Liste ouverte quand un rappel tombe** : elle reste ouverte, le nouvel élément s'ajoute en tête, le focus ne bouge pas.
- **Rappel qui tombe pendant le dialogue de « Quitter »** : le planificateur a son propre thread ; il sonne et s'enregistre normalement.
- **Glissement d'une carte quand la barre apparaît** : la grille se recalcule pendant le geste. `angular-gridster2` relit sa position à chaque mouvement de la souris, donc la carte ne reste pas décalée ; elle peut seulement revenir un instant sur sa case, jusqu'au mouvement suivant [V dans le code de la bibliothèque ; à voir en M-R-3].

**Corbeille, sauvegarde**
- **Corbeille** : les rappels et les habitudes sont communs à l'application et sonnent même sans widget (CA-3 de `trash.md` ; `habits.md`, H5). La barre est alors le seul endroit de l'application pour savoir ce qui sonne, arrêter le son et voir la liste.
- **Restauration d'une sauvegarde plus ancienne** : V16 s'applique, `rang = 0` et `alert_open = 0` partout ; les livraisons non vues vont dans « Manqués », sans ligne. Puis la première passe traite les rappels échus depuis la sauvegarde, comme après une absence : un résumé.
- **Hors ligne, synchronisation, conflits** : sans objet, application locale à un utilisateur.

## 9. Sécurité

- Six commandes sans plugin ni permission large. Quatre prennent un argument : un booléen, une liste bornée de clés, et deux fois un volume pris dans dix valeurs. Aucun SQL, nom de table, clé de réglage ni chemin ne vient du front.
- `items` (`sound_close` et `reminder_mark_seen`) : 1 à 200 éléments, champs vérifiés avant le disque, champs inconnus refusés, valeurs toujours liées (`bind`).
- `sound.muted` ne se change que par `sound_set_muted`, et `sound.volume` que par `sound_set_volume` : les commandes génériques de réglages et l'import la refusent ou l'ignorent (§3.3).
- Un script malveillant dans la WebView pourrait activer la sourdine, arrêter une sonnerie ou fermer une ligne. L'icône rend la sourdine visible, et les rappels concernés restent dans « Sonnés » ou « Manqués ». Il pouvait déjà supprimer les rappels.
- Gardes de `capability_tests.rs` : liste exacte des permissions, exactement 6 `allow-sound-` (4 avant V1). Les compteurs actuels (16 `allow-reminder-` et `allow-session-`, 7 `allow-habit-`) et les interdits (`core:`, `notification:`, `sql:`) restent. `unsafe` reste limité à `ringer.rs` et `task_dialog.rs`.
- Titres et libellés affichés par interpolation, jamais en HTML, et isolés par `<bdi>`. Aucun titre dans les journaux.
- Le titre du rappel entre dans un dialogue natif : texte brut, sans hyperlien, caractères invisibles remplacés, coupé (§7.2). Un NUL qui passerait quand même donne `Failed`.
- Le dialogue de consentement et celui de « Quitter » peuvent coexister ; « Quitter » ne passe volontairement pas par `ConsentGate`. Ni la barre ni la liste ne peuvent couvrir un dialogue de consentement : c'est une fenêtre de Windows, pas de la page.

## 10. Critères d'acceptation

Numéros stables. CA-30 à CA-43 ont été ajoutés le 2027-01-01 avec R-11 à R-17, CA-44 à CA-48 avec R-18 à R-20, CA-49 avec R-21, CA-50 à CA-62 avec R-22 et R-23 (dans `sound-volume.md`) ; CA-4, CA-6, CA-8, CA-12, CA-14, CA-17, CA-29, CA-31, CA-34 et CA-41 ont changé sur place.

**Sonnerie**
- **CA-1** Un rappel ordinaire, un rappel d'habitude, une alarme, un minuteur et chacune des trois phases de Pomodoro sonnent à l'heure et à 5 minutes de retard exactement ; pas à 5 min 1 s.
- **CA-2** Un rappel ou une habitude seuls cessent de sonner à 60 s, une alarme et un minuteur à 10 minutes, une phase à `RING_POMODORO`.
- **CA-3** Minuteur à 0 s et rappel à 3 min : le rappel quitte la liste à 4 min, le son continue jusqu'à 10 min. Rappel à 0 s et minuteur à 30 s : le son continue jusqu'à 10 min 30 s. Un seul démarrage dans les deux cas. Le thread se réveille à la première échéance.
- **CA-4** Un « OK » sur un rappel ou une coche ne coupe pas un Pomodoro qui sonne en même temps ; démarrer une phase le coupe, démarrer un minuteur non ; un démarrage refusé ne coupe rien.
- **CA-5** `rang` vaut 1 après un démarrage réussi ou si le son jouait déjà ; 0 en sourdine, en retard, si `start` rend `false`, ou si l'écriture échoue (le son continue). Un `start` en échec ne laisse aucun état ; l'élément suivant réessaie. `add` d'une liste vide n'appelle rien et rend `false`. `forget` sans sonnerie en cours n'appelle pas `stop`.
- **CA-6** Une habitude à l'heure, non cochée : sonne, `rang = 1`, `alert_open = 1`, une ligne dans la barre, et rien dans « Manqués » ni « Sonnés ». En sourdine : `rang = 0`, `alert_open = 1`. À 5 min 1 s de retard et au-delà de 7 jours : `rang = 0`, `alert_open = 0`, rien dans la barre ni dans le résumé.
- **CA-7** La base refuse `rang = 2`, et `rang = 1` avec `late` ou `missed`.
- **CA-8** Aucune notification ne demande de son : `Toast` n'a plus de champ `sound`, et `notifier.rs` n'appelle plus `.sound(`. Textes et regroupement inchangés, habitudes comprises.

**Sourdine**
- **CA-9** En sourdine : aucun appel à `start`, rappel dans « Manqués », minuteur toujours à valider.
- **CA-10** L'activer pendant une sonnerie l'arrête ; le rappel reste dans « Sonnés » et sa ligne reste. La retirer ne rejoue rien.
- **CA-11** Valeurs `false`, `1`, `"true"`, absente, ou lecture en erreur : l'application sonne.
- **CA-12** Test à deux tâches : quand `sound_set_muted(true)` a rendu la main, aucun `start` ne suit, et rien ne joue.
- **CA-13** `sound.muted` est absent de l'export ; un import qui le contient l'ignore **et importe le reste**, côté front et côté Rust. Il survit à un redémarrage. `setting_set` et `setting_delete` refusent cette clé (`forbidden`) sans rien écrire.

**Interface globale**
- **CA-14** Sans aucun widget sur le tableau, et depuis Ressources et Réglages, la barre apparaît en 1 s environ et « Arrêter la sonnerie » coupe le son et retire la ligne. Le rappel reste dans « Sonnés », le minuteur garde « Terminer » en vert.
- **CA-15** Les délais du §5.3 sont testés avec une horloge factice, fenêtre cachée comprise : aucune minuterie, puis une lecture au retour. Une lecture partie avant `stop()` ou `close()`, ou entre les deux appels de `stop()`, et revenue après ne réaffiche ni la sonnerie ni la ligne. Une lecture demandée entre les deux appels de `stop()` (minuterie, focus, `sound-changes`) ne part qu'après `sound_close`.
- **CA-16** La barre n'est jamais dans une zone `inert`, ne prend pas le focus d'elle-même, et le rend selon le §5.1. L'icône de sourdine est sur toutes les pages.
- **CA-17** En 800 × 600, clair et sombre, avec un titre de 200 caractères, puis 3 éléments qui sonnent, puis en sourdine un résumé et 20 lignes ouvertes d'un autre jour : aucun défilement du tableau, barre de 32 px, résumé, heures, « et N autres » et boutons entiers, **un seul nom après le résumé**, cibles de 24 px au moins ; la barre, la liste et le bandeau d'annulation ne se recouvrent pas.
- **CA-18** `sound_state` en échec, ou l'application hors Tauri : aucune exception ; dernier état connu gardé, interrupteur désactivé s'il n'y en a pas.
- **CA-29** Avec une fenêtre de dialogue de Homebase ouverte (tableau, widget, thème, lien, confirmation) : pendant une sonnerie, la barre est devant le voile ; un clic coupe le son et retire la ligne, le dialogue reste ouvert avec sa saisie et retrouve le focus. En test unitaire : `popover="manual"`, `showPopover` puis `hidePopover` appelés au début et à la fin d'une sonnerie, aucune exception sans cette API, dialogue toujours visible après le clic. L'affichage réel est vu en M-R-3.

**Lignes de la barre**
- **CA-30** (R-11) Un rappel, une habitude, un minuteur et chacune des trois phases qui sonnent donnent le texte du §5.1 ; un Pomodoro « Rédaction » est nommé, avec sa phase, pendant le son, ensuite, en forme courte, dans la liste et dans l'annonce. Trois éléments qui sonnent : trois noms. Cinq : trois noms et « et 2 autres », les cinq dans la liste. Un minuteur qui sonne et trois rappels manqués : « Sonne : minuteur « Pâtes » » et « Voir la liste (4) », sans « et 3 autres ».
- **CA-31** (R-12) Rappel, habitude, alarme, minuteur, Pomodoro : après la fin du son **toute seule**, ou un arrêt par la zone de notification, `sound_state` rend toujours la ligne, `leftMs` à `null`, et la barre affiche l'heure prévue. Ligne d'hier : jour affiché. Autre fuseau : suffixe affiché dans le texte complet.
- **CA-32** (R-13) En sourdine, un rappel, une habitude, un minuteur et une phase ouvrent chacun leur ligne, sans appel à `start` ; celles du rappel et de l'habitude disent « sans son ». La sourdine et les lignes sont sur la même rangée.
- **CA-33** (R-14) Application fermée, trois rappels tombés, un récurrent avec 4 occurrences sautées, et une habitude : au retour, une seule ligne, « 3 rappels manqués », et rien pour l'habitude. **Même avec une ligne plus récente et une ligne retrouvée, le résumé est écrit dans la rangée, en premier et entier.** La liste montre les trois noms, leurs heures et « +4 », sur une page sans widget. Un seul rappel et rien d'autre : son nom est dans la ligne. Nouvelle absence sans fermer : un seul résumé, total à jour. 201 manqués : « 200+ rappels manqués ».
- **CA-34** (R-15, R-20) De 2 à 200 éléments : une rangée, « Tout fermer », une liste qui défile à l'intérieur. Un résumé de 3 et 4 lignes, barre large : « 3 rappels manqués », les 2 lignes les plus récentes avec leur heure, « et 2 autres », « Voir la liste (7) ». Barre étroite : une seule ligne et « et 3 autres ». Sans résumé, 2 lignes : les deux, sans « et … autres » ; barre étroite : une ligne et « et 1 autre ». En test unitaire, les deux nombres sont dans le DOM, chacun avec sa classe `@max-[60rem]` ; le changement à 960 px est vu en M-R-11. Aucun `ResizeObserver` ni mesure dans la barre.
- **CA-35** (R-16) « Fermer » et « Tout fermer » ne changent ni `seen_at`, ni `ringing`, ni une coche : le rappel reste dans son groupe, le minuteur garde « Terminer ». Chaque geste du tableau « Les gestes » a un test, dont « OK », « Tout marquer comme vu », cocher, archiver, « Terminer », « Relancer », une suppression et une nouvelle phase, qui retirent la ligne aussitôt. `sound-changes` est notifié avant la relecture du store, en réussite et en échec, par les trois stores et par `setCheck`.
- **CA-36** (R-17) Après recréation du contexte sur la même base, les lignes ouvertes sont rendues, les lignes fermées non, et rien ne sonne. Même chose si l'application s'arrête pendant la sonnerie.
- **CA-37** Fermer un élément qui sonne arrête le son s'il est le dernier, le laisse aux autres sinon. Un élément arrivé après l'affichage survit à « Tout fermer ».
- **CA-38** `sound_close` refuse 0 ou 201 éléments, un champ inconnu, un identifiant ou une clé mal formés, sans rien écrire. Élément absent ou déjà fermé : ignoré. Écriture en échec : lignes et sonnerie inchangées, message affiché, `sound_stop` marche.
- **CA-39** La base refuse `alert_open = 2` ; `alert_open = 1` sur une livraison vue, un chrono, une session en cours ou arrêtée. Base V15 avec des livraisons non vues et des sessions terminées, migrée : aucune ligne. Archive V15 restaurée : aucune ligne. Archive V16 : les lignes ouvertes reviennent. `EXPLAIN QUERY PLAN` de `open_alerts` cite les deux index `…_alert_open_idx`.
- **CA-40** Un minuteur ou une phase finis depuis 7 jours ouvrent une ligne ; au-delà, aucune. Jamais plus d'une ligne de Pomodoro, ni plus d'une par habitude.
- **CA-41** Double clic sur « Arrêter la sonnerie » : le son s'arrête, la ligne nommée part, **aucune autre ligne ne se ferme**. Double clic sur « Fermer » dans la liste : une seule ligne part. « Tout fermer » 200 ms après une arrivée : rien n'est fermé ; 600 ms après : tout part. Après sa propre fermeture, un clic simple ou Entrée sur le « Fermer » suivant agit tout de suite ; Entrée gardée enfoncée ne ferme qu'une ligne.
- **CA-42** Liste : ouverte seulement par un clic ou le clavier. Échap la masque sans fermer un dialogue ouvert, **y compris avec le focus sur `<body>`** ; le focus revient alors à l'élément du dialogue qui l'avait ; un second Échap ferme le dialogue. Liste masquée, l'écouteur est retiré. Focus et noms des boutons selon le §5.1 ; elle se masque d'elle-même quand elle est vide.
- **CA-43** La zone d'annonce parle pour un nouvel élément et au premier affichage ; elle se tait quand le son finit seul ou est arrêté, quand une ligne se ferme et à chaque relecture sans changement.

**Arrêter depuis la barre (R-19)**
- **CA-44** Un rappel, une habitude, un minuteur et une phase sonnent à tour de rôle ; « Arrêter la sonnerie » dans la barre appelle `sound_stop`, **puis** `sound_close` avec cette seule clé. Après quoi la ligne n'existe plus, même après un redémarrage ; `seen_at`, `ringing` et les coches n'ont pas changé. Cinq éléments : trois clés envoyées, deux lignes restantes. Un élément présent en Rust mais pas encore affiché garde sa ligne.
- **CA-45** `sound_close` en échec ou lente : `sound_stop` a déjà rendu la main et rien ne joue ; la ligne revient avec « Fermer » et le message. `sound_stop` en échec : `sound_close` n'est pas appelée. Application verrouillée : `sound_stop` seule. L'entrée de la zone de notification et la sourdine n'appellent jamais `sound_close`.

**Habitudes (R-18)**
- **CA-46** Jour coché avant l'heure : aucune livraison, aucun `start`, aucune ligne, y compris au retour après une veille ou un redémarrage, et après un changement d'heure du rappel. Décoché avant l'heure : elle sonne. Décoché après : rien.
- **CA-47** Cocher le jour pendant la sonnerie ou ligne ouverte : le son cesse si c'est le dernier élément, la ligne part, dans la même commande. Cocher un **autre** jour ne change rien. Recocher un jour déjà coché ferme quand même sa ligne. Archiver, supprimer l'habitude ou retirer son rappel : même effet. Coche en échec : son et ligne inchangés.
- **CA-48** Deux jours de suite, rappel à l'heure et jamais coché : une seule ligne, celle du second jour. Second jour manqué : la ligne du premier reste. « Quitter » avec une habitude dans l'heure : fermeture directe. Une livraison déjà enregistrée ne ferme ni ne rouvre aucune ligne.
- **CA-49** (R-21, §4.7) Habitude « 3 fois par semaine », rappel tous les jours, avec le vrai `tick` :
  - troisième coche le mercredi : rien du jeudi au dimanche, ni son, ni ligne, ni livraison ; le rappel sonne le lundi suivant ;
  - un jour décoché le jeudi : le rappel sonne le vendredi ; un rappel déjà passé ne revient pas ;
  - objectif atteint en cochant **la veille** pendant que le rappel du jour sonne : le son cesse et la ligne disparaît ;
  - objectif relevé de 3 à 4 : les rappels reprennent ; baissé de 4 à 3 : ils cessent ;
  - semaine de création : exigence `min(N, jours restants)`, comme le widget ; une coche d'avant le début ne compte pas ;
  - semaine à cheval sur deux années (2026-12-28 au 2027-01-03) et changement d'heure ;
  - une habitude « certains jours » ne change pas ; les `exdates` restent bornées à 14 éléments.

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
- **CA-28** Vérifications communes de `redesign.md` : clair et sombre, 12 teintes, 800 × 600, tailles minimales, clavier, titres longs. Bundle initial à ±2 kB sans relever la référence (estimation non mesurée : 1 à 1,5 kB, surtout des textes). S'il dépasse, relever la référence dans un commit dédié, selon `CLAUDE.md`.

Chaque sous-lot : tests ciblés seulement, selon `CLAUDE.md`. Suite complète, une seule fois, en fin de lot, par la session principale, depuis la racine du worktree avec `F:` en majuscule : `npm run format:check`, `npm run lint`, `npm run test`, `npm run rust:fmt:check`, `npm run rust:lint`, `npm run rust:test`, puis `npm run web:build` et `npm run web:check-bundle`.

## 11. Sous-lots

Chaque sous-lot : Sonnet, revue Opus. En parallèle, un worktree par agent (sinon les compilations se gênent).

| Sous-lot | Contenu | Fichiers | Après |
|---|---|---|---|
| **R1** | V16, échéances par élément (avec `active`), tous les rappels, les habitudes et le Pomodoro, `rang`, écriture de `alert_open` (tableau du §3.1, sauf `sound_close`), coche et archivage qui arrêtent le son, lecture de la sourdine, notifications muettes, `many` | `migrations/V16__sound_bar.sql`, `migrations/checksums.json`, `src/db.rs`, `src/schedule/{ring,ringer,tick,notice,notifier,commands,habit_commands,store,mod}.rs`, `src/schedule/tests/*` existants, `src/data/validate.rs` (constante `SOUND_MUTED_KEY` seule), `src/backup/{sqlite,rows_tests,validate_tests}.rs`, `apps/web/src/app/data/migrations.spec.ts` | PR 66 fusionnée, `main` intégré |
| **F1** | Barre du son (une rangée, tous ses états, large et étroite, arrêt en deux temps, sans « Voir la liste »), réglage | `core/sound/{sound-bar.component,sound.store,sound-changes,sound-label}.ts` (nouveaux), `core/layout/layout.component.{html,ts}`, `features/settings/{sound-settings.component,settings.page}.ts`, `data/{models,repositories,index,schedule.tokens}.ts`, `data/tauri/tauri-sound.repository.ts` (nouveau), `core/testing/fake-sound.repository.ts` (nouveau), `core/reminders/reminder.store.ts`, `core/timers/time-session.store.ts` et `core/habits/habit.store.ts` (notification seule), `core/backup/config-transfer.ts`, leurs `.spec.ts`, `core/reminders/schedule-tokens.spec.ts`, `core/i18n/fr.{json,spec.ts}` | PR 66 fusionnée, `main` intégré |
| **R1b** | Objectif de la semaine atteint (§4.7) | `src/schedule/{habit,habit_commands}.rs`, `src/schedule/tests/{habit_plan,habit_commands}_tests.rs` | R1 |
| **R2** | Quatre commandes, permissions, exclusion à l'import, clé réservée | `src/schedule/{sound_commands,mod,store,ring}.rs`, `src/schedule/tests/sound_commands_tests.rs`, `src/lib.rs`, `build.rs`, `capabilities/default.json`, `permissions/autogenerated/sound_*.toml`, `src/capability_tests.rs`, `src/backup/{config_transfer,config_transfer_tests}.rs`, `src/data/{settings,validate}.rs`, `src/data/error.rs` (commentaire seul), `src/data/tests/{settings,validate}_tests.rs` | R1 |
| **F2** | « Manqués » et « Sonnés » | `data/{models,repositories,index}.ts`, `data/tauri/tauri-reminder.repository.ts`, `core/testing/fake-reminder.repository.ts`, `core/reminders/reminder.store.ts`, `widgets/reminders/*`, leurs `.spec.ts`, `widgets/timers/timers.component.spec.ts`, `core/i18n/fr.{json,spec.ts}` | R1, F1 |
| **R3** | « Quitter », libellé du menu | `src/quit.rs` (nouveau), `src/tray.rs`, `src/lib.rs` (`mod`, garde CA-27), `src/net/targets/{task_dialog,consent}.rs`, `src/schedule/{store,mod}.rs`, `src/schedule/tests/store_tests.rs` | R2 |
| **F3** | La liste et « Voir la liste » | `core/sound/{sound-list.component,gesture-guard}.ts` (nouveaux), `core/sound/{sound-bar.component,sound.store,sound-label}.ts`, leurs `.spec.ts`, `widgets/reminders/reminders.component.ts` (import seul), `core/i18n/fr.{json,spec.ts}` | R2, F2 |
| **R4** | Retrait de `All`, de `SeenTarget::All` et de leurs tests | `src/schedule/{commands,store}.rs`, `src/schedule/tests/{commands,ringing,store}_tests.rs` | R3, F2 |
| **F4** | Nouveau rappel à l'heure qu'il est | `sound-volume.md` §3 | F3 |
| **V1**, **V2** | Volume : Rust, puis front | `sound-volume.md` §3 | R3 pour V1 ; F4 pour V2 |

- **Vague 1** : R1 et F1 en parallèle (F1 s'appuie sur le contrat du §4.4). **Vague 2** : R1b, R2 et F2. **Vague 3** : R3 et F3. **Vague 4** : R4, V1 et F4. **Vague 5** : V2. Les fichiers sont disjoints dans chaque vague.
- Les habitudes n'ont pas de sous-lot à elles : leur code Rust est dans les fichiers de R1, leur code front tient dans une notification de F1. Le widget Habitudes ne change pas.
- Chaque étape laisse l'application utilisable. Après R1, l'ancien front marche : il ignore `rang` et envoie `all`. F1 sans R2 : aucune barre, interrupteur désactivé ; une habitude qui sonne s'arrête alors par le menu près de l'horloge, en la cochant, ou au bout d'une minute. Avant F3, la barre compte les autres éléments sans pouvoir les montrer : ne pas livrer le lot sans F3.
- La règle des clics répétés (§5.1) est écrite une seule fois dans F1, à côté du `SoundStore`, et réutilisée par la liste dans F3.

**Conflits avec les autres lots**
- **Corbeille**, fusionnée avant. C3 touche `config_transfer.rs` ; C4 et C5 touchent `layout.component.*`, `fr.json`, Réglages, `lib.rs`, `build.rs`, `default.json` et `capability_tests.rs`. Le bandeau d'annulation est déjà en bas de la colonne [V] : F1 ne le déplace pas.
- **Lot 6**, fusionné avant : partir de ses gabarits. Ne pas réintroduire `btn-primary` dans Rappels, et ne pas toucher au « Terminer » vert de Minuteurs.
- **Lot 3**, fusionné après (V17). Le `<h3>` de Rappels y devient `sr-only` mais garde `id="headingId"` et `tabindex="-1"` : les replis de focus de ce lot continuent sans changement. Ses hauteurs de carte comptent déjà 3 à 5 px de moins quand la barre est visible [V, `widget-cards.md`].
- **Lot 4** : sa barre de 48 px est dans la page, sous la barre du son. **Lot 7** : l'accueil doit rester dans `LayoutComponent` ; y cocher une habitude doit passer par `HabitStore`, pour prévenir la barre. **Lot 9** : son bouton d'arrêt de minuteur acquitte ; garder « Terminer » pour le distinguer.

## 12. Tests existants à adapter

- `schedule/tests/ringing_tests.rs` (R1) : `ordinary_reminders_and_pomodoros_do_not_ring` s'inverse ; `the_summary_of_a_ringing_pass_…_keep_their_sound`, `a_ring_nobody_answers_stops_after_ten_minutes_…`, `a_new_item_joins_the_ring_…_gives_ten_more_minutes` et `a_late_timer_or_alarm_waits_without_sound` suivent les nouvelles règles ; plus aucun test ne lit `Toast.sound`. La doublure locale de `Ringer` rend un `bool` ; `RecordingRinger` peut simuler un échec. Les appels directs de `ring.add` passent des `RingEntry`.
- `schedule/tests/worker_tests.rs` (R1) : l'appel direct `ring.add(vec![RingItem::Session(…)])` passe une `RingEntry` de durée `RING_MAX`.
- `plan_tests.rs`, `tick_tests.rs`, `commands_tests.rs` et, si besoin, `habit_commands_tests.rs`, `habit_plan_tests.rs`, `habit_store_tests.rs`, `store_tests.rs` (R1) : `alarm` disparaît de `Notice::Reminder`, `sound` de `Toast` (et de ses fabriques `toast` et `silent`), liste des champs de `DeliveryDto`, tests de `Many`. La signature de `settle` ne change pas.
- `store_tests.rs` et `tick_tests.rs` (R1), nouveaux tests : `alert_open` après chaque écriture du tableau du §3.1, borne des 7 jours, `handled_items` avec une phase de Pomodoro et une habitude ouvertes.
- `habit_commands_tests.rs` (R1), nouveaux tests : CA-46 à CA-48, avec le vrai `tick` et `RecordingRinger`. Les tests L1 à L8 de `habits.md` restent tels quels.
- Commentaires devenus faux à corriger dans R1 : en tête de `ring.rs`, dans `schedule/mod.rs` (durée commune), sur `Toast`, `rings`, `show_notices`, `complete_session` et `handled_items`. Dans R2 : sur `DataError::Forbidden` et `setting_key_for_write`.
- `backup/sqlite.rs` : version attendue 16. `rows_tests.rs`, `validate_tests.rs` : lignes V16 valides ; refusés : `rang = 2`, `rang = 1` avec `late`, `alert_open = 2`, `alert_open = 1` sur une livraison vue et sur une session arrêtée.
- `backup/validate_tests.rs` : `supported: 15` devient 16 (vers l. 636) ; le cas « archive 15 et migration 16 » devient « archive 16 et migration 17 ». Nouveau test « archive V15 acceptée et migrée, `rang = 0`, `alert_open = 0` », sur le modèle de `a_v13_archive_…`.
- `migrations.spec.ts` : bloc V16 sur le modèle de V13.
- `config_transfer_tests.rs`, `config-transfer.service.spec.ts` : `sound.muted` à côté de `dashboard.last` ; le reste du fichier est importé.
- `data/tests/{settings,validate}_tests.rs` (R2) : `sound.muted` refusée à l'écriture et à la suppression, ligne existante intacte, toujours lisible, et **non** secrète selon `is_secret_setting_key`.
- `schedule/tests/sound_commands_tests.rs` (R2, nouveau) : `open_alerts` rend une habitude avec `habit: true` et utilise les index partiels.
- `lib.rs`, `capability_tests.rs` (R2) : listes de commandes et de permissions.
- `task_dialog.rs` (R3) : les tests de `decision` portent sur `Answer` ; ceux des libellés, sur les libellés passés. Le consentement ne change pas.
- `layout.component.spec.ts`, `settings.page.spec.ts`, `reminder.store.spec.ts`, `time-session.store.spec.ts`, `habit.store.spec.ts`, `schedule-tokens.spec.ts`, `fr.spec.ts` (F1 : clés `sound.*` et de Réglages ; F3 : clés de la liste).
- `reminder-label.spec.ts` (plus de préfixe « manqué · »), `reminders.component.spec.ts`, `reminder.store.spec.ts`, `tauri-reminder.repository.spec.ts`, `timers.component.spec.ts`, `fr.spec.ts` (qui attend aujourd'hui `missed` et `missedAt`) et les fabriques de `ReminderDelivery` (F2) : champ `rang`, cible `many`.
- `schedule/tests/{commands,ringing,store}_tests.rs` (R4) : les tests de `All` passent à `Many`, ou sont retirés s'ils font double emploi.

## 13. Documents à amender (coordinateur)

**`docs/DESIGN.md`** §3, après « Erreurs », dans le même commit que F1 :
> - **Barre du son** *(amendement, spec reliable-reminders, refonte lot 2)* : en haut de la colonne de contenu, sur toutes les pages, dans le flux et hors du défilement. Une seule rangée, 32 px au plus, quel que soit le nombre de lignes. Une sonnerie : `pi pi-bell`, « Sonne : » et 3 noms au plus, bouton ordinaire compact « Arrêter la sonnerie », affichés devant les fenêtres de dialogue. Si le son finit seul, la ligne reste sans son, avec l'heure prévue et « Fermer ». À plusieurs : le résumé (« 3 rappels manqués ») d'abord, les 2 lignes les plus récentes en forme courte, une seule sous 960 px de large (`@container`), « et N autres », « Voir la liste (N) » et « Tout fermer ». « et N autres » compte ce que la rangée ne dit pas ; « Voir la liste » porte le total. Chaque nom est tronqué pour soi ; le résumé, les heures, les nombres et les boutons ne le sont jamais. La sourdine : lien discret à droite, `pi pi-volume-off` et « Sourdine » quand elle est seule (24 px), l'icône sinon. La liste s'ouvre à la demande, sous la barre, et défile à l'intérieur. Vide, la barre ne prend aucune place. Elle ne prend jamais le focus d'elle-même. Le bandeau d'annulation, lui, flotte en bas. « Arrêter » coupe le son et retire la ligne, « Fermer » retire la ligne ; seuls « OK », « Terminer » et la case d'une habitude valident.

Dans le même fichier, le bouton vert d'un minuteur qui sonne est « Terminer », pas « Terminé » (règle *Primaire*).

**`docs/specs/redesign.md`**, « Lot 2 » et tableau des décisions : à jour avec R-11 à R-20 (fait le 2027-01-01). Reste pour le **lot 7** : le résumé de la barre et l'accueil montrent les mêmes rappels manqués ; décider alors si le résumé se ferme quand l'accueil les affiche.

**`habits.md`**, avec R1 :
- H3 et H4 : le rappel sonne une minute dans Homebase et s'affiche dans la barre du son ; la notification est muette.
- H6 : toujours absent du widget Rappels, mais présent dans la barre.
- §4.8 et « aucun changement de `notice.rs` » : le son vient de Homebase ; cocher le jour, archiver ou supprimer arrête la sonnerie et ferme la ligne.
- L3 : la livraison due précède la coche, qui la fait taire aussitôt.
- MH1 à MH5 : sans notification Windows, regarder la barre.

**`timers-reminders.md`** : M7 et D9 (sons), §4.4 (`reminder_mark_seen`, `DeliveryDto`), §4.5 (colonne `sound`, supprimée), §4.8 (« Sonnés », libellé « manqué »), L6 et R4 (« visible dans « Sonnés » » devient « Manqués »), MV2, MV3 et PV2 (son du toast).

**`timers-ringing.md`** : T-D1 (rappels, habitudes et Pomodoro sonnent aussi), T-D2 (une minute pour un rappel, une habitude et le Pomodoro ; barre globale parmi les gestes), T-D3 (la ligne de la barre aussi est en base), T-D4 (nouveau libellé ; depuis la barre, la ligne part aussi), T-D8 (chaque élément garde sa propre durée), §4 (`Ringer::start` rend un `bool`, toasts muets, ordre écriture puis son puis `rang`).

**`typed-data-commands.md`** §4.4 (tableau des clés de réglage), avec R2 : « `sound.muted` est réservée à `sound_set_muted` : `setting_set` et `setting_delete` répondent `forbidden`. »

`trash.md` §6.2 dit déjà que le bandeau est en bas et que le haut est réservé à la barre du son [V] : rien à changer.

## 14. Vérifications manuelles (Marius)

Avec l'application **installée**, haut-parleurs allumés, **notifications Windows coupées**, comme d'habitude. Aucun de ces essais ne demande de les rétablir.

- **M-R-1** Rappel à deux minutes, fenêtre réduite près de l'horloge : le son part à l'heure et s'arrête seul après une minute. Ouvrir la fenêtre ensuite : la ligne dit quel rappel a sonné et l'heure prévue. Refaire en laissant la fenêtre cachée une heure avant l'échéance.
- **M-R-2** Même essai avec « Ne pas déranger » activé : le son part et la ligne s'affiche quand même.
- **M-R-3** Depuis Ressources, puis Réglages : la barre apparaît, arrête le son et la ligne s'en va. Refaire avec une fenêtre de dialogue ouverte et un texte commencé : la barre est devant, le bouton marche, le texte est toujours là. Sur un tableau, faire glisser une carte au moment où un rappel tombe : la carte suit toujours la souris.
- **M-R-4** Sourdine active : un rappel, un minuteur, une phase de Pomodoro et une habitude tombent sans aucun son. Chacun a sa ligne avec l'heure. L'icône est visible partout, le rappel est dans « Manqués ». L'activer pendant une sonnerie : silence immédiat, la ligne reste.
- **M-R-5** Pomodoro avec un libellé : la fin sonne et la barre dit le libellé et la phase finie ; démarrer la phase suivante coupe le son et retire la ligne.
- **M-R-6** Laisser une ligne ouverte, créer trois rappels, quitter, les laisser passer, relancer dix minutes après le dernier : « 3 rappels manqués » est écrit en premier, sans son, suivi de la ligne retrouvée. « Voir la liste (4) » montre tout, aussi depuis Réglages et sur un tableau sans widget Rappels.
- **M-R-7** « Quitter » avec un rappel proche, fenêtre visible puis cachée : le dialogue passe au premier plan ; « Réduire », puis « Quitter ». Puis « Quitter » deux fois de suite sans répondre au dialogue : l'application se ferme et son icône disparaît. Refaire avec un titre contenant « & » et un mot de 80 lettres sans espace : le dialogue reste lisible.
- **M-R-8** Dialogue de « Quitter » ouvert, arrêter Windows : l'arrêt n'est pas bloqué. Même essai sans dialogue.
- **M-R-9** Au Narrateur, en écrivant dans une note : la sonnerie est annoncée et le curseur reste dans la note.
- **M-R-10** (remplace M-C-2 de `trash.md`) Créer un rappel à deux minutes, supprimer le widget Rappels : le rappel sonne dans l'application et son nom s'affiche. Refaire en supprimant le tableau entier. Refaire fenêtre cachée, puis l'ouvrir pendant la sonnerie sur une autre page : on voit quel rappel sonne. Même essai avec un Pomodoro.
- **M-R-11** Fenêtre en 800 × 600, sourdine active, un résumé et au moins quatre lignes ouvertes dont un titre très long : la barre garde une rangée, avec **un seul nom** après le résumé ; le résumé, l'heure et les boutons sont entiers, le tableau ne défile pas. Élargir la fenêtre : un second nom apparaît et « et N autres » baisse d'un. Supprimer un widget : le bandeau « Annuler », en bas, ne touche ni la barre ni la liste ouverte.
- **M-R-12** Laisser finir le son d'un rappel, puis fermer sa ligne : il est toujours dans « Sonnés ». Cliquer « OK » sur un autre : sa ligne disparaît. Fermer la ligne d'un minuteur : « Terminer » est toujours là. Dans la liste, fermer trois lignes à la suite : chaque clic agit. « Tout fermer » : la barre disparaît, rien n'est validé.
- **M-R-13** Laisser deux lignes ouvertes et en fermer une troisième, quitter, relancer : les deux sont là avec leur nom et leur heure, pas la troisième. Refaire en laissant passer un rappel pendant la fermeture : « 1 rappel manqué » est devant les deux lignes. Refaire en quittant pendant une sonnerie.
- **M-R-14** Mettre le PC en veille avant un rappel, le réveiller plus de 5 minutes après : résumé, sans son. Refaire avec un réveil dans les 5 minutes : il sonne.
- **M-R-15** Liste ouverte par-dessus un dialogue pendant une sonnerie : Échap masque la liste et laisse le dialogue, puis un second Échap ferme le dialogue. Refaire après avoir cliqué dans une zone vide du dialogue.
- **M-R-16** Habitude avec un rappel dans deux minutes, non cochée : elle sonne une minute, la barre dit « habitude » et son nom. La cocher pendant le son : silence et plus de ligne. Refaire en laissant finir le son, puis cocher : la ligne disparaît. Le widget Rappels ne la montre jamais.
- **M-R-17** Même habitude, **déjà cochée** avant l'heure : aucun son, aucune ligne. Puis une habitude non cochée, application quittée à l'heure du rappel et relancée dix minutes après : ni son, ni ligne, ni résumé.
- **M-R-19** Habitude « 1 fois par semaine » avec un rappel à deux minutes. La cocher avant l'heure : rien ne sonne. La décocher, mettre le rappel à deux minutes : il sonne. Cocher hier pendant la sonnerie : le son cesse et la ligne disparaît (à faire du mardi au dimanche, pour qu'hier soit dans la même semaine).
- **M-R-18** Arrêter une sonnerie **dans la barre** : silence, la ligne disparaît, le rappel est dans « Sonnés ». Arrêter la suivante **près de l'horloge**, fenêtre cachée, puis ouvrir la fenêtre : la ligne est là et dit ce qui a sonné. Refaire dans la barre avec un minuteur : « Terminer » est toujours là. Double-cliquer sur « Arrêter la sonnerie » avec une autre ligne ouverte : elle reste.
- **M-R-20**, **M-R-21** : formulaire et volume, dans `sound-volume.md` §5.

## 15. Non vérifié

- `Instant` de Rust s'appuie sur `QueryPerformanceCounter`, qui compte la veille : source de Rust non relue. L'effet se limite à la fin d'une sonnerie interrompue par une veille.
- Son audible quand la session Windows est verrouillée (à écouter pendant M-R-1).
- Barre et liste réellement visibles et cliquables devant un dialogue dans WebView2 : déduit du code, à voir en M-R-3 et M-R-15. Si cela échouait, il faudrait fermer le dialogue ou utiliser le menu près de l'horloge.
- Échap qui masque la liste sans fermer le dialogue dessous : déduit de l'ordre des écouteurs (capture sur `document` avant l'écoute des dialogues de Homebase) et du précédent de `widget-menu.component.ts`, à voir en M-R-15.
- Largeur réelle des boutons et des noms : le seuil de 960 px vient d'un calcul, pas d'une mesure (M-R-11). S'il tombe mal, seule cette valeur change.
- Annonce de la sonnerie par le Narrateur quand un dialogue est ouvert : un lecteur d'écran peut ignorer ce qui est hors du dialogue.
- Aspect de la grille pendant un glissement (M-R-3).
- Réaction du dialogue natif à un arrêt de Windows, et son passage au premier plan sans fenêtre propriétaire (M-R-7, M-R-8). `TDF_NO_SET_FOREGROUND` est l'option inverse, à ne pas poser.
- Fermeture par `app.exit(0)` alors que le dialogue est encore ouvert dans son thread (M-R-7).
- Taille ajoutée au bundle initial : estimée, non mesurée (CA-28).
- Affichage des notifications Windows elles-mêmes : non essayé à la main, puisqu'elles sont coupées ; leur absence de son est vérifiée par les tests et les sources (§4.3).
- **SQL de V16** : exécuté pendant la relecture, après V1 à V15, dans SQLite en mémoire. Les 13 cas de `CHECK` essayés sont conformes : historique à 0 ; `rang` refusé avec `late` et `missed` ; ligne ouverte refusée si la livraison est vue, ou si la session est en cours, arrêtée ou un chrono. L'index de `time_sessions` est bien utilisé. Refait avec le texte final de V16 : mêmes résultats, et `reminder_deliveries_alert_open_idx` est utilisé aussi (CA-39 le garde). Depuis, seuls les commentaires du fichier ont changé, pour les habitudes.
- En dehors de cela, aucune compilation ni aucun test n'a été lancé pour écrire, relire ou compléter cette spec.
