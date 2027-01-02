# Spec : sonnerie, pause et onglets du widget Minuteurs

- **Statut** : acceptée (demande de Marius du 2026-12-30, avec maquette) ; amende `docs/specs/timers-reminders.md`
- **Lots** : T1 (Rust, migration V13), T2 (front) ; indépendants, reliés par le contrat du §3
- **Branche** : `phase-4-resources`

## 1. Constat

| Retour de Marius | Cause |
|---|---|
| Ni notification ni son à la fin d'un minuteur ou d'une alarme | Le seul son est celui du toast Windows. Les notifications Windows sont coupées sur le PC (`ToastEnabled = 0`) : ni toast, ni son. Même problème avec « Ne pas déranger ». |
| Un minuteur fini disparaît trop vite | La fin écrit `ended_at` : la session quitte aussitôt la liste. |
| Pas de pause des chronos | Choix M4 de la première version. |
| Interface fourre-tout | Minuteurs, chronos et alarmes dans une seule colonne. |

## 2. Décisions

- **T-D1** Homebase **joue lui-même** la sonnerie, côté Rust, sans dépendre des notifications Windows, y compris fenêtre masquée. Le toast est toujours envoyé, muet quand la sonnerie joue. Amende M7 pour les minuteurs et les alarmes ; rappels ordinaires et pomodoro gardaient le son du toast. *Refonte, lot 2 (`reliable-reminders.md`)* : les rappels, les habitudes et le Pomodoro sonnent aussi dans Homebase ; toutes les notifications sont muettes.
- **T-D2** Un minuteur ou une alarme arrivé à l'heure (retard ≤ `GRACE`) sonne **en boucle jusqu'à un geste** : « Terminer », « Relancer » (minuteur) ou « Couper la sonnerie » dans la zone de notification. Sans geste, le son s'arrête au bout de **10 minutes** (demande de Marius du 2026-12-30) ; la ligne reste affichée, sans son, jusqu'à « Terminer ». Ces 10 minutes sont du temps réellement écoulé : un changement d'heure du système ne les raccourcit ni ne les allonge. *Refonte, lot 2* : une minute pour un rappel, une habitude et le Pomodoro ; la barre du son est un geste de plus pour arrêter.
- **T-D3** L'état « à acquitter » est en base ; le son est en mémoire. Après un redémarrage, ou pour une échéance rattrapée en retard, la ligne reste affichée jusqu'à « Terminer », sans son. *Refonte, lot 2* : la ligne de la barre du son est aussi en base.
- **T-D4** « Couper la sonnerie » arrête le son sans acquitter. *Refonte, lot 2* : le libellé devient « Arrêter la sonnerie » ; depuis la barre du son, la ligne des éléments nommés part aussi ; depuis le menu près de l'horloge, elle reste.
- **T-D8** Le son ne tient qu'aux éléments qui l'ont déclenché : une ancienne ligne silencieuse (retard, redémarrage, 10 minutes passées, son coupé) ne le prolonge pas. Un nouvel élément à l'heure relance 10 minutes. *Refonte, lot 2* : chaque élément garde sa propre durée, un nouveau ne prolonge pas les autres.
- **T-D5** Pause et reprise pour les chronos **et** les minuteurs (la maquette montre une pause sur les minuteurs). Amende M4. Pas de pause pour le pomodoro.
- **T-D6** Une alarme reste un rappel (M1), marqué `alarm`. Elle reste donc visible dans le widget Rappels. Les alarmes créées avant V13 restent des rappels ordinaires.
- **T-D7** Trois onglets : Minuteur, Chrono, Alarme. Ce qui sonne s'affiche au-dessus des onglets, quel que soit l'onglet.

## 3. Contrat

### 3.1 Migration `V13__timer_ringing.sql` (texte figé)
```sql
ALTER TABLE time_sessions ADD COLUMN paused_at TEXT NULL CHECK (paused_at IS NULL OR (
  paused_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
  AND strftime('%Y-%m-%dT%H:%M:%fZ', paused_at, '+0 seconds') IS paused_at
  AND paused_at BETWEEN '1900-01-01' AND '2200-01-01'
  AND ended_at IS NULL AND kind IN ('stopwatch', 'countdown')));
ALTER TABLE time_sessions ADD COLUMN paused_ms INTEGER NOT NULL DEFAULT 0
  CHECK (paused_ms >= 0 AND (paused_ms = 0 OR kind IN ('stopwatch', 'countdown')));
ALTER TABLE time_sessions ADD COLUMN ringing INTEGER NOT NULL DEFAULT 0
  CHECK (ringing IN (0, 1) AND (ringing = 0 OR (kind = 'countdown' AND end_reason IS 'completed')));
ALTER TABLE reminders ADD COLUMN alarm INTEGER NOT NULL DEFAULT 0 CHECK (alarm IN (0, 1));
```

