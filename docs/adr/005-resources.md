# ADR-005 : Page « Ressources » (articles Markdown, catégories, tags, images, liens, recherche)

- **Statut** : accepté (2026-12-30). RD1 à RD8 validées par Marius telles que recommandées. RD9 à RD12 (liens) ajoutées à sa demande le même jour ; la portée de la confiance (RD11, adresse exacte) est confirmée par lui. Les points encore marqués « interprétation » sont notre lecture, à corriger s'il voulait autre chose.
- **Date** : 2026-12-30
- **Auteur** : architect (Opus)
- **Documents liés** : `PLAN.md` §3, ADR-002 (§2.7 images, §3.3 conventions SQL, O3 commandes typées), ADR-003 (dates), `DESIGN.md`, `specs/backup-restore.md` (D2, §4.3, §10.7), `specs/backup-restore-checks.md`. Spec d'implémentation : `docs/specs/resources.md`.

---

## 0. Décidé avant cet ADR (non rouvert)
SQLite ; commandes Rust typées, sans SQL, nom de table ni chemin venant du front ; article en Markdown (titres, paragraphes, liens, images) ; catégories hiérarchiques et tags ; MiniSearch branché dans la recherche globale ; DOMPurify et CSP stricte ; images redimensionnées avant stockage, en fichiers `images/<uuid>.<ext>`, chemin relatif en base ; signature binaire vérifiée ; écriture temporaire puis renommage ; clic sur un lien → `UrlOpener`, jamais de navigation de la WebView.

**Écarts constatés par rapport à ces décisions** (aucun ne les contredit) :
1. **Formats** : png, jpg, jpeg, webp, gif et avif sont tous acceptés **en entrée**. Le redimensionnement réencode ; sur disque, on n'écrit donc que `webp` et `gif`. C'est un sous-ensemble de la liste acceptée par la sauvegarde.
2. **Glisser-déposer** : par défaut, Tauri remplace le gestionnaire de dépôt de WebView2. Le dépôt HTML5 ne fonctionne sous Windows qu'avec `dragDropEnabled: false` (V9). Il est donc hors de la v1 (RD6).

---

## 1. Contexte

### 1.1 Besoin
Un mini-blog personnel, mono-utilisateur et local : écrire des articles, y coller des captures, les relier entre eux et à des sites externes, les classer, les retrouver par la recherche. La phase 5 (documentation) s'appuiera peut-être dessus.

Demande de Marius du 2026-12-30 : des liens externes ou vers d'autres ressources ; pour un lien externe, une fenêtre d'avertissement qui confirme qu'on a conscience du lien sur lequel on clique, avec une case à cocher pour garder en mémoire qu'on lui fait confiance ou non, selon le choix.

