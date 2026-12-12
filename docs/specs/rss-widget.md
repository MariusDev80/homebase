# Mini-spec : widget Flux RSS

- **Statut** : acceptée le 2026-12-11 (W1, W3, W5 et W9 validées par Marius selon les recommandations, §13)
- **Date** : 2026-12-11
- **Auteur** : architect (Opus)
- **Destinataire** : `implementer` (Sonnet), en **trois lots** (§11) : RW1 (logique pure, config), RW2 (composant, rafraîchissement, liens), RW3 (panneau : sources, filtre ; aide dans Réglages). Chaque lot lit aussi `CLAUDE.md` (Sécurité, Conventions), `docs/DESIGN.md` (§3 « Panneau dans une carte », §4, §5), `docs/adr/001-widget-contract.md` (§3.1, §3.8), `docs/specs/http-client.md` (§8.5, §9.3, §9.6, §9.7, §11), `docs/specs/weather-widget.md` §8.5 (modèle de rafraîchissement et de panneau).
- **ROADMAP** : phase 3, « (O) Mini-specs des widgets RSS et Statut » (partie RSS) et « (S) Widget RSS ».
- **Liens** : `docs/rss-sources.md` (les trois flux hypixel.net de Marius).
- **Hors périmètre** : tout changement Rust (aucune commande, permission, migration ni CSP nouvelle) ; ajout ou modification de cibles depuis le widget ; état lu/non lu (W9) ; autodécouverte de flux (N10).

> Règle : ne pas improviser. Si une supposition (§1.2) se révèle fausse, ou si un critère ne peut pas être tenu sans s'écarter de cette spec, **s'arrêter et rapporter**.

---

## 0. En bref
1. Un widget `rss` affiche les articles de **1 à 10 flux** déjà autorisés dans Réglages « Accès réseau », fusionnés et triés du plus récent au plus ancien (50 au plus). Sa config ne contient que des **identifiants de cibles** (`{ targetIds }`), jamais d'URL.
2. Tout passe par l'existant : `FeedService` (`fetch`, `items`, `setFilter`, `cached`), `NetAccessRepository` en **lecture seule** (`list`, `getSettings`), `UrlOpener` pour ouvrir un article. Aucun code Rust ne change.
3. Le filtre (auteurs, mots du titre) se règle dans le **panneau du widget**, par source ; il est partagé par tous les widgets qui affichent ce flux, et l'interface le dit.
4. Texte brut seulement, par interpolation ; titres cliquables en `<button>` (jamais `<a href>` externe) ; erreurs `feeds.errors.*` réutilisées ; données en cache gardées et datées.

---

## 1. Contexte

