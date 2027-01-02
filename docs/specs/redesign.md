# Spec de la refonte Homebase

30 déc. 2026 · @Marius

> Ce fichier fait référence depuis le 31 décembre 2026. Toute modification de la spec se fait ici.

**Aucune donnée à reprendre.** Marius commencera à utiliser Homebase après la phase 6. D’ici là, la base, les sauvegardes et les configurations exportées peuvent être remises à zéro à chaque version. La refonte ne prévoit donc ni reprise d’anciennes données ni compatibilité avec d’anciens fichiers. Les protections elles-mêmes (corbeille, sauvegardes, import) restent complètes : elles serviront dès le premier jour.

La refonte garde le socle de Homebase (données locales, grille de 12 × 8, style sobre) et change quatre choses : rien ne se perd, aucun rappel ne se perd, l’application s’ouvre sur un accueil calme, et chaque widget montre seulement l’habillage dont il a besoin.

## Décisions prises

Les critiques de ChatGPT et de Claude sont fusionnées. Leurs points communs sont repris, et l’avis de Claude sert de base là où Marius n’a pas tranché autrement. L’état actuel de l’application a été vérifié dans le code le 30 décembre 2026, sans la lancer.

| Sujet | Décision |
| --- | --- |
| Lancement | L’accueil s’ouvre à chaque lancement |
| Suppression | Corbeille et bouton Annuler. Confirmation seulement pour l’irréversible |
| Import de configuration | L’aperçu sert de confirmation. Une sauvegarde de sécurité est faite juste avant, et les widgets et tableaux remplacés partent à la corbeille |
| Sauvegardes de sécurité | Elles ne suppriment et ne retardent jamais une sauvegarde quotidienne |
| Rappels et corbeille | Les rappels sonnent toujours, même si le widget Rappels est supprimé |
| Sonneries | Homebase joue lui-même le son des rappels, des habitudes et du Pomodoro. Une sourdine générale les coupe |
| Habillage des widgets | Trois apparences au choix : complet, sans titre, sans cadre |
| Déplacement | Uniquement dans le mode « Modifier la disposition » |
| Tâches | Actions secondaires en icônes au survol, clic sur le texte pour ouvrir la fiche |
| Minuteurs | Lancement rapide avec les trois durées les plus utilisées |
| Raccourcis et Applications | Fusionnés dans un widget Lanceur, en liste ou en grille d’icônes seules |
| Teinte d’un tableau | Elle colore toute la carte. Le fond et l’en-tête se choisissent séparément |
| Réglages | Une seule section affichée à la fois |
| Widget « Aujourd’hui » | Plus tard, l’accueil joue ce rôle |
| Capture rapide hors de Homebase | Plus tard |
| Guidage des nouveaux utilisateurs | Plus tard |