### 1.2 Faits vérifiés (2026-12-30)
| # | Fait | Source |
|---|---|---|
| V1 | `marked` 18.4.5 (2026-12-29) : MIT, aucune dépendance, ESM, 74 432 o (`marked.esm.js`), publications hebdomadaires. N'assainit pas sa sortie et laisse passer le HTML brut ; sa documentation renvoie à DOMPurify | registre npm, unpkg, GitHub, marked.js.org |
| V2 | `markdown-it` 15.3.0 (2026-12-30) : MIT, 6 dépendances, HTML brut désactivé par défaut. Avis « High » publiés les 12/09, 16/10, 15/12, 23/12 et 27/12/2026 (dénis de service). `marked` : un seul avis en 2026 (23/04, High) | registre npm, pages d'avis GitHub |
| V3 | `dompurify` 3.5.2 (2026-12-20) : MPL-2.0 ou Apache-2.0, 33 266 o minifié, entretien actif. Les dix avis les plus récents touchent `SAFE_FOR_TEMPLATES`, `IN_PLACE`, `CUSTOM_ELEMENT_HANDLING`, le mode XHTML et `setConfig()` : options que nous n'utilisons pas | registre npm, avis et versions GitHub |
| V4 | DOMPurify : `RETURN_DOM_FRAGMENT` rend un `DocumentFragment`. La valeur de **tout** attribut autorisé qui n'est pas « URI safe » est confrontée à `ALLOWED_URI_REGEXP` ; avec une expression stricte, un attribut maison doit figurer dans `ADD_URI_SAFE_ATTR`. `data:` reste accepté sur `img[src]` quelle que soit l'expression. Les espaces aux bords d'une valeur sont retirés | `purify.ts` 3.5.2, README |
| V5 | `minisearch` 7.3.0 : MIT, aucune dépendance, 81 880 o non minifié ; `discard`, `replace`, `addAllAsync` ; découpe par défaut sur espaces et ponctuation, seule normalisation = minuscules | registre npm, unpkg, documentation |
| V6 | Tauri : `invoke` accepte un `Uint8Array` comme corps brut, avec en-têtes ; côté Rust `tauri::ipc::Request` (`body()`, `headers()`) et `tauri::ipc::Response` pour rendre des octets sans JSON | v2.tauri.app, docs.rs 2.13.1 |
| V7 | Protocole maison (`register_uri_scheme_protocol`) : ouvert à **toutes** les webviews, URL `http://<nom>.localhost/…` sous Windows. Protocole asset : à activer, portée à déclarer, origine à ajouter à la CSP | docs.rs, v2.tauri.app |
| V8 | `canvas.toBlob` : type non pris en charge → PNG silencieux (il faut lire `blob.type`) ; `null` possible | MDN |
| V9 | `dragDropEnabled` vaut `true` par défaut ; le désactiver est nécessaire au glisser-déposer HTML5 sous Windows. `tauri.conf.json` ne le définit pas | v2.tauri.app, `tauri.conf.json` |
| V10 | WebP : conteneur RIFF, blocs `VP8X`, `VP8 `, `VP8L`, `ALPH`, `ICCP`, `ANIM`, `ANMF`, `EXIF`, `XMP ` | spec RIFF de WebP |
| V11 | Edge lit l'AVIF depuis la version 121 (janvier 2024) | presse spécialisée |
| V12 | Sauvegarde : l'instantané de la base est pris **avant** l'inventaire des images ; une image qui disparaît pendant la copie fait échouer la sauvegarde ; un fichier au nom non conforme est ignoré | `backup/create.rs`, `backup/archive.rs` |
| V13 | Archives complètes gardées : 10 manuelles, 7 quotidiennes, plus la réserve de sécurité (5, dont `pre-restore` complètes). `pre-migration`, `pre-import`, `pre-delete` : base seule. Restaurer « base seule » garde les images présentes | spec backup-restore |
| V14 | Restauration : `CHECK` de toutes les tables revérifiés, 1 Mio au plus par ligne, lecture par `rowid` (donc **pas** de `WITHOUT ROWID`). Un cycle dans un arbre n'est pas détectable par un `CHECK`. Toute restauration exige l'accord de Marius dans une fenêtre Windows native | `backup/rows.rs`, spec restore-native-confirm |
| V15 | Bundle initial : marge d'environ 0,4 kB sous le plafond (référence 482 825 o, ± 2 kB) ; Marius a accepté de relever la référence « délibérément au prochain widget » (R2 a) | ROADMAP, revue de phase 3 |
| V16 | La CI bloque sur `npm audit --audit-level=high --omit=dev` | `ci.yml` |
| V17 | `parseWebUrl` est la règle unique des adresses ouvrables : `http` ou `https`, sans identifiants, 2 048 caractères au plus ; elle rend `URL.href` normalisé (hôte en minuscules et en punycode). `UrlOpener.open` la réapplique | `core/system/web-url.ts`, `url-opener.ts` |
| V18 | Les Raccourcis ouvrent leur adresse sans avertissement, et une archive restaurée ramène raccourcis et accès réseau tels quels | `widgets/`, `SECURITY-NOTES.md` |
| V19 | Côté Rust, l'analyse d'adresse existe déjà (`reqwest::Url`) : aucune crate à ajouter | `src/net/url_policy.rs` |