### 1.1 Faits vérifiés (lecture du dépôt, branche `phase-3-net`, 2026-12-11)
| # | Fait | Source |
|---|---|---|
| V1 | `FeedService` : `cached(ctx, id)`, `fetch(ctx, id, { force })`, `items(ctx, id)` (historique, aucune requête), `setFilter(ctx, id, filter \| null)` ; chacune appelle `assertWidgetPermission(ctx, 'network')` ; cache LRU de 50 instantanés ; `not_found`/`wrong_kind` oublient la source ; `setFilter` vide le cache de la source et invalide les réponses en vol. Le service n'a ni minuteur ni écouteur `online` : c'est au widget | `core/feeds/feed.service.ts` |
| V2 | `FeedSnapshot` : `fetchedAt` (dernier succès réseau, `null` si aucun depuis le démarrage), `fromCache`, `filter`, `items` (0 à 50, texte nettoyé, `url` http(s) déjà revalidée par `parseWebUrl`) ; `FeedError { kind, status, retryAfterMs }` ; `feedErrorKey(e)` → `feeds.errors.<camelCase>` ; `feedErrorParams(e)` → `{ status }` | `core/feeds/feed.types.ts`, `feed-error.ts`, `feed.schemas.ts` |
| V3 | Les 20 clés `feeds.errors.*` existent déjà en FR (dont `blocked`, `throttled`, `notFound` « Ce flux n'est plus autorisé. ») | `core/i18n/fr.json` l. 1005 |
| V4 | `NET_ACCESS_REPOSITORY` (`data/net.tokens.ts`, hors barrel) : `list()` → `NetTarget[]` (`kind`, `label`, `host`…), `getSettings()` → `{ feedIntervalMinutes: 15 \| 30 \| 60 \| 120 }` ; non soumis à `assertWidgetPermission` | `data/net-access.ts`, `data/repositories.ts` |
| V5 | `UrlOpener.open(ctx, url)` : permission `open-url`, revalidation `parseWebUrl` (http(s), sans identifiants, ≤ 2048), puis `openUrl` du plugin opener ; capability `opener:allow-open-url` limitée à `https://*` et `http://*`, refus des guillemets et espaces. Côté Rust, `feed/links.rs` (`check_link_url`) a déjà mis à `null` les liens non http(s), vers une IP non publique, `localhost` ou un nom sans point | `core/system/url-opener.ts`, `capabilities/default.json`, `src/net/url_policy.rs`, `src/feed/links.rs` |
| V6 | Contrat : `defineWidget` (`size`, `config { version, schema, defaults, migrations }`, `permissions`) ; la version de config est portée par le contrat, pas par l'objet ; config invalide → placeholder « config invalide » avec réinitialisation par l'hôte | `core/widgets/widget-definition.ts`, `widget-config.ts`, `widget-host.component.ts` |
| V7 | La page Réglages fait défiler vers le fragment (`route.fragment` → `getElementById`) ; la section « Accès réseau » a l'id `network-access` ; modèle de lien : `routerLink="/settings" fragment="backups"` | `features/settings/settings.page.ts`, `net-access-settings.component.ts`, `core/backup/backup-alert.component.ts` |
| V8 | `TimeDisplay.formatRelative(instant, now)` (« il y a 3 heures », date au-delà de 30 jours) ; `createNowSignal(60000, destroyRef)` ; `durationBetween`, `addDuration`, `parseInstant` dans `core/time` | `core/time/*` |
| V9 | `check-initial-bundle.mjs` interdit `net_target_list` dans le bundle initial, mais aucune commande `feed_*` ; `core/feeds/index.ts` n'exporte ni `REMOVED_TEXT_CHARS` ni les bornes du filtre | `apps/web/scripts/check-initial-bundle.mjs`, `core/feeds/index.ts` |
| V10 | Fakes disponibles : `FakeFeedApi` (+ `fakeFeedSnapshotPayload`), `FakeNetAccessRepository` (ids `net-<n>` par défaut, `seed({ id, … })` permis), `ManualClock` | `core/testing/*`, `core/time/testing/manual-clock.ts` |
| V11 | Aucune infrastructure Playwright dans le dépôt (aucun `playwright.config.*`) | recherche |
| V12 | PrimeIcons n'a pas d'icône `pi-rss` ; `pi-megaphone`, `pi-filter`, `pi-external-link` existent | `node_modules/primeicons/primeicons.css` |

### 1.2 Supposé
| # | Supposition | Vérifiée par |
|---|---|---|
| S1 | `line-clamp-2` (Tailwind 4) est disponible et accepté par `check-design-tokens` | RW2 (lint) |
| S2 | Un `feed_fetch` peut rester en vol jusqu'à ~3 min (attente du régulateur par hôte ≤ 150 s + 30 s) : le widget doit le supporter sans bloquer l'affichage de l'historique | spec http-client §8.1, §8.5 ; M-RW-2 |

---

## 2. Décisions (préfixe W)

| # | Question | Options | Recommandation | Qui |
|---|---|---|---|---|
| **W1** | Sources par instance | a) une seule ; b) **1 à 10**, fusionnées | **b** : Marius peut réunir ses trois flux Hypixel dans une seule carte (la grille 12 × 8 est petite) ou garder une carte par flux. Coût : fusion pure testée et états par source | **Marius** |
| **W2** | Choix des sources | a) cases à cocher parmi les cibles `feed` déjà consenties, lien vers Réglages « Accès réseau » pour en ajouter ; b) ajout d'une URL depuis le widget | **a** : l'ajout exige le dialogue natif, la validation et ses erreurs (§5.3 à §5.8 de http-client), déjà dans Réglages ; les dupliquer doublerait une surface sensible pour un geste rare. ADR-001 §3.8 amendé place déjà l'ajout dans Réglages | architecte |
| **W3** | Où éditer le filtre | a) **panneau du widget**, par source sélectionnée ; b) Réglages « Accès réseau » ; c) les deux | **a** : la spec http-client (R12) le veut « visible et modifiable dans le widget » ; `FeedService.setFilter` y est déjà gardé par la permission `network`. Le panneau dit que le filtre vaut pour tous les widgets du flux. b reste possible plus tard | **Marius** |
| **W4** | Ouverture d'un article | a) `UrlOpener` existant ; b) nouvelle commande Rust `feed_open_item { targetId, itemId }` qui relit l'URL en base et l'ouvre | **a** : le front a déjà la capability opener (raccourcis, météo) : b n'enlèverait rien à la surface d'un XSS et ajouterait commande, permission et tests. Les liens sont filtrés par Rust (V5) puis revalidés deux fois au front | architecte |
| **W5** | Disposition et nombre d'articles | Selon la taille de la carte, sans option de config ; 50 articles au plus après fusion, liste défilante | Compact (`w ≤ 2` ou `h ≤ 2`) : titre sur une ligne + date ; normal : titre sur 2 lignes + ligne de métadonnées (source si plusieurs, auteur, date) ; large (`w ≥ 5` et `h ≥ 4`) : + extrait sur 2 lignes. Le plus simple ; une option « extraits » s'ajoutera par migration de config si Marius la veut | **Marius** (peut changer les seuils) |
| **W6** | Cadence côté front | a) minuteur fixe à l'intervalle ; b) **planificateur par source** (`nextDelayMs`, §5.2) | **b** : un minuteur fixe peut doubler l'âge des données (réponse `fromCache` juste avant l'échéance Rust). Rust reste l'autorité : un appel trop tôt reçoit l'historique | architecte |
| **W7** | « Actualiser » et `fromCache` (revue M7) | a) bouton désactivé 2 min, compte à rebours ; b) **bouton actif sauf requête en cours**, aucun compte à rebours | **b** : le front ne connaît pas l'échéance Rust (recul, blocage d'hôte, autre widget sur la même source). Si toutes les réponses d'un « Actualiser » sont `fromCache`, message `upToDate` ; l'âge (`fetchedAt`) reste toujours affiché. Pour `throttled`, `blocked` et 429/503 (qui portent `retryAfterMs`), on affiche « Nouvel essai vers HH:MM » | architecte |
| **W8** | Retour du réseau (revue M7, L20) | Événement `online` → `fetch(force: true)` pour chaque source sans requête en vol | Le plancher `max(2 min, recul)` est appliqué par Rust : rien à reproduire au front ; une réponse `fromCache` replanifie normalement | architecte |
| **W9** | Lu / non lu | a) **aucun en v1** ; b) marqueur « Nouveau » local : `seenUntil` (instant) dans la config de l'instance, mis à jour par un bouton « Tout marquer comme vu » ; article « nouveau » si `firstSeenAt > seenUntil` ; c) état par article en Rust (migration V10, commandes, tests) | **a** : flux peu bavards (quelques notes par semaine), tri par date et date relative suffisent ; b est faisable sans Rust (une migration de config v1 → v2) si l'usage le demande ; c est disproportionné | **Marius** |
| **W10** | Source absente (L37, cible retirée, ligne invalide, id de sonde) | a) nettoyage automatique de la config ; b) **config intacte**, source marquée « retirée », décochable dans le panneau | **b** : aucune écriture silencieuse ; une cible peut réapparaître après restauration d'une archive | architecte |
| **W11** | Accès du widget à `NetAccessRepository` | Lecture seule : `list()` (cibles `feed`, libellés) et `getSettings()` (intervalle) | Garde par recherche (CA-RW2-6) : aucun appel `request`, `update`, `rename`, `remove`, `setSettings` | architecte |
| **W12** | Parcours Playwright | Aucun (V11) ; parcours couvert par les specs de composant et §12 | Introduire Playwright pour un widget serait hors proportion | architecte |

---

## 3. Configuration et définition (RW1)