L’accueil, les apparences et le mode de modification sont dessinés dans la [maquette manipulable](https://claude.ai/artifact/DqkjgcvyvKfEuiUrB7XfLD), qui fait référence pour le rendu. En cas d’écart entre les deux, cette spec l’emporte.

## Ordre de construction

Les lots se font dans cet ordre : d’abord ce qui protège les données, ensuite ce qui change l’usage quotidien, enfin le confort. Chaque lot se termine par les vérifications communes.

1. **Corbeille et annulation.** Une suppression confirmée est aujourd’hui définitive. C’est le lot le plus délicat.
2. **Rappels fiables.** Les rappels manqués sont déjà retrouvés au retour. Il reste à faire sonner les rappels par l’application, avec une sourdine.
3. **Cartes.** Apparences, en-tête réduit et nom personnalisé. DESIGN.md est à modifier avant.
4. **Barre de tableau et mode « Modifier la disposition ».** Dépend du lot 3, qui libère la hauteur nécessaire.
5. **Widget Tâches.**
6. **Couleurs et teintes.** Les cartes sont déjà corrigées. Il reste les en-têtes et le fond sombre. Avancé au 2026-12-31, sur sa propre branche : il passe avant les lots 2 et 3.
7. **Page d’accueil.** Réutilise les rappels manqués du lot 2 et le plan des tableaux du lot 4.
8. **Recherche Ctrl+K partout.**
9. **Minuteurs et Pomodoro.**
10. **Lanceur.** Sans reprise des anciens widgets.
11. **Ressources et Réglages.**

## Lot 1 : corbeille et annulation

Aujourd’hui, une confirmation précède la suppression, mais les données sont ensuite perdues. Désormais, supprimer un widget ou un tableau le masque, sans rien effacer. On peut revenir en arrière tout de suite, ou pendant 30 jours.

**Comportement**

- La corbeille quitte l’en-tête des cartes. Un bouton « ⋯ » la remplace. Au lot 1, il contient seulement « Supprimer ». Réglages, Renommer et Apparence arrivent au lot 3, puis Modifier la disposition au lot 4. D’ici au lot 3, les réglages des widgets restent accessibles comme aujourd’hui.
- Supprimer marque l’élément (par exemple avec un champ `deleted_at`) et le retire de l’écran, sans fenêtre de confirmation.
- Un bandeau « Notes supprimée » propose « Annuler » pendant 10 secondes. Il ne se ferme pas tant qu’il a le focus. Ctrl+Z fait la même chose hors d’un champ de texte.
- Les Réglages gagnent une section « Corbeille ». Les éléments de plus de 30 jours sont effacés au démarrage.
- Restaurer remet le widget à sa place, ou dans la première zone libre. Si le tableau est plein, l’application demande lequel choisir.
- Un tableau supprimé suit le même chemin. La case « Je comprends… » disparaît.
- Importer une configuration envoie à la corbeille les widgets et tableaux remplacés, avec leurs données. Ils y forment un seul groupe daté, à restaurer d’un coup. Le bandeau propose « Récupérer les éléments remplacés ».
- L’import écrase aussi des réglages, des thèmes, des positions et des configurations de widgets, que la corbeille ne rend pas. Une sauvegarde de sécurité est donc faite automatiquement juste avant. Si elle échoue, l’import n’a pas lieu.
- Avant un import, l’aperçu dit ce qui va changer. Il sert de confirmation : pas de seconde fenêtre.
- Une sauvegarde de sécurité est aussi faite avant de vider la corbeille ou d’y supprimer définitivement un élément. Il n’y en a plus à la suppression d’un tableau, qui est réversible.
- Les sauvegardes de sécurité ont leur propre réserve. Elles ne suppriment et ne retardent jamais une sauvegarde quotidienne.
- Si un élément en corbeille change d’identifiant, tout ce qui lui appartient suit : notes, listes, tâches et images.
- Un élément en corbeille n’apparaît plus nulle part ailleurs : recherche, calendrier, accueil, compteurs, export de configuration. Faire ce tri à un seul endroit, dans l’accès aux données, plutôt que dans chaque écran.
- Les rappels sont communs à toute l’application : ils continuent de sonner quand un widget Rappels est supprimé. Pour en arrêter un, on supprime le rappel lui-même.

**Confirmation, seulement pour l’irréversible**

- Vider la corbeille ou y supprimer définitivement un élément.
- Restaurer une sauvegarde complète, qui remplace les données actuelles.

**C’est fini quand**

- Une note supprimée revient à l’identique après « Annuler », et aussi depuis la corbeille après un redémarrage.
- Un rappel sonne encore après la suppression du widget Rappels.
- Une sauvegarde complète contient la corbeille.
- Les scénarios de restauration sont testés, y compris avec une sauvegarde incomplète.
- Un élément en corbeille est absent de la recherche, du calendrier, de l’accueil et de l’export de configuration.
- Après un import, les widgets et tableaux remplacés se restaurent depuis la corbeille, avec leurs données.
- Une sauvegarde de sécurité existe avant chaque import, et les sauvegardes quotidiennes sont toujours là après une série d’imports.
- Un test vérifie que notes, listes et tâches suivent un élément qui change d’identifiant.

## Lot 2 : rappels fiables

Homebase fait sonner lui-même ses rappels, sans dépendre des notifications de Windows, et un rappel tombé pendant une absence doit être retrouvé au retour.

**Comportement** *(décisions de Marius du 2026-12-31, qui remplacent le bandeau de blocage et l’option « Sonner aussi », complétées le 2027-01-01)*

- Rappels, habitudes et Pomodoro utilisent le même système de son que les minuteurs. Tous les rappels sonnent, sans option.
- La notification Windows reste un simple affichage, sans son. Homebase ne cherche pas à savoir si Windows la bloque.
- La sonnerie d’un rappel, d’une habitude ou d’une fin de phase du Pomodoro s’arrête seule après une minute.
- Une sonnerie peut être arrêtée depuis n’importe quelle page, même sans le widget concerné sur le tableau.
- Un mode sourdine, dans les Réglages, coupe toutes les sonneries : rappels, habitudes, Pomodoro, minuteurs et alarmes.
- Quand la sourdine est active, une icône le montre sur toutes les pages.
- « Sonnés » contient les rappels dont le son a été joué. « Manqués » contient ceux qui sont tombés application fermée ou en sourdine, avec leur heure prévue. « Manqués » passe en premier.
- Au retour, un rappel manqué de plus de 5 minutes ne sonne pas.
- La notification au retour, pour les rappels de moins de 7 jours, reste affichée.
- « Quitter » prévient seulement si un rappel tombe dans les 24 heures, et propose « Réduire » à la place. Les habitudes ne comptent pas.

*Ajouts de Marius du 2027-01-01 : ses notifications Windows restent coupées.*

- Une barre en haut de toutes les pages nomme ce qui sonne : rappel, habitude, minuteur ou phase du Pomodoro.
- « Arrêter la sonnerie » dans la barre coupe le son et retire la ligne. Le rappel reste dans « Sonnés ».
- Si le son s’arrête tout seul, ou en sourdine, la ligne reste affichée sans son, avec l’heure prévue, jusqu’à ce qu’on la ferme. Elle est retrouvée après un redémarrage.
- Au lancement, une seule ligne résume les rappels tombés application fermée (« 3 rappels manqués »), avec un accès à la liste.
- La barre reste sur une seule rangée et propose « Tout fermer ». Elle ne masque pas le tableau, même en 800 × 600. Quand la place manque, elle n’écrit qu’un seul nom après le résumé ; les autres sont dans la liste.
- Fermer une ligne ne valide ni ne supprime rien. Traiter le rappel dans le widget, ou cocher l’habitude, retire sa ligne.
- **Habitudes :** une habitude déjà cochée ne sonne pas. La cocher pendant la sonnerie coupe le son. Manqué, son rappel ne sonne pas et n’entre pas dans le résumé. Les habitudes n’apparaissent ni dans « Sonnés » ni dans « Manqués ».

*Précisions validées le même jour :* démarrer une phase du Pomodoro retire la ligne de la précédente ; un minuteur ou un Pomodoro fini application fermée a sa propre ligne ; un rappel en retard de 5 minutes au plus sonne et a sa propre ligne ; la veille du PC compte comme une absence ; arrêter le son depuis le menu près de l’horloge laisse la ligne, car ce menu ne dit pas ce qui sonnait.

*Précisions validées ensuite :* dans la barre, seules partent les lignes dont le nom est écrit ; une habitude a une seule ligne à la fois ; une habitude manquée n’est visible que dans son widget ; une habitude « N fois par semaine » ne sonne plus une fois son objectif atteint, jusqu’à la semaine suivante.

*Ajouts de Marius du 2027-01-02 :* un nouveau rappel propose la date et l’heure du moment, et refuse une heure déjà passée avec un message à côté du champ. Un volume des sonneries, de 10 à 100 %, est dans les Réglages à côté de la sourdine, avec un bouton « Tester » (`sound-volume.md`).

**C’est fini quand**

- Notifications coupées dans Windows, un rappel sonne quand même, et le rappel d’une habitude non cochée aussi.
- Fenêtre réduite près de l’horloge, le son part à l’heure.
- Application quittée à 9 h, rappel à 10 h, relance à 11 h : le rappel est dans « Manqués », pas dans « Sonnés », et ne sonne pas.
- En sourdine, rien ne sonne, l’icône est visible sur chaque page et le rappel est dans « Manqués ».
- Une sonnerie s’arrête depuis Ressources ou Réglages, et sa ligne disparaît.
- Sans notification Windows, ouvrir la fenêtre sur n’importe quelle page dit ce qui sonne, ou ce qui a sonné et n’a pas encore été vu.

## Lot 3 : apparences, en-tête et nom des cartes

Le contour et le titre deviennent deux réglages séparés. Chaque widget choisit son apparence, avec une valeur par défaut selon son type.

Avant de commencer, modifier DESIGN.md. Il impose aujourd’hui l’inverse sur trois points : le déplacement permanent des cartes, le « + » vert et la taille des décomptes.

| Apparence | Ce qu’on voit | Par défaut pour |
| --- | --- | --- |
| Complet | Titre, cadre et contenu | Tâches, Notes, Rappels, Habitudes, Objectifs, Flux RSS, Calendrier |
| Sans titre | Cadre et contenu | Lanceur, Minuteurs, Pomodoro, Statut des services |
| Sans cadre | Contenu seul, posé sur le fond | Heure, Météo, Recherche |

**Comportement**

- Un champ par widget : complet, sans titre ou sans cadre (`full`, `no_title`, `no_frame` dans les données). Il figure dans l’export de configuration.
- Sans en-tête, le menu du widget s’ouvre par clic droit ou Maj+F10, sur toute la surface de la carte. Aucun bouton n’apparaît au survol.
- Le nom du widget reste lu par un lecteur d’écran, même quand il est masqué.
- L’en-tête passe de 48 à 36 px, et la marge du corps de 16 à 12 px.
- Le titre se modifie par double-clic ou par le menu, avec 40 caractères au plus. Vide, il reprend le nom du type.
- Un compteur discret suit le titre : « 2 restantes », « 1 en retard ». Sous 200 px de large, il se réduit au nombre. Il existe pour Tâches, Rappels, Habitudes et Objectifs.
- Les titres répétés dans Rappels et Habitudes disparaissent. Habitudes reçoit une courbe, Pomodoro un sablier et Heure l’horloge. Deux widgets n’ont jamais la même icône.
- Toutes les cartes gardent le même poids visuel : c’est l’accueil qui dit quoi faire en premier.
- Un nouveau widget « Heure » affiche l’heure en grand et la date.
- « Bonjour » sort du catalogue. S’il sert d’exemple dans le code, il reste disponible en développement seulement.

**C’est fini quand**

- Chaque widget est utilisable dans les trois apparences, à sa taille minimale.
- Le nom personnalisé se retrouve dans la recherche et dans l’export.

## Lot 4 : mode « Modifier la disposition »

Hors de ce mode, aucun widget ne bouge et aucune poignée n’apparaît au survol. Dans ce mode, tous les widgets se déplacent de la même façon, même sans cadre.

**Comportement**

- On y entre par le bouton de la barre, par Ctrl+E ou par le menu d’un widget.
- Chaque widget montre alors son contour, une étiquette de déplacement et un coin pour l’agrandir. Les cases de la grille deviennent visibles.
- La barre du haut affiche l’apparence du widget sélectionné, « Annuler » et « Terminé ».
- Déposé sur une place occupée, le widget échange sa place avec l’autre si les deux tiennent. Sinon, la place s’affiche en rouge et rien ne change.
- Au clavier : flèches pour déplacer, Maj+flèches pour la taille, Entrée pour terminer, Échap pour annuler.
- « Terminé » enregistre tout d’un coup. « Annuler » revient à la disposition d’avant.

**C’est fini quand**

- L’heure et la météo sans cadre se déplacent à la souris et au clavier.
- Les contenus ne réagissent pas aux clics pendant la modification.
- « Annuler » rétablit la position, la taille et l’apparence de tous les widgets.

## Lot 4 : barre de tableau et barre latérale

La barre latérale dit où aller, la barre du haut dit quoi faire sur le tableau ouvert.

- Barre de 48 px en haut du tableau : nom, date, recherche, thème, « Modifier la disposition », « Ajouter un widget ».
- Un double-clic sur le nom du tableau le modifie.
- « Ajouter un widget » est un bouton ordinaire : le vert reste réservé aux validations.
- La barre latérale garde seulement la navigation : accueil, tableaux, nouveau tableau, Ressources, Réglages.
- Il n’y a plus qu’un seul « + » dans la barre latérale, pour créer un tableau.
- Chaque icône a une infobulle au survol et au focus clavier.
- À 800 px de large, la date disparaît et les boutons perdent leur texte.

**C’est fini quand**

- On sait quel tableau est ouvert sans rien survoler.
- La grille tient toujours sans défiler en 800 × 600.

## Lot 5 : widget Tâches

Une ligne montre d’abord la tâche. Les boutons n’apparaissent que quand on s’y intéresse.

- Toujours visibles : la case, le titre, l’étoile si la tâche est importante, l’échéance si elle existe.
- Un retard s’écrit en rouge et en toutes lettres : « En retard de 2 jours ». Sur une petite carte, il s’abrège en « 2 jours ».
- Supprimer et détails apparaissent en icônes au survol ou au focus. Un clic sur le texte ouvre la fiche, où l’on modifie la tâche.
- L’ordre se change en glissant la ligne, ou avec Alt+↑ et Alt+↓.
- Le pied de liste disparaît. « Afficher les terminées » et « Effacer les terminées » passent dans le menu du widget.
- Supprimer une tâche, ou effacer les terminées, propose aussi « Annuler ».

**C’est fini quand**

- Toutes les actions d’une tâche se font sans souris. Les icônes masquées restent dans l’ordre de tabulation : les masquer avec l’opacité, pas avec `display: none`.
- Chaque cible fait au moins 24 px.

## Lot 6 : couleurs et teintes

La teinte d’un tableau colore toute la carte, et le fond et l’en-tête se choisissent séparément, comme aujourd’hui. Les couleurs de texte sont déjà corrigées sur les cartes. Il reste à garantir la lisibilité sur les en-têtes, au seuil AA de 4,5:1.

Les valeurs corrigées sont déjà dans le code. Exemple sur la teinte Menthe en mode clair :

| Couleur | Sans correction | Sur la carte `#d1fae5` | Corrigée | Sur la carte | Sur l’en-tête `#a7f3d0` |
| --- | --- | --- | --- | --- | --- |
| Attention (ocre) | `#9a6700` | 4,29:1 | `#7d4e00` | 6,25:1 | 5,53:1 |
| Succès (vert) | `#1a7f37` | 4,48:1 | `#116329` | 6,52:1 | 5,76:1 |
| Danger (rouge) | `#d1242f` | 4,62:1 | `#a40e26` | 6,94:1 | 6,13:1 |

- Garder ces variantes foncées et leur test automatique.
- En sombre, le rouge passe sous le seuil sur les en-têtes Lagon (4,36:1) et Ciel (4,47:1). L’éclaircir sur toutes les surfaces teintées, corps et en-têtes : le compteur « 1 en retard » du lot 3 s’y affiche.
- Un widget sans cadre n’a pas de carte : il ne prend pas la teinte et garde les couleurs de texte de la page.
- En sombre, le fond de page passe à `#010409`. Les cartes restent à `#0d1117` et leur bordure continue de les délimiter.
- Le sens des couleurs ne change pas : bleu pour la sélection, vert pour valider, ocre pour prévenir, rouge pour le danger.
- Un seul bouton vert par vue. Dans les cartes, « + », « Nouveau rappel » et « Démarrer » deviennent des boutons ordinaires. « Enregistrer » reste vert dans un formulaire ouvert, et « Terminé » reste vert tant que le minuteur sonne.

**C’est fini quand**

- Le test automatique existant couvre aussi le texte des en-têtes : texte, succès, attention et danger atteignent 4,5:1 sur les 12 teintes de fond et les 12 teintes d’en-tête, dans les deux modes.
- Un tableau n’affiche jamais deux boutons verts au repos.

## Lot 7 : page d’accueil

L’accueil s’ouvre à chaque lancement. Il montre l’heure, la météo, la journée et les tableaux, et on agit directement dessus.

**Contenu**

- À gauche, l’heure en très grand, la date, puis la météo, sans cadre ni titre.
- À droite, « Ta journée » : les tâches, rappels et habitudes, à cocher ou à valider sur place.
- En bas, une tuile par tableau : son nom, son plan réel en miniature et ce qui y attend, par exemple « 3 tâches, 1 en retard ». Une dernière tuile crée un tableau.
- En haut à droite, la recherche, les Ressources et les Réglages. La barre latérale n’apparaît pas sur cette page.

**Comportement**

- « Ta journée » ne stocke rien : elle reprend la lecture des données du Calendrier. Cocher et valider sont à écrire, car le Calendrier est en lecture seule.
- Trois groupes, dans cet ordre : en retard (avec les rappels manqués), aujourd’hui, ensuite (3 éléments au plus). Un groupe vide disparaît.
- Un élément coché reste barré 5 secondes, puis s’en va, ce qui laisse le temps de corriger.
- Un clic sur le texte ouvre l’élément dans son widget d’origine.
- Les touches 1 à 9 ouvrent les tableaux, hors d’un champ de texte.
- Journée vide : « Rien d’autre aujourd’hui », suivi du prochain élément daté.
- Dans un tableau, l’icône maison ramène à l’accueil.

**C’est fini quand**

- Cocher une tâche ici met à jour le widget Tâches et le Calendrier sans rechargement.
- Le passage de minuit met la page à jour, selon le fuseau choisi.
- La page tient sans défiler en 800 × 600, avec une journée chargée. Au-delà de la place disponible, une ligne indique « + 3 autres ».
- Avec beaucoup de tableaux, la rangée de tuiles défile, sans réduire « Ta journée ».

## Lot 8 : recherche Ctrl+K

Ctrl+K ouvre une palette au centre de l’écran, sur toutes les pages, même sans widget Recherche.

- Elle reprend le moteur du widget Recherche : raccourcis, notes, tâches, ressources, puis le web.
- Elle propose aussi des actions : créer une tâche, lancer un minuteur, aller à un tableau, ouvrir un réglage.
- Elle mesure 560 px de large au plus et reprend l’ombre des dialogues existants.
- Le widget Recherche reste disponible, mais n’est plus nécessaire.

**C’est fini quand** Ctrl+K fonctionne sur l’accueil, dans Ressources, dans Réglages et sur un tableau vide.

## Lot 9 : Minuteurs et Pomodoro

La carte montre d’abord ce qui tourne. Le formulaire complet n’apparaît que si rien n’est en cours.

- Rien ne tourne : le formulaire actuel.
- Un minuteur tourne : grand décompte, barre de progression (déjà en place) et commandes. En dessous, une ligne « Lancer aussi » avec trois durées et « Autre… ».
- Les trois durées sont les plus utilisées de l’historique, avec leur nom : « Pâtes 10 min ».
- Un minuteur qui sonne passe en haut, avec son bouton d’arrêt toujours visible.
- Les trois onglets Minuteur, Chrono et Alarme existent déjà et restent. Ils passent en texte souligné, sur une ligne.
- L’historique est secondaire et replié.
- Pomodoro : décompte de 48 px, barre de progression et points du cycle. Le nom de la phase est toujours écrit. Les boutons des autres phases passent dans le menu. « Démarrer » reste l’action la plus visible de la carte, sans être vert (décision de Marius, 31 décembre 2026) : la place, la taille ou la graisse le distinguent, pas la couleur d’action principale.
- La taille du décompte suit la largeur de la carte (`@container`) : 24, 32 ou 48 px. Au minimum restent le nom, le décompte et la pause.

**C’est fini quand**

- Sur une carte de 4 × 4 cases avec un minuteur en cours, rien ne défile.
- Un lecteur d’écran annonce la fin, pas chaque seconde.

## Lot 10 : Lanceur

Raccourcis et Applications deviennent un seul widget, qui mélange sites et programmes dans l’ordre choisi à la main.

**Deux dispositions, au choix pour chaque Lanceur**

- **Liste :** une ligne par élément, avec l’icône, le nom et le domaine du site.
- **Grille :** les icônes seules, sans nom écrit, pour gagner de la place. Le nom apparaît en infobulle au survol et au focus, et reste lu par un lecteur d’écran.

**Comportement**

- Chaque Lanceur a sa propre sélection, prise dans une liste commune. Un tableau « Dev » et un tableau « Jeux » peuvent donc différer.
- Sans icône disponible, la tuile affiche la première lettre du nom.
- Les programmes gardent leur autorisation dans les Réglages et leur fenêtre Windows : la sécurité ne change pas.
- Les widgets Raccourcis et Applications sont retirés du code, sans migration ni conversion à l’import : il n’y a aucune donnée à reprendre.

**C’est fini quand**

- Les flèches du clavier parcourent la grille.
- Une configuration avec un Lanceur s’exporte et s’importe sans perte.

## Lot 11 : Ressources et Réglages

**Ressources**

- Un article se lit dans une colonne de 720 px au plus, en texte de 17 px, avec un seul bord gauche à 32 px du bord de la carte. Le code, les tableaux et les images peuvent s’étendre vers la droite jusqu’à 860 px.
- Chaque bloc de code a un bouton « Copier » toujours visible.
- Un sommaire apparaît à droite à partir de trois sections, si la fenêtre a la place.
- L’éditeur garde sa propre largeur : texte et aperçu côte à côte à partir de 1 100 px, onglets en dessous.

**Réglages**

- Un sommaire fixe de 200 px à gauche, et une seule section affichée à la fois.
- Sept sections : Apparence, Son, Données, Accès réseau, Applications, Liens, Système.
- « Données » regroupe Sauvegardes, Configuration et Corbeille. Chacune dit ce qu’elle contient : la sauvegarde prend tout, images comprises, alors que la configuration exclut notamment les notes, les tâches et les raccourcis.
- À 800 px de large, le sommaire devient une liste déroulante en haut.

**C’est fini quand**

- Une ligne d’article ne dépasse pas environ 90 caractères.
- Un lien « Autoriser dans les Réglages » ouvre directement la bonne section.
- Tous les réglages des dix blocs actuels se retrouvent dans les sept sections.

## Règles communes à tous les lots

Tous les widgets partagent les mêmes boutons, menus, états et confirmations. Leur contenu, lui, reste libre.

- Même accès aux réglages partout : le menu « ⋯ » ou le clic droit, avec un panneau qui s’ouvre dans la carte.
- Même indicateur partout où l’enregistrement est automatique.
- Espacements sur une échelle de 4 px.
- Une couleur est toujours accompagnée d’un texte ou d’une icône.
- Pas de dégradés décoratifs, d’ombres partout ni d’animations permanentes.

**À vérifier avant de clore un lot**

- [ ] Modes clair et sombre
- [ ] Les 12 teintes
- [ ] Fenêtre de 800 × 600, sans défilement du tableau
- [ ] Tailles minimales des widgets
- [ ] Tout au clavier, avec un focus visible
- [ ] Contraste AA et cibles de 24 px au moins
- [ ] Textes français longs
- [ ] Animations réduites quand Windows le demande
- [ ] Suppression, annulation et restauration
- [ ] Aucune ressource distante nécessaire à l’interface

## Plus tard

Ces éléments sont hors de la refonte et ne doivent pas être commencés avec elle.

**Guidage des nouveaux utilisateurs (propositions de ChatGPT)**

- Première ouverture guidée, avec un tableau de démonstration facultatif.
- Modèles de tableaux : Quotidien, Travail, Développement, Connaissances.
- Catalogue de widgets avec recherche, catégories, description courte et taille conseillée.

Pour ne pas compliquer ce travail, les noms et les icônes choisis pendant la refonte doivent déjà être clairs pour quelqu’un qui découvre Homebase.

**Autres idées gardées**

- Widget « Aujourd’hui » à poser sur un tableau, avec le contenu de « Ta journée ».
- Capture rapide : un raccourci global qui note une tâche sans ouvrir Homebase. Le laisser vide par défaut, car il pourrait prendre celui d’un autre logiciel.
- Une tâche qui déclenche un rappel, ce qui n’existe pas aujourd’hui.

## État actuel, vérifié dans le code

Claude Code a répondu aux questions laissées ouvertes par les deux critiques, sans lancer l’application.

| Sujet | Aujourd’hui |
| --- | --- |
| Rappel échu, application fermée | Retrouvé au retour dans « Sonnés », avec une notification s’il a moins de 7 jours |
| Sauvegardes quotidiennes | Sur le même disque, dans le dossier `backups` à côté de la base. Un second emplacement est prévu en phase 6 |
| Couleurs de texte selon la teinte | Déjà corrigées sur les cartes, avec un test automatique |
| Tâche qui déclenche un rappel | Impossible |
| Calendrier | En lecture seule |