### 1.3 Supposé (à vérifier pendant les lots)
| # | Supposition | Vérifiée par |
|---|---|---|
| S1 | Sur une image `blob:`, `naturalWidth/naturalHeight` sont connus sans décoder tous les pixels | M-RE-6 |
| S2 | L'encodeur WebP du canvas de WebView2 n'écrit ni `EXIF` ni `XMP `. Sinon le Rust refuse l'image (échec fermé) et le lot s'arrête | M-RE-5 |
| S3 | WebView2 lit l'AVIF comme Edge (V11) ; sinon message « image illisible » | M-RE-5 |
| S4 | Une commande `async` peut recevoir `tauri::ipc::Request<'_>` avec un `State<'_, _>` | compilation, lot R0 |
| S5 | Une capture de 2048 px en WebP pèse quelques centaines de ko | mesure, M-RE-5 |
| S6 | `URL` de la WebView et `reqwest::Url` donnent la même forme normalisée, y compris pour les hôtes internationaux. En cas d'écart, le choix n'est pas mémorisé et l'avertissement revient (échec fermé) | vecteurs communs, lots R10 et R11 |

---

## 2. Options étudiées

### 2.1 Bibliothèque Markdown
| Option | Pour | Contre |
|---|---|---|
| **A. `marked` 18.4.5** (retenue) | aucune dépendance ; rendu surchargeable par jeton ; peu d'avis | HTML brut à neutraliser par notre `renderer` |
| B. `markdown-it` 15.3.0 | HTML brut coupé par défaut | 6 dépendances ; cinq avis « High » en quatre mois : chacun rougirait la CI (V16) pour un déni de service que Marius ne peut s'infliger qu'à lui-même |
| C. AST rendu par des gabarits Angular | aucune chaîne HTML | un moteur de rendu à écrire et à entretenir ; contredit la décision DOMPurify |

L'avantage de B ne compte pas : la barrière de sécurité est DOMPurify dans les deux cas.

### 2.2 Insertion dans le DOM
- **A. Fragment DOM** (retenue) : `RETURN_DOM_FRAGMENT` puis `replaceChildren`. Compatible avec `check-no-raw-html` tel quel ; aucun contournement de l'assainisseur d'Angular.
- B. Liaison HTML d'Angular avec contournement : impose une exception dans trois gardes. Écartée.
- Trusted Types (`require-trusted-types-for`) : écarté en v1. Il touche toute l'application (Angular, PrimeNG, scripts injectés par Tauri) ; piste pour l'audit de la phase 6.