```ts
// widgets/rss/rss.config.ts : chargé au démarrage (définition) ; n'importe que valibot.
export const RSS_MAX_SOURCES = 10;
const TARGET_ID = /^[0-9a-f-]{36}$/;   // même forme que le CHECK de net_targets.id (migration V9)
export const rssConfigSchema = v.object({
  targetIds: v.pipe(
    v.array(v.pipe(v.string(), v.regex(TARGET_ID))),
    v.maxLength(RSS_MAX_SOURCES),
    v.check((ids) => new Set(ids).size === ids.length, 'duplicate target id'),
  ),
});
export type RssConfig = v.InferOutput<typeof rssConfigSchema>;
export const RSS_CONFIG_VERSION = 1;
export const rssDefaults = (): RssConfig => ({ targetIds: [] });

// widgets/rss/rss.definition.ts
export const rssWidget = defineWidget<RssConfig>({
  type: 'rss', titleKey: 'widgets.rss.title', descriptionKey: 'widgets.rss.description',
  icon: 'pi pi-megaphone',
  loadComponent: () => import('./rss.component').then((m) => m.RssComponent),
  size: { min: { w: 2, h: 2 }, default: { w: 4, h: 4 }, max: { w: 8, h: 8 } },
  config: { version: RSS_CONFIG_VERSION, schema: rssConfigSchema, defaults: rssDefaults, migrations: {} },
  permissions: ['network', 'open-url'],
});
```
- `v.object` (ADR-001 §3.4, amendement du coordinateur du 2026-12-11, aligné sur la spec Statut F9) : une clé inconnue (config importée ou modifiée à la main) est retirée, jamais conservée ; une valeur invalide rend la config invalide et l'hôte propose la réinitialisation (V6). Pas de `maxInstances`.
- L'ordre de `targetIds` suit l'ordre de `list()` au moment de l'enregistrement ; il ne sert qu'à départager deux articles de même date.
- Enregistrement : `widgets/widgets.providers.ts` (+ `provideWidget(rssWidget)`, ordre alphabétique).

---

## 4. Fichiers

```
créer    widgets/rss/rss.config.ts (+ .spec.ts)               RW1
créer    widgets/rss/rss-merge.ts (+ .spec.ts)                RW1  fusion, tri, dédoublonnage, linkHost (§5.1)
créer    widgets/rss/rss-schedule.ts (+ .spec.ts)             RW1  nextDelayMs (§5.2)
créer    widgets/rss/rss-messages.ts (+ .spec.ts)             RW1  erreur → clé, paramètres (§5.3)
créer    widgets/rss/rss-filter-form.ts (+ .spec.ts)          RW1  lignes ↔ FeedFilter (§5.4)
modifier core/feeds/index.ts                                  RW1  exporter REMOVED_TEXT_CHARS, FEED_FILTER_MAX_ENTRIES, FEED_FILTER_ENTRY_MAX
créer    widgets/rss/rss.definition.ts                        RW2
créer    widgets/rss/rss.component.ts (+ .html, + .spec.ts)   RW2
modifier widgets/widgets.providers.ts, core/i18n/fr.json      RW2 (clés §8 sauf panneau), RW3 (panneau)
modifier apps/web/scripts/check-initial-bundle.mjs            RW2  FORBIDDEN += 'feed_fetch' (commentaire mis à jour)
créer    widgets/rss/rss-panel.component.ts (+ .html, + .spec.ts)   RW3  sources + filtre (§7)
modifier features/settings/net-access-settings.component.ts (+ .spec.ts)   RW3  aide R17 (§7.3)
```
Tous les chemins sont sous `apps/web/src/app/` sauf le script. Aucun fichier sous `apps/desktop/`.

---

## 5. Logique pure (RW1)

### 5.1 Fusion (`rss-merge.ts`)
```ts
export interface RssSourceItems {
  readonly targetId: string;
  readonly label: string;            // NetTarget.label, sinon snapshot.title, sinon texte de widgets.rss.unnamedSource (résolu par l'appelant)
  readonly order: number;            // index dans config.targetIds
  readonly items: readonly FeedItem[];
}
export interface RssRow {
  readonly key: string;              // `${targetId}:${item.id}` (track)
  readonly targetId: string;
  readonly sourceLabel: string;
  readonly item: FeedItem;
  readonly dateIso: InstantIso;      // publishedAt ?? firstSeenAt
  readonly dateIsPublished: boolean; // false → « vu il y a … »
}
export const RSS_MAX_ROWS = 50;
export function mergeItems(sources: readonly RssSourceItems[], max = RSS_MAX_ROWS): readonly RssRow[];
/** Hôte affiché en infobulle (`new URL(url).host`) ; `null` si l'URL ne s'analyse pas. */
export function linkHost(url: string): string | null;
```
- Tri décroissant sur `publishedAt ?? firstSeenAt`, puis `firstSeenAt` décroissant, puis `order` croissant, puis `item.id`. Clés de tri calculées **une fois** par article par `parseInstant(iso).epochMilliseconds` (core/time), jamais par comparaison de chaînes ni calcul manuel.
- Dédoublonnage après tri (le premier gagne) : même `item.id` (hachage du guid, identique d'un flux à l'autre pour un même fil XenForo) **ou** même `url` non nulle.
- Coupe à `max`.