### 3.2 Durées
- Pause : `paused_at = now`. Reprise : `d = max(0, now - paused_at)` ; `paused_ms += d`, `ends_at += d` (minuteur), `paused_at = NULL`.
- Arrêt pendant une pause : comme une reprise suivie d'un arrêt, dans la même transaction.
- Temps écoulé = `(endedAt ?? pausedAt ?? now) - startedAt - pausedMs`.
- Durée prévue = `endsAt - startedAt - pausedMs`. Temps restant = `endsAt - (pausedAt ?? now)`.
- Une session en pause n'est jamais échue et ne compte pas dans la prochaine échéance.

### 3.3 Commandes
`SessionDto` / `TimeSession` gagne `pausedAt: string | null`, `pausedMs: number`, `ringing: boolean`.

| Commande | Arguments | Résultat |
|---|---|---|
| `session_pause` | `id` | `SessionDto` ; déjà en pause : inchangée |
| `session_resume` | `id` | `SessionDto` ; pas en pause : inchangée |
| `session_restart` | `id`, `newId` | nouveau `SessionDto` : même libellé, même durée prévue ; l'ancien est acquitté s'il sonnait, arrêté s'il tournait ; une transaction |
| `session_acknowledge` | `id` | `SessionDto` avec `ringing: false` ; déjà acquittée : inchangée |

- `invalid_input` (champ `kind`) : pause ou reprise d'un pomodoro, relance d'autre chose qu'un minuteur. Pause ou reprise d'une session terminée : rendue telle quelle. Relance d'un minuteur terminé et déjà acquitté : permise. `not_found` si absente.
- `session_list_running` rend les sessions en cours **et** celles à acquitter. `session_history` exclut celles à acquitter. La limite de 20 compte les deux ; une relance ne la dépasse pas.
- `ReminderDto` gagne `alarm: boolean`. `reminder_create` reçoit `alarm: boolean` (obligatoire) ; `reminder_update` ne le reçoit pas et le conserve. `DeliveryDto` gagne `alarm: boolean`.
- Une alarme sonne tant que sa livraison (`on_time` ou `late`) n'est pas vue ; « Terminer » = `reminder_mark_seen` existante.

### 3.4 Dépôts du front
`TimeSessionRepository` et `TimeSessionStore` : `pause(id)`, `resume(id)`, `restart(id)` (l'identifiant neuf vient de l'`IdGenerator`), `acknowledge(id)`.
`ReminderRepository.create` : `ReminderInput & { id?: string; alarm?: boolean }`, `false` par défaut, toujours envoyé au Rust.

## 4. Lot T1 (Rust)

*Amendement (refonte, lot 2, `reliable-reminders.md` §4.1 à §4.3)* : `Ringer::start` rend un `bool`, toutes les notifications sont muettes, et l'ordre est : écriture, puis son, puis `rang`.