### 2.3 Affichage des images
| Option | CSP | Capacités | Avis |
|---|---|---|---|
| **A. Commande typée rendant des octets, puis `blob:`** (retenue) | `img-src` + `blob:` | 1 permission `allow-…` | passe par l'ACL ; mémoire libérable (`revokeObjectURL`) ; pas de base64 |
| B. `data:` par commande | inchangée | 1 permission | le plus simple, mais la taille augmente d'un tiers et l'image reste dans le DOM en texte (jusqu'à 7 Mo par GIF) |
| C. Protocole asset | `+ http://asset.localhost` | feature `protocol-asset` et portée de fichiers | ouvre une lecture de fichiers par chemin venant du front : contraire à O3 |
| D. Protocole maison | `+ http://<nom>.localhost` | hors ACL | joignable par toute webview ; du code de routage pour peu de gain |

`blob:` ne vaut que pour `img-src` : un `blob:` ne peut être créé que par un script déjà en cours d'exécution dans la page, et il ne peut ici servir ni de script ni de cadre.

### 2.4 Redimensionnement
- **A. Canvas de la WebView** (retenue) : décodage dans le processus de rendu isolé ; tous les formats de Chromium ; le réencodage retire EXIF et GPS ; aucune crate.
- B. Crate Rust `image` : décodeurs d'octets inconnus dans le processus privilégié, dépendances lourdes, AVIF difficile. Écartée.

Le Rust ne fait pas confiance au front : il relit l'en-tête du fichier reçu (signature, blocs, dimensions, taille) et refuse toute image qui porte encore des métadonnées.

### 2.5 Lien image-article
- **A. Une image appartient à un article** (`article_id`) ; le texte la cite par `images/<uuid>.<ext>` (retenue). Un seul propriétaire, aucune table de liaison.
- B. Bibliothèque partagée entre articles : table de liaison et comptage de références, sans besoin exprimé.

Conséquence de A : un texte copié d'un article à un autre n'emporte pas ses images ; l'aperçu montre aussitôt « image introuvable ».

### 2.6 Enregistrement
- **A. Automatique** (retenue, RD1), comme les Notes : pas de perte, pas de dialogue « modifications non enregistrées », et l'article existe avant sa première image.
- B. « Enregistrer » explicite, comme Habitudes et Objectifs : permet d'abandonner, mais demande une garde de navigation, un brouillon et des images sans propriétaire.

### 2.7 Syntaxe du lien interne
- **A. `[texte](resources/<uuid>)`** (retenue) : même forme que les images ; Markdown standard ; aucun nouveau schéma d'adresse.
- B. Schéma maison (`resource:<uuid>`) : obligerait à élargir l'expression des adresses permises ; un schéma inconnu laissé dans un `href` serait transmis à Windows.
- C. `[[Titre]]` : ambigu avec deux titres égaux, cassé par un renommage, et demande une extension de `marked`.

### 2.8 Portée de la confiance
- **A. Adresse exacte normalisée** (retenue, confirmée par Marius). C'est aussi le choix le plus prudent : faire confiance à une page d'un site partagé (GitHub, Google Docs) ne vaut pas pour toutes les autres.
- B. Hôte entier : moins de fenêtres, mais une confiance bien plus large que ce que l'on a vu. Écartée.

---

## 3. Décision

### 3.1 Décisions de Marius (2026-12-30)
**Validées telles que recommandées :**
- **RD1 — Enregistrement** automatique : 1 s après la dernière frappe, à la perte du focus, en quittant la page.
- **RD2 — Brouillons** : aucun statut « brouillon ».
- **RD3 — Suppression d'une catégorie** : refusée tant qu'elle a des sous-catégories ; ses articles remontent dans la catégorie parente (ou « Sans catégorie »). Aucun article n'est supprimé ainsi.
- **RD4 — GIF** gardés tels quels, animation comprise, jusqu'à 5 Mio et 4096 px.
- **RD5 — Poids des images** : côté le plus long réduit à 2048 px, WebP qualité 0,85, 500 Mio au total, 2 000 images. Au pire, 22 archives complètes × 500 Mio ≈ 11 Gio de disque.
- **RD6 — Glisser-déposer** : pas en v1 ; collage (`Ctrl+V`) et bouton « Image ».
- **RD7 — Image retirée** : effacée après 30 jours, pour qu'une restauration « base seule » retrouve ses images.
- **RD8 — Bundle initial** : référence relevée dans un commit dédié si le coût reste sous 1 kB.

**Ajoutées à sa demande :**
- **RD9 — Liens internes.** *Demandé* : lier une ressource à une autre. *Interprétation* : la cible s'ouvre dans l'application, sans avertissement ; on la choisit dans un sélecteur par titre, sans identifiant à taper.
- **RD10 — Avertissement avant un lien externe.** *Demandé* : une fenêtre confirme qu'on a conscience du lien, avec une case pour mémoriser la confiance ou la défiance, selon le choix. *Interprétation* : la fenêtre montre l'adresse complète, l'hôte en évidence et le texte du lien ; focus initial sur « Annuler ».

  | Case | Bouton | Effet |
  |---|---|---|
  | décochée | Ouvrir | ouvre ; rien n'est mémorisé |
  | décochée | Annuler | n'ouvre pas ; rien n'est mémorisé |
  | cochée | Ouvrir et faire confiance | ouvre ; ce lien s'ouvrira désormais sans avertissement |
  | cochée | Ne pas ouvrir et bloquer | n'ouvre pas ; ce lien sera montré comme bloqué |
  | indifférent | Échap | n'ouvre pas ; rien n'est mémorisé |

  Un lien bloqué n'est jamais ouvert directement : un clic montre qu'il est bloqué et propose « Changer d'avis », qui ramène au choix ci-dessus.
- **RD11 — Portée.** *Confirmée* : l'adresse exacte. Techniquement : adresse normalisée, fragment et paramètres compris (§2.8).
- **RD12 — Revoir ses choix.** *Interprétation* : une section « Liens des ressources » dans Réglages liste les choix et permet de les oublier. Raccourcis, RSS, Recherche et Météo ne changent pas.

### 3.2 Décisions techniques
| # | Sujet | Décision |
|---|---|---|
| RT1 | Tables V12 | `resource_categories`, `resource_articles`, `resource_article_tags`, `resource_images`, `resource_link_choices`, toutes `STRICT`, avec `rowid` (V14) |
| RT2 | Catégories | profondeur maximale **4**, 200 au plus ; ordre alphabétique français calculé par le front (aucune colonne d'ordre) ; nom unique sans casse parmi les sœurs (`name_key`) ; cycles et profondeur refusés par le Rust sous `BEGIN IMMEDIATE`. Tout parcours d'arbre est borné, dans le Rust comme dans le front, car une base forgée peut contenir un cycle (V14) |
| RT3 | Tags | une seule table `(article_id, tag_key, tag)`, sans identifiant ni écran de gestion : un tag naît à la saisie et disparaît avec son dernier article. Comparés sans casse, avec accents ; l'orthographe déjà employée par un autre article l'emporte. 10 par article, 32 caractères |
| RT4 | Articles | titre de 1 à 200 caractères ; corps de 100 000 caractères et 400 000 octets au plus ; 1 000 articles ; 32 Mio de texte cumulé. Suppression définitive après confirmation ; ses images passent en attente d'effacement |
| RT5 | Création | petit formulaire (titre obligatoire, catégorie), puis éditeur : l'article existe toujours avant ses images |
| RT6 | Conflits | une seule instance, une seule fenêtre : dernier écrit gagne (ADR-002 §3.5) ; écritures en série dans l'éditeur |
| RT7 | HTML brut | affiché comme du texte par `marked`, puis assaini de toute façon |
| RT8 | Assainissement | listes blanches fermées ; **`src` n'est pas autorisé** : aucune image distante ne peut être demandée, quel que soit le texte. L'adresse `blob:` est posée après coup par notre code, à partir de l'identifiant |
| RT9 | Liens externes | `http` et `https` acceptés par `parseWebUrl` seulement. Après assainissement, **`href` est retiré du DOM** : l'élément devient `role="link" tabindex="0"`, l'adresse est gardée en mémoire. Même si l'interception échoue, la WebView ne peut pas naviguer. Toute autre adresse : texte simple |
| RT10 | Images : écriture | corps brut vers `resource_image_add`. Transaction `BEGIN IMMEDIATE` : insertion, renommage du fichier temporaire, validation. 100 images par article |
| RT11 | Images : effacement | balayage dans le fil de la sauvegarde quotidienne, **sous le même verrou** et après la sauvegarde ; marque les images non citées, adopte les fichiers sans ligne, efface après 30 jours. Aucun effacement ailleurs (V12) |
| RT12 | Image absente | cadre « image introuvable » à la place de l'image ; une restauration n'est pas refusée pour cela |
| RT13 | Recherche | index en mémoire, construit à la première recherche, jamais persisté ; champs titre (×3), tags (×2), corps (×1) ; accents, casse et ligatures repliés ; texte reçu par pages de 1 Mio |
| RT14 | Navigation | `/resources`, `/resources/new`, `/resources/:id`, `/resources/:id/edit`, chargées par une seule route paresseuse ; filtres dans l'URL |
| RT15 | Export JSON | exclu, choix de liens compris, comme objectifs, habitudes et tâches (GD6). Tout est dans la sauvegarde |
| RT16 | Liens internes | reconnus par notre `renderer`, transmis par l'attribut `data-hb-article` : **`ALLOWED_URI_REGEXP` reste limitée à `http(s)`**. L'identifiant n'est jamais utilisé comme chemin : seule la forme UUID exacte passe, et la navigation est `['/resources', id]` |
| RT17 | Cible absente | affichée comme du texte, avec la mention « article introuvable ». Le texte d'un lien ne suit pas un renommage ; un lien **sans texte** affiche le titre actuel |
| RT18 | Mémoire des choix | table `resource_link_choices` (adresse unique, `trusted` ou `blocked`), 2 000 lignes ; trois commandes `resource_link_*`. Le Rust exige une adresse **déjà** normalisée, égale à sa propre normalisation |
| RT19 | Lecture en échec | échec **fermé** : la fenêtre s'affiche, avec la mention que les choix mémorisés sont illisibles. Un échec d'écriture n'empêche pas l'ouverture demandée ; il est signalé |
| RT20 | Fenêtre | dialogue Angular ordinaire (`p-dialog`), chargé à la demande. Pas de dialogue natif : ce choix ne protège pas d'un front compromis, voir R8 |
| RT21 | Restauration | les choix d'une archive sont **conservés tels quels** (voir ci-dessous) |
| RT22 | Travail en parallèle | un premier lot (R0) pose le schéma, les DTO et toutes les commandes enregistrées, avec des corps provisoires ; les lots suivants ne touchent plus aux fichiers d'enregistrement |

**Pourquoi garder les choix restaurés (RT21).** Une archive forgée peut contenir des liens « de confiance ». Les effacer n'apporterait rien : la même archive peut contenir des Raccourcis, qui s'ouvrent sans avertissement (V18), et tout le texte des articles. Le pire effet est l'ouverture, après un clic de Marius, d'une page `http(s)` dans son navigateur. En face, effacer ferait perdre ses choix à chaque restauration légitime. Les garde-fous restent : accord natif avant toute restauration, `CHECK` limitant les adresses à `http(s)`, `parseWebUrl` et portée de l'opener à l'ouverture, liste révocable dans Réglages.

### 3.3 CSP finale (mot pour mot)
```
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'none'
```
Seul changement : `blob:` dans `img-src`. `dangerousDisableAssetCspModification` ne change pas. Capacités : quinze permissions `allow-resource-*`, rien d'autre ; la portée de `opener:allow-open-url` ne change pas.

---

## 4. Conséquences
- Première donnée stockée en fichiers : la base et `images\` doivent rester cohérentes (RT10 à RT12).
- Deux dépendances de rendu et une de recherche, toutes à la demande. `npm audit` les surveille.
- `DataError` gagne une variante `storage` (disque plein, accès refusé).
- Le fil quotidien fait un travail de plus ; il reste court et protégé par le verrou existant.
- Un site souvent cité par des pages différentes demandera un accord par page (RD11).
- V12 est immuable dès son premier lancement sur la vraie base : pas de `npm run dev` avant la revue du lot R0.

## 5. Risques
| # | Risque | Parade |
|---|---|---|
| R1 | XSS par un article (texte collé) : une XSS donne accès aux commandes de l'application | trois barrières : HTML neutralisé, listes blanches sans `src`, CSP ; vecteurs testés séparément sur chacune des deux premières |
| R2 | Faille future de DOMPurify | ni `IN_PLACE`, ni gabarits, ni éléments personnalisés, ni hooks ; mise à jour par Dependabot |
| R3 | Poids des sauvegardes | plafond RD5 ; mesure à la revue de phase |
| R4 | Image perdue par le balayage | effacement différé, réversible tant que l'article la cite de nouveau, après la sauvegarde du jour, et jamais si elle a échoué. Une horloge système très en avance peut raccourcir le délai : accepté. Restauration de la base seule : une image déjà en attente depuis plus de 30 jours dans l'archive est effacée au premier balayage ; l'archive `pre-restore`, complète, la garde : accepté |
| R5 | Image piégée (bombe de décompression) | dimensions lues avant dessin (S1) ; décodage dans le processus isolé, dont l'arrêt ne touche ni la base ni les fichiers |
| R6 | Front compromis | il peut écrire des images conformes et bornées, sans jamais choisir un chemin ; il ne peut pas effacer de fichier directement |
| R7 | Métadonnées dans les GIF gardés tels quels | commentaires possibles, pas d'EXIF ; accepté |
| R8 | **L'avertissement n'est pas une barrière de sécurité.** Il protège du clic distrait. Un front compromis peut appeler l'opener ou enregistrer une confiance sans passer par la fenêtre | assumé et écrit dans SECURITY-NOTES. Les vraies limites restent celles de l'opener : `http(s)` seulement |
| R9 | Adresse trompeuse : homographe, `banque.example.evil.example`, texte différent | hôte affiché en entier et en punycode, texte du lien montré à côté de l'adresse. Aucun jugement automatique sur l'adresse : l'utilisateur décide |
| R10 | Un lien de confiance redirige, ou son contenu change | la confiance porte sur l'adresse, pas sur son contenu ; accepté |
| R11 | Un corps provisoire (RT22) oublié | réponse `unavailable`, donc visible ; marqueur `STUB` dont la garde refuse la présence à la fin de la phase |

## 6. Cas limites
Repris et précisés dans la spec, §8 : arrêt brutal à chaque étape d'un ajout, image collée puis retirée, article supprimé puis base restaurée, cycle forgé, doublon de clic, disque plein, hors-ligne, changement d'heure et de fuseau (affichage seulement), sauvegarde pendant un ajout, restauration en attente ; pour les liens : cible supprimée ou renommée, lien vers soi-même, choix illisibles, plafond atteint, adresse normalisée différemment. Aucune synchronisation n'existe : pas de conflit entre appareils.

## 7. Sources (consultées le 2026-12-30)
- https://registry.npmjs.org/marked/latest ; https://marked.js.org/ ; https://marked.js.org/using_pro ; https://github.com/markedjs/marked/releases ; https://github.com/markedjs/marked/security/advisories
- https://registry.npmjs.org/markdown-it/latest ; https://github.com/markdown-it/markdown-it/security/advisories
- https://registry.npmjs.org/dompurify/latest ; https://github.com/cure53/DOMPurify (README, `src/purify.ts` 3.5.2, versions, avis)
- https://registry.npmjs.org/minisearch/latest ; https://lucaong.github.io/minisearch/types/MiniSearch.Options.html
- https://v2.tauri.app/develop/calling-rust/ ; https://v2.tauri.app/reference/config/ ; https://v2.tauri.app/reference/javascript/api/namespacecore/ ; https://docs.rs/tauri/2.13.1/tauri/ipc/struct.Request.html ; https://docs.rs/tauri/latest/tauri/struct.Builder.html
- https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/toBlob ; https://developers.google.com/speed/webp/docs/riff_container
- https://www.neowin.net/news/microsoft-edge-121-finally-brings-avif-support/
- Tailles : `https://unpkg.com/<paquet>@<version>/?meta`. Bundlephobia a refusé l'accès (403) : aucune taille gzip vérifiée.
- V17 à V19 : lecture du dépôt.