### 5.2 Planification (`rss-schedule.ts`)
```ts
export type FetchOutcome =
  | { readonly kind: 'fresh' }                                     // fromCache: false
  | { readonly kind: 'cached'; readonly fetchedAt: InstantIso | null }
  | { readonly kind: 'failed'; readonly retryAfterMs: number | null };
export const RSS_SLACK_MS = 5_000, RSS_MIN_DELAY_MS = 60_000, RSS_HOLD_MS = 5 * 60_000, RSS_MAX_DELAY_MS = 6 * 3_600_000;
export function nextDelayMs(outcome: FetchOutcome, now: InstantIso, intervalMinutes: number): number;
```
- `fresh` → intervalle + 5 s.
- `cached` avec `fetchedAt` : reste = intervalle − `durationBetween(fetchedAt, now)` ; reste > 0 → `max(60 s, min(reste, intervalle) + 5 s)` ; sinon (Rust retient la requête : recul, blocage d'hôte) → 5 min.
- `cached` sans `fetchedAt` → 5 min.
- `failed` avec `retryAfterMs` → `clamp(retryAfterMs + 5 s, 60 s, 6 h)` ; sans → 5 min (premier palier du recul Rust).
- Horloge reculée (`fetchedAt` dans le futur) : reste borné à l'intervalle.

### 5.3 Messages (`rss-messages.ts`)
```ts
export type SourceIssue =
  | { readonly kind: 'missing' }                                       // not_found, wrong_kind, absent de list()
  | { readonly kind: 'error'; readonly key: string; readonly params: Readonly<Record<string, number>>;
      readonly retryAt: InstantIso | null; readonly checkSource: boolean; readonly stopRetrying: boolean };
export function sourceIssue(error: FeedError, hasItems: boolean, now: InstantIso): SourceIssue;
```
| `kind` | `key` avec articles | `key` sans article | `retryAt` | `checkSource` | `stopRetrying` |
|---|---|---|---|---|---|
| `network`, `dns`, `timeout` | `widgets.rss.offline` | `feeds.errors.<kind>` | — | non | non |
| `throttled`, `blocked`, `upstream_status` | `feedErrorKey` (+ `feedErrorParams`) | idem | `addDuration(now, retryAfterMs)` si présent | non | non |
| `too_large`, `not_a_feed`, `invalid_response`, `too_many_redirects`, `insecure_redirect`, `forbidden_address` | `feedErrorKey` | idem | — | **oui** | non |
| `unavailable` | `feeds.errors.unavailable` | idem | — | non | **oui** |
| `busy`, `storage`, `client_unavailable`, `invalid_input`, `unknown` | `feedErrorKey` | idem | — | non | non |
| `not_found`, `wrong_kind` | → `{ kind: 'missing' }` | | | | **oui** |

`blocked` ajoute la phrase `widgets.rss.blockedHint`. Le texte d'origine d'une erreur n'est jamais affiché.

### 5.4 Formulaire du filtre (`rss-filter-form.ts`)
```ts
export type FilterLinesError = 'too_many' | 'too_long' | 'invalid_char';
export function parseFilterLines(text: string):
  { readonly ok: true; readonly entries: readonly string[] } | { readonly ok: false; readonly error: FilterLinesError };
export function buildFilter(authors: readonly string[], titleContains: readonly string[]): FeedFilter | null; // deux listes vides → null
export function filterToLines(entries: readonly string[]): string;   // join('\n')
```
Découpe sur `\r?\n`, `trim`, lignes vides ignorées, doublons insensibles à la casse retirés (le premier gagne) ; puis > 10 → `too_many` ; > 100 points de code (`[...s].length`) → `too_long` ; `REMOVED_TEXT_CHARS` → `invalid_char`. Rust reste l'autorité (`invalid_input` possible).

---

## 6. Composant `RssComponent` (`app-rss-widget`, RW2)

Standalone, OnPush, signals, `templateUrl`. Injecte : `injectWidgetContext<RssConfig>()`, `FeedService`, `NET_ACCESS_REPOSITORY` (W11, champ nommé `netAccess`), `UrlOpener`, `CLOCK`, `TimeDisplay`, `TranslocoService`, `DOCUMENT`, `DestroyRef`, `Injector`, `ElementRef`. `host` : `class: 'flex h-full min-h-0 flex-col gap-2 focus:outline-none'`, `tabindex: '-1'`, `(window:online)`, `(window:focus)`, `(document:visibilitychange)`.

### 6.1 État
```ts
type SourceState =
  | { readonly kind: 'loading'; readonly snapshot: FeedSnapshot | null }   // snapshot = historique déjà lu
  | { readonly kind: 'ok'; readonly snapshot: FeedSnapshot; readonly issue: SourceIssue | null }
  | { readonly kind: 'error'; readonly issue: SourceIssue }                // aucun article connu
  | { readonly kind: 'missing' };
```
Signaux : `sources` (`Map<targetId, SourceState>`), `targets` (`NetTarget[]` de `list()`, cibles `feed` seulement), `intervalMinutes` (défaut 30), `refreshing` (au moins une requête en vol), `upToDate`, `panelOpen`, `linkError`, `now` (`createNowSignal(60000, destroyRef)`). Calculés : `rows` (`mergeItems` sur les sources `ok` et `loading` avec historique), `view`, `compact`, `wide`, `oldestFetchedAt`, `filteredSources`.

`view` : `no-source` (`targetIds` vide) ; `all-missing` ; `loading` (aucune ligne, au moins une source `loading`) ; `error` (aucune ligne, toutes les sources présentes en `error`) ; sinon `data` (lignes, éventuellement vides).

### 6.2 Cycle de chargement
1. Effet sur `config().targetIds` (comparé par contenu) : séquence + 1, minuteurs annulés ; `list()` et `getSettings()` (échec de `getSettings` → 30 ; échec de `list` → libellés de repli, pas de « missing » déduit) ; id absent de `list()` réussi → `missing`, sans appel.
2. Par source : `cached()` s'il existe → `ok` ; sinon `items()` (aucune requête réseau) → `loading` avec cet historique ; puis `fetch(force: false)`. Une source reste `loading` tant que `fetch` n'a pas répondu, mais son historique s'affiche aussitôt s'il contient au moins un article (S2).
3. Réponse : `fresh`/`cached` → `ok` (sans `issue`) ; échec → `sourceIssue` ; `ok` gardé avec `issue` si un instantané existe (`cached()`), sinon `error` ; `missing` si `not_found`/`wrong_kind`. Si `unavailable` (restauration armée) et aucun instantané : un `items()` est tenté pour afficher l'historique.
4. Replanification par source (`setTimeout`, `nextDelayMs`, intervalle courant) sauf `stopRetrying`. On mémorise `dueAt` (`addDuration(now, délai)`).
5. Réponse ignorée si la séquence a changé, si une réponse plus récente de la même source a été traitée, ou après destruction.

| Déclencheur | Appel |
|---|---|
| Minuteur d'une source | `fetch(force: false)` |
| `online` (W8) | `fetch(force: true)` pour chaque source non `missing`, sans requête en vol |
| `visibilitychange` (visible) ou `focus` | relire `getSettings()` ; puis `fetch(force: false)` pour chaque source dont `dueAt` est passé (sortie de veille) |
| « Actualiser » / « Réessayer » (désactivés pendant `refreshing`) | `fetch(force: true)` pour chaque source non `missing` ; si **toutes** les réponses sont `fromCache: true` → `upToDate` (W7), effacé au prochain « Actualiser » ou à la prochaine réponse `fresh` |
| Filtre enregistré (§7.2) | `items()` de la source (le service a vidé son cache) |

Destruction : minuteurs annulés, plus aucun appel.

### 6.3 Rendu (classes de `docs/DESIGN.md` uniquement, aucun `innerHTML`)
- **Barre** (tous états sauf `no-source`) : texte `text-xs text-fg-muted truncate flex-1` : `refreshing` → `widgets.rss.refreshing` ; sinon `upToDate` → `widgets.rss.upToDate` ; sinon `oldestFetchedAt` → `widgets.rss.updated { age }` (`formatRelative`) ; sinon `widgets.rss.notYetUpdated`. Seuls les messages `refreshing` et `upToDate` sont dans une zone `role="status"` ; l'âge, qui change chaque minute, est un `<span>` hors de cette zone (aucune annonce à la minute). Puis, si une source sélectionnée a un filtre, `<i class="pi pi-filter" aria-hidden="true">` + `sr-only` `widgets.rss.filterActive`, avec `[attr.title]` résumant les filtres (R12) ; boutons `btn btn-invisible btn-icon btn-compact` Actualiser (`pi pi-refresh`, `pi-spin` en vol, `aria-label` `refresh`) et Réglages (`pi pi-cog`, `aria-label` `settings`, `aria-expanded`, `data-focus-key="settings"`).
- **`no-source`** : `empty-state` (`pi pi-megaphone`, `empty`, bouton `chooseSources` qui ouvre le panneau, `data-focus-key="choose"`).
- **`all-missing`** : `empty-state` `missingAll` + bouton `chooseSources`.
- **`loading`** : `loading` en `text-fg-muted`, `role="status"`.
- **`error`** : `empty-state` `role="alert"` : message de la source (`sourceIssue`) si une seule source, sinon `errorsMany` ; `retryAt` éventuel ; lien `checkSource` (§6.4) si demandé ; bouton `retry`.
- **`data`** :
  - Bandeau `flash flash-attention text-xs` (`role="status"`) si une source a une `issue` : une ligne par source, `sourceError { source, message }` (+ `retryAt { time }` par `formatInstant(retryAt, 'time')`, + `blockedHint`, + lien `checkSource`) ; sources `missing` résumées par `missingOne` / `missingMany { count }` + bouton `btn btn-invisible btn-compact` `chooseSources`.
  - Lignes vides : `emptyFiltered` + bouton `editFilter` (ouvre le panneau) si au moins une source `ok` a un `filter` non nul ; sinon `emptyNoItems`.
  - Liste `<ul class="m-0 min-h-0 flex-1 list-none overflow-y-auto p-0" [attr.aria-label]="articlesLabel">`, `@for (row of rows(); track row.key)`, `<li class="box-row">` :
    - titre : si `item.url` → `<button type="button" class="btn btn-invisible w-full text-left …">` (hauteur ≥ 24 px, focus visible) contenant le titre (`untitled` si `null`), `line-clamp-2` (normal, large) ou `truncate` (compact), suivi de `sr-only` `opensBrowser`, avec `[attr.title]` = `linkHost(url)` ; sinon le titre en `<span>` (non focusable) ;
    - métadonnées (`text-xs text-fg-muted` ; en compact, seule la date reste) : source (si plusieurs sources), `byAuthor { author }` (si non nul), `<time [attr.datetime]="row.dateIso" [attr.title]="formatInstant(…, 'date-time')">` contenant `formatRelative` ou `seenAgo { age }` si `!dateIsPublished` ; séparateur « · » `aria-hidden` ;
    - extrait (si `wide` et non nul) : `<p class="line-clamp-2 text-xs text-fg-muted">`.
  - `linkError` → `flash flash-danger` `role="alert"` `widgets.rss.linkError`.
- **Clic** : `urlOpener.open(ctx, row.item.url)` ; échec (URL refusée, hors Tauri, plugin) → `linkError`.

### 6.4 Lien vers Réglages
`<a routerLink="/settings" fragment="network-access">` (V7), texte `checkSource` ou `manageSources`. Lien interne seulement ; aucun `<a href>` vers l'extérieur dans le widget.

---

## 7. Panneau (`RssPanelComponent`, `app-rss-panel`, RW3)

Remplace le corps (DESIGN §3) ; `role="group"` + `aria-label` `settings`. Premier élément : bouton invisible compact `back` (`pi pi-arrow-left`). Échap ferme (sauf dans l'éditeur de filtre, où Échap annule l'éditeur seul) ; le focus revient au bouton d'origine (`data-focus-key`), comme la météo. Entrées : `targets`, `snapshots` (filtre courant par source) ; sorties : `closed`, `filterSaved(targetId)`. Contexte par `injectWidgetContext<RssConfig>()`.

### 7.1 Sources
- `<fieldset>` légende `sourcesLegend`, aide `sourcesHint`. Une case par cible `kind === 'feed'` de `list()` (ordre de `list()`) : libellé + hôte en `text-xs text-fg-muted font-mono`. Les ids de la config absents de `list()` apparaissent cochés, libellé `removedSource`, décochables.
- Changement → `ctx.updateConfig({ targetIds })` aussitôt (ids cochés dans l'ordre de `list()`, puis les retirés encore cochés) ; état `saving` / `saved` en 12 px `text-fg-muted` (`role="status"`) ; échec → `saveError`, cases revenues à la config.
- 10 cochées → les autres désactivées, aide `maxSources`.
- Aucune cible `feed` → `noFeeds`. Toujours en bas : lien `manageSources` (§6.4).

### 7.2 Filtre (par source cochée et présente)
- Résumé : `filter.none`, ou `filter.summaryAuthors { list }` / `filter.summaryTitle { list }` (listes jointes par « , »), + bouton `btn btn-compact` `filter.edit { source }`. Filtre courant : instantané reçu, sinon `items()` à l'ouverture de l'éditeur (échec → `filter.loadError`, éditeur non ouvert). Un seul éditeur ouvert à la fois.
- Éditeur : deux `<textarea class="field" rows="3">` avec `<label>` visibles `filter.authors` et `filter.titleContains`, `placeholder` `filter.example` sur le premier, aide `filter.hint` reliée par `aria-describedby` ; textes `filter.shared` et `filter.history` (L29) ; boutons `filter.save` (`btn btn-primary`) et `filter.cancel`.
- Enregistrer : `parseFilterLines` sur chaque champ (erreur → message `filter.errors.<camel>` sous le champ, `aria-invalid`) ; `buildFilter` ; `FeedService.setFilter(ctx, id, filter)` (double clic ignoré) ; succès → éditeur fermé, résumé mis à jour avec la valeur **renvoyée par Rust**, `filterSaved.emit(id)` ; échec → `feedErrorKey` dans un `flash flash-danger`.
- Cas Alpha : Marius coche `skyblock-alpha`, ouvre son filtre, saisit « Hypixel Team » dans « Auteurs autorisés », enregistre. Les fils de joueurs déjà en historique sont masqués à la lecture (http-client §9.6).

### 7.3 Aide dans Réglages (R17 de http-client)
Dans le formulaire de modification d'une cible `feed`, sous le champ « Adresse » : `<p class="text-xs text-fg-muted">` `netAccess.feedUrlHint`. Rien d'autre ne change dans la page.

---

## 8. i18n (`core/i18n/fr.json`)

Sous `widgets.rss` : `title` « Flux RSS » ; `description` « Derniers articles des flux autorisés dans Réglages › Accès réseau. » ; `empty` « Choisissez les flux à afficher. » ; `chooseSources` « Choisir des flux » ; `settings` « Réglages du widget Flux RSS » ; `back` « Retour » ; `refresh` « Actualiser les flux » ; `retry` « Réessayer » ; `loading` « Chargement des articles… » ; `refreshing` « Actualisation… » ; `updated` « Actualisé {{ age }} » ; `notYetUpdated` « Articles gardés, pas encore actualisés depuis le démarrage » ; `upToDate` « Déjà actualisé récemment : Homebase attend avant de redemander au site. » ; `articlesLabel` « Articles » ; `untitled` « Sans titre » ; `opensBrowser` « (s'ouvre dans le navigateur) » ; `byAuthor` « par {{ author }} » ; `seenAgo` « vu {{ age }} » ; `unnamedSource` « Flux » ; `emptyNoItems` « Aucun article pour l'instant. » ; `emptyFiltered` « Aucun article ne correspond au filtre. » ; `editFilter` « Modifier le filtre » ; `filterActive` « Filtre actif » ; `offline` « Hors ligne : derniers articles connus. » ; `sourceError` « {{ source }} : {{ message }} » ; `retryAt` « Nouvel essai vers {{ time }}. » ; `blockedHint` « Homebase ne contourne pas ce blocage. » ; `checkSource` « Vérifier l'adresse du flux dans Réglages › Accès réseau » ; `errorsMany` « Aucun flux n'a pu être chargé. » ; `missingOne` « Une source de ce widget a été retirée des accès réseau. » ; `missingMany` « {{ count }} sources de ce widget ont été retirées des accès réseau. » ; `missingAll` « Les flux de ce widget ont été retirés des accès réseau. » ; `linkError` « Impossible d'ouvrir le lien. ».

Panneau (RW3) : `sourcesLegend` « Flux affichés » ; `sourcesHint` « 10 flux au plus, fusionnés du plus récent au plus ancien. » ; `maxSources` « 10 flux au plus : décochez-en un pour en choisir un autre. » ; `noFeeds` « Aucun flux autorisé pour l'instant. » ; `manageSources` « Ajouter ou modifier des flux dans Réglages › Accès réseau » ; `removedSource` « Source retirée » ; `saving` « Enregistrement… » ; `saved` « Enregistré » ; `saveError` « Impossible d'enregistrer le choix des flux. » ; `filter.none` « Aucun filtre » ; `filter.summaryAuthors` « Auteurs : {{ list }} » ; `filter.summaryTitle` « Titre contenant : {{ list }} » ; `filter.edit` « Modifier le filtre de {{ source }} » ; `filter.authors` « Auteurs autorisés » ; `filter.titleContains` « Le titre contient » ; `filter.hint` « Un par ligne, 10 au plus, 100 caractères chacun. Vide : tout afficher. » ; `filter.example` « Hypixel Team » ; `filter.shared` « Ce filtre s'applique à ce flux dans tous les widgets. » ; `filter.history` « Les articles déjà écartés ne reviennent que s'ils figurent encore dans le flux. » ; `filter.save` « Enregistrer le filtre » ; `filter.cancel` « Annuler » ; `filter.loadError` « Impossible de lire le filtre actuel. » ; `filter.errors.tooMany` « 10 lignes au plus. » ; `filter.errors.tooLong` « 100 caractères au plus par ligne. » ; `filter.errors.invalidChar` « Caractère invisible ou de contrôle refusé. ».

Sous `netAccess` (RW3) : `feedUrlHint` « Les articles gardés et le filtre sont conservés. Pour repartir de zéro, retirez ce flux puis ajoutez-en un nouveau. ».

Réutilisées : `feeds.errors.*` (V3), `time.justNow`.

---

## 9. Cas limites

| # | Cas | Comportement |
|---|---|---|
| RL1 | Premier lancement, historique vide, troisième flux hypixel.net attendu 120 s par le régulateur | Source `loading` jusqu'à la réponse ; les deux autres s'affichent dès leur réponse (S2) |
| RL2 | Démarrage hors ligne | Historique (`items`) affiché, bandeau `offline`, âge `notYetUpdated` ; `online` → `fetch(force)` |
| RL3 | Wi-Fi qui clignote (plusieurs `online`) | Une requête en vol par source au plus ; Rust répond `fromCache` sous 2 min |
| RL4 | « Actualiser » deux fois en 1 min | Seconde fois : `upToDate` ; bouton actif |
| RL5 | 429 `Retry-After: 120`, défi Cloudflare | « Nouvel essai vers HH:MM » ; défi : + `blockedHint` ; relance à `retryAfterMs + 5 s` |
| RL6 | Cible retirée dans Réglages, config importée citant un id inconnu, id d'une sonde | `missing` ; config intacte (W10) ; décochable dans le panneau |
| RL7 | Restauration armée | `fetch` → `unavailable` ; historique par `items()` + bandeau ; plus de replanification |
| RL8 | Hors Tauri (`npm run web:start`) | `list`, `items`, `fetch` → `unavailable` ; état `error` avec `feeds.errors.unavailable` |
| RL9 | Même article dans deux flux | Une seule ligne (dédoublonnage §5.1) |
| RL10 | Deux widgets sur la même source | Même filtre, même historique (L16) ; modifier le filtre dans l'un change l'autre à sa prochaine lecture |
| RL11 | Filtre resserré à vide | `emptyFiltered` + `editFilter` |
| RL12 | Article sans titre, sans lien, sans date de publication, sans auteur | `untitled` ; titre non cliquable ; `seenAgo` sur `firstSeenAt` ; auteur omis |
| RL13 | Titre `<img src=x onerror=alert(1)>`, entités doublement échappées | Texte affiché tel quel, aucun élément créé |
| RL14 | Changement d'heure, fuseau modifié | Sans effet : instants UTC, `formatRelative`/`formatInstant` dans le fuseau utilisateur |
| RL15 | Horloge reculée, sortie de veille | Délais bornés (§5.2) ; au retour, sources échues relancées |
| RL16 | Intervalle changé dans Réglages | Pris au prochain `focus`/visibilité ou à la recréation du widget ; Rust applique la nouvelle valeur de toute façon |
| RL17 | Widget supprimé | Rien n'est effacé côté Rust (C8) |
| RL18 | Config avec 11 ids ou un doublon ; config avec une clé inconnue | 11 ids ou doublon : config invalide → placeholder de l'hôte avec réinitialisation ; clé inconnue : retirée, config valide |
| RL19 | Conflits de synchronisation | Sans objet (mono-poste) |

---

## 10. Sécurité
- Texte externe **uniquement par interpolation** (y compris `[attr.title]`, attribut texte) ; aucun `innerHTML`/`bypassSecurityTrust*` (gardes `check-no-raw-html` et ESLint existantes) ; aucune image ni ressource distante (CSP inchangée).
- Aucun `<a href>` externe : une navigation de la WebView vers un site chargerait une page distante dans la fenêtre de l'app. Ouverture par `UrlOpener` seulement (W4) : lien filtré par Rust (`check_link_url`), revalidé par le schéma (`parseWebUrl`) puis par `UrlOpener`, ouvert par le plugin opener (portée http(s)). Seul ce chemin transmet une URL, et c'est une URL reçue de Rust, jamais saisie.
- Les commandes de flux ne reçoivent que des identifiants ; la config du widget (exportée en JSON) ne contient que des identifiants : ni URL ni secret.
- `NetAccessRepository` en lecture seule depuis le widget (W11) ; aucun ajout ni modification de cible hors Réglages (dialogue natif).
- Filtre validé au front (miroir) et par Rust (autorité) ; surface résiduelle d'un XSS inchangée (R7 de http-client : modifier un filtre).

---

## 11. Lots (depuis `F:/Marius/Projects/homebase`, lettre de lecteur en **majuscule**)

### RW1 : logique pure et config
Fichiers RW1 de §4. Tests :
- `rss.config.spec.ts` : défaut valide ; 10 ids acceptés, 11 refusés ; doublon refusé ; id de 35 caractères, majuscules ou `net-1` refusés ; clé inconnue retirée (sortie sans la clé) ; `targetIds` absent refusé.
- `rss-merge.spec.ts` : tri (dates de publication, repli sur `firstSeenAt`, égalités départagées par `firstSeenAt`, `order`, `id`) ; dédoublonnage par `id` et par `url` entre deux sources ; `url` nulles jamais fusionnées entre elles ; coupe à 50 ; `linkHost`.
- `rss-schedule.spec.ts` : intervalle 30 → `fresh` = 30 min 5 s ; `cached` âgé de 10 min → 20 min 5 s ; âgé de 29 min 30 s → 60 s ; âgé de 31 min → 5 min ; `fetchedAt` null → 5 min ; `fetchedAt` dans le futur → ≤ intervalle + 5 s ; `retryAfterMs` 120 000 → 125 s ; 10 000 → 60 s ; 10 h → 6 h ; sans → 5 min.
- `rss-messages.spec.ts` : chaque ligne du tableau §5.3 ; toutes les clés produites existent dans `fr.json` (JSON chargé dans le test) ; `retryAt` = `now + retryAfterMs`.
- `rss-filter-form.spec.ts` : `" Hypixel Team \n\nhypixel team"` → `["Hypixel Team"]` ; 11 lignes → `too_many` ; 101 points de code (dont un emoji compté 1) → `too_long` ; `\u202E` → `invalid_char` ; deux listes vides → `null`.

Critères :
- **CA-RW1-1** `npm run format:check`, `npm run lint`, `npm run test` verts.
- **CA-RW1-2** `rss.config.ts` n'importe que `valibot` (`rg -n "^import" apps/web/src/app/widgets/rss/rss.config.ts`).
- **CA-RW1-3** `rg -n "new Date|Date\.now|localeCompare" apps/web/src/app/widgets/rss --glob '!*.spec.ts'` vide (dates par `core/time` seulement).

### RW2 : composant, rafraîchissement, liens
Fichiers RW2 de §4 ; clés i18n hors panneau. Le bouton Réglages ouvre un panneau provisoire réduit au bouton « Retour » (complété en RW3). Tests `rss.component.spec.ts` (`WIDGET_CONTEXT` factice, `provideAppI18n()`, `ManualClock`, `FakeFeedApi` derrière le vrai `FeedService`, `FakeNetAccessRepository` avec ids UUID, `UrlOpener` factice, `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })`) :
1. Aucune source → `empty` ; aucun appel.
2. Une source : `items` puis `fetch(force: false)` ; titres, auteur, date relative, `<time datetime>`.
3. Historique vide et `fetch` en attente → `loading`, pas `emptyNoItems` (RL1).
4. Deux sources fusionnées et triées, libellé de source visible ; une seule source → libellé absent.
5. Échec réseau avec articles → bandeau `offline` préfixé ; sans article → `error` + Réessayer → `fetch(force: true)`.
6. `throttled { retryAfterMs: 120000 }` → `retryAt` affiché ; appel suivant à +125 s.
7. `getSettings` → 15 : `fresh` → appel suivant à 15 min 5 s ; `getSettings` en échec → 30.
8. « Actualiser » : toutes réponses `fromCache` → `upToDate` ; bouton désactivé seulement pendant la requête.
9. `online` → `fetch(force: true)` par source, aucune pour une source en vol.
10. `not_found` → `missingOne`, articles de la source retirés, plus d'appel ; id absent de `list()` → aucun `fetch`.
11. `unavailable` → `items` + bandeau, plus de minuteur.
12. Clic titre → `UrlOpener.open(ctx, url)` ; `url: null` → aucun bouton ; rejet → `linkError`.
13. Titre `<img src=x onerror=alert(1)>` → texte, aucun `img` dans le DOM.
14. 2 × 2 : ni auteur ni extrait ; 4 × 4 : métadonnées sans extrait ; 5 × 4 : extrait.
15. `targetIds` changé pendant une requête → réponse ignorée ; destruction → plus d'appel après avance des minuteurs.
16. Filtre non nul et aucune ligne → `emptyFiltered` ; icône `pi-filter` + `filterActive`.
17. Retour de focus : fermeture du panneau → bouton Réglages.

Critères :
- **CA-RW2-1** Commandes de RW1 vertes ; `npm run web:build` puis `npm run web:check-bundle` (= `node apps/web/scripts/check-initial-bundle.mjs`) verts, avec `feed_fetch` ajouté à `FORBIDDEN`.
- **CA-RW2-2** Bundle initial ≤ 480,54 kB + 2 kB (taille avant/après dans le rapport) ; sinon s'arrêter et rapporter.
- **CA-RW2-3** `rg -n "@tauri-apps|innerHTML|bypassSecurityTrust|href=" apps/web/src/app/widgets/rss --glob '!*.spec.ts'` vide (le lien interne utilise `routerLink`).
- **CA-RW2-4** `rg -n "core/feeds" apps/web/src/app/widgets/rss/rss.config.ts apps/web/src/app/widgets/rss/rss.definition.ts` vide ou `import type` seulement.
- **CA-RW2-5** `git diff --stat -- apps/desktop apps/web/src/app/data apps/web/src/app/core/feeds/feed.service.ts` vide.
- **CA-RW2-6** `rg -n "netAccess\.(request|update|rename|remove|setSettings)\(" apps/web/src/app/widgets/rss --glob '!*.spec.ts'` vide.
- **CA-RW2-7** Aucun `any` ; classes sémantiques seulement (`check-design-tokens`).

### RW3 : panneau (sources, filtre) et aide Réglages
Fichiers RW3 de §4 ; clés i18n du panneau et `netAccess.feedUrlHint`. Tests `rss-panel.component.spec.ts` : cibles `feed` seules listées (sondes exclues) ; cocher → `updateConfig` dans l'ordre de `list()` ; 10 cochées → autres désactivées ; id retiré affiché coché et décochable ; `updateConfig` rejeté → `saveError`, cases rétablies ; éditeur : valeurs courantes préremplies (une par ligne) ; « Hypixel Team » → `setFilter(ctx, id, { authors: ['Hypixel Team'], titleContains: [] })` puis `filterSaved` ; deux champs vides → `setFilter(…, null)` ; `too_many` sous le champ, aucun appel ; rejet `invalid_input` → message ; double clic → un appel ; Échap dans l'éditeur ferme l'éditeur seul, Échap hors éditeur ferme le panneau ; lien `manageSources` vers `/settings#network-access`. `net-access-settings.component.spec.ts` : `feedUrlHint` visible en modification d'un flux, absent pour une sonde et à l'ajout.

Critères :
- **CA-RW3-1** Commandes de RW2 vertes.
- **CA-RW3-2** `RssComponent` recharge `items()` de la source après `filterSaved` (test).
- **CA-RW3-3** Les critères CA-RW2-3, -5, -6 restent vrais ; le diff de `features/settings` se limite à l'aide.

Rapport attendu à chaque lot : fichiers, résultats des commandes, S1/S2 confirmées ou non, écarts. Revue `reviewer` à la fin de RW3.

---

## 12. Vérifications manuelles (Marius, `npm run dev`)
- **M-RW-1** Ajouter « Flux RSS » : état vide ; « Choisir des flux » : les trois flux Hypixel listés, aucune sonde ; cocher les trois : articles fusionnés, libellé de source visible.
- **M-RW-2** Au premier lancement, les flux arrivent à 0, ~60 et ~120 s sans écran vide (RL1).
- **M-RW-3** Filtre de `skyblock-alpha` : « Hypixel Team » dans « Auteurs autorisés » : seuls les articles officiels restent ; l'icône filtre apparaît dans la barre ; relancer l'app : toujours filtré.
- **M-RW-4** Cliquer un titre : l'article s'ouvre dans le navigateur par défaut, Homebase reste sur le tableau.
- **M-RW-5** « Actualiser » deux fois de suite : la seconde affiche « Déjà actualisé récemment… ».
- **M-RW-6** Couper le Wi-Fi puis « Actualiser » : articles gardés, « Hors ligne » ; rétablir : actualisation sans clic (au plus quelques minutes, plancher Rust de 2 min).
- **M-RW-7** Retirer un flux dans Réglages : le widget l'annonce retiré ; le décocher dans le panneau.
- **M-RW-8** Tailles 2 × 2, 4 × 4, 6 × 6 ; thèmes clair et sombre ; navigation au clavier (Tab sur les titres, focus visible, Échap dans le panneau) ; Narrateur : liste « Articles », titre puis « s'ouvre dans le navigateur ».
- **M-RW-9** Réglages, modifier l'adresse d'un flux : l'aide `feedUrlHint` est visible.

---

## 13. Décisions pour Marius
| # | Recommandation | Si Marius choisit autrement |
|---|---|---|
| W1 | 1 à 10 flux par widget, fusionnés | Une source : `targetId: string \| null`, fusion et libellés retirés (RW1 plus court) |
| W3 | Filtre dans le panneau du widget | Réglages : section filtre par ligne de flux dans `net-access-settings` (import de `core/feeds` permis, §13 de http-client) |
| W5 | Extraits à partir de 5 × 4, sans option | Option `showExcerpt` (config v2 + migration) |
| W9 | Pas de lu/non lu en v1 | b : `seenUntil` en config v2, bouton « Tout marquer comme vu », badge « Nouveau » doublé d'un texte `sr-only` |

---

## 14. Risques
- **RR1** Une requête peut rester en vol ~3 min (S2) : bouton Actualiser désactivé pendant ce temps ; l'historique reste affiché.
- **RR2** Un filtre partagé modifié depuis un widget change l'affichage d'un autre : dit dans le panneau (`filter.shared`).
- **RR3** Un seul article mal formé fait refuser tout l'instantané (`invalid_response`, schéma strict de `core/feeds`) : bandeau sur la source, dernier instantané gardé en mémoire. Accepté (défense en profondeur).
- **RR4** 50 boutons de titre = 50 arrêts de tabulation dans une carte : accepté (liste native, lisible au lecteur d'écran) ; un parcours par flèches pourra venir plus tard.
- **RR5** Le lien d'un article reste choisi par l'auteur du flux (R10 de http-client) ; l'hôte est visible en infobulle.

---

## 15. Amendements proposés (appliqués par le coordinateur le 2026-12-12)
- **`docs/ROADMAP.md`, phase 3** : cocher la partie RSS de « (O) Mini-specs… » en citant `docs/specs/rss-widget.md` ; remplacer « (S) Widget RSS » par trois lignes `(S) Lot RW1 : logique pure et config du widget RSS`, `(S) Lot RW2 : composant RSS (états, rafraîchissement, liens)`, `(S) Lot RW3 : panneau RSS (sources, filtre) et aide Réglages`.
- **`docs/PLAN.md` §5 « RSS »** : ajouter « Widget : 1 à 10 flux consentis par instance, fusionnés (50 articles), filtre édité dans le panneau du widget (partagé par source), articles ouverts dans le navigateur par `UrlOpener`, sans état lu/non lu en v1 (`docs/specs/rss-widget.md`). »
- **`docs/specs/http-client.md`** : §9.7 « Pas d'état lu/non lu (mini-spec RSS) » → « … (tranché : rss-widget W9) » ; §18 R12 et R17 : renvoyer à rss-widget W3 et §7.3 ; L37 : renvoyer à rss-widget W10 ; §15.6 : noter que les clés `feeds.errors.*` (dont `blocked`, `throttled`) ont été livrées en OH3 ; §13 « Bundle front » : la garde `check-initial-bundle` interdit aussi `feed_fetch` (rss-widget RW2).
- **`docs/DESIGN.md` §3** : « **Liste d'articles (RSS)** *(amendement, spec rss-widget, 2026-12-11)* : lignes `box-row` ; titre en bouton invisible pleine largeur (jamais de lien externe `<a href>`), 2 lignes au plus ; métadonnées 12 px `--hb-fg-muted` (source, auteur, date relative avec date complète en infobulle) ; extrait 2 lignes en carte large ; icône `pi-filter` dans la barre quand un filtre est actif. »
- **`docs/SECURITY-NOTES.md`, section « Réseau sortant »** : « Widget RSS : texte par interpolation seulement ; articles ouverts par `UrlOpener` (liens filtrés par Rust, revalidés au front, plugin opener limité à http(s)), jamais par une navigation de la WebView ; la config du widget ne contient que des identifiants de cibles. »