- `schedule/ringer.rs` : trait `Ringer { fn start(&self); fn stop(&self); }`, `RecordingRinger` de test, implémentation Windows par `PlaySoundW` (`windows-sys`, feature `Win32_Media_Audio`) avec `SND_MEMORY | SND_ASYNC | SND_LOOP | SND_NODEFAULT` ; `stop` = `PlaySoundW(null, null, 0)`. Aucun fichier, nom ou chemin venant d'une saisie.
- Son : WAV PCM 16 bits mono, généré une fois en mémoire et gardé en vie jusqu'à la fin du processus (`LazyLock`) : carillon doux de deux notes à décroissance, puis silence, environ 2 s, sans clic au bouclage. Ni fichier binaire ni licence.
- `unsafe` : seul ce fichier s'ajoute à la garde de `capability_tests.rs`, avec `allow(unsafe_code)` au plus étroit et une justification `SAFETY`.
- `SchedulerCtx.ringer`. **Démarrer et arrêter toujours en tenant `gate`** : sinon un acquittement peut se glisser entre l'écriture et le démarrage, et la sonnerie ne s'arrêterait plus. Démarrage après écriture réussie. Arrêt dès qu'aucun élément qui a déclenché le son n'est encore à acquitter (acquittement, relance, suppression de session ou de rappel, livraison vue), après `RING_MAX` (10 min), et à l'arrêt de l'application.
- Fin d'un minuteur : `ringing = 1` dans le même `UPDATE`, sauf retard > `CATCHUP_WINDOW`. Son si retard ≤ `GRACE`.
- Toast : `sound: Option<&'static str>` ; `None` (muet) pour un minuteur ou une alarme à l'heure.
- Attention demandée à la barre des tâches (`request_user_attention`) quand la sonnerie démarre ; la fenêtre n'est ni montrée ni mise au premier plan.
- `tray.rs` : « Couper la sonnerie » (« Arrêter la sonnerie » depuis la refonte, lot 2) entre « Ouvrir Homebase » et « Quitter ».
- Permissions `allow-session-pause`, etc. dans `default.json`, `build.rs`, les deux `invoke_handler`, listes exactes des tests.
- Sauvegarde : versions attendues à 13, lignes V13 valides et refus des lignes hors `CHECK`.

## 5. Lot T2 (front)

Inspiration : la maquette de Marius, avec les tokens de DESIGN.md. L'en-tête de carte reste dessiné par l'hôte.

- **Ce qui sonne**, au-dessus des onglets et dans toutes les vues : nom, « Terminé », bouton primaire « Terminer », et « Relancer » pour un minuteur. Annoncé par la zone `role="status"`.
- **Onglets** (`tablist`, flèches, `aria-controls`) à largeur égale : icône, libellé, nombre d'éléments actifs s'il y en a.
- **Minuteur** : « Minuteurs en cours », une carte par minuteur : nom, état « En cours » / « En pause », décompte de 24 px, barre de progression, durée prévue et heure de fin, boutons icônes nommés : pause ou reprise, relancer, arrêter. Puis « Nouveau minuteur » : 1, 5, 10, 15, 30, 45 min (un clic remplit la durée, comme aujourd'hui), minutes et secondes, nom facultatif, « Démarrer le minuteur » en pleine largeur.
- **Barre** : part du temps **écoulé** ; `role="progressbar"` avec nom et valeurs ; `--hb-accent`, `--hb-attention` en pause ; pas d'animation si `prefers-reduced-motion`.
- **Chrono** : cartes avec temps écoulé, début, pause ou reprise, arrêter, détails ; nom facultatif et « Démarrer un chrono ».
- **Alarme** : alarmes programmées (heure, jour, nom, supprimer) triées par échéance ; formulaire actuel.
- **Historique** : lien en bas des onglets Minuteur et Chrono.
- Durées de l'historique, du détail d'un chrono et du total : hors pauses (§3.2). La prochaine relecture ignore les sessions en pause ou terminées.
- Un élément qui bouge toutes les secondes n'est jamais dans une zone annoncée.

## 6. Critères d'acceptation

- CA-T1 : à l'échéance, un seul démarrage de sonnerie, même pour plusieurs éléments ; arrêt au dernier acquittement des éléments qui sonnent, ou après 10 minutes.
- CA-T2 : 10 min lancées, 4 min écoulées, pause de 1 h, reprise : fin 6 min après la reprise ; aucune sonnerie pendant la pause.
- CA-T3 : arrêt en pause : durée d'historique sans la pause.
- CA-T4 : redémarrage avec un élément à acquitter : affiché, silencieux ; sonne de nouveau pour une nouvelle échéance.
- CA-T5 : archive V12 restaurée et migrée ; aucun ancien minuteur ne sonne.
- CA-T6 : tout est utilisable au clavier et à 800 × 600, dans les deux thèmes.

## 7. Vérifications manuelles (Marius)

- M-T1 : minuteur de 5 s, notifications Windows coupées : la sonnerie boucle jusqu'à « Terminer ».
- M-T2 : même chose fenêtre masquée, puis « Arrêter la sonnerie » depuis la zone de notification.
- M-T3 : « Relancer » depuis un minuteur qui sonne.
- M-T4 : pause et reprise d'un chrono et d'un minuteur.
- M-T5 : alarme dans une minute, puis « Terminer ».
- M-T7 : laisser sonner 10 minutes : le son s'arrête, la ligne reste.
- M-T6 : les trois onglets, au clavier, en clair et en sombre.
