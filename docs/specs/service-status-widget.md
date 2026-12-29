# Mini-spec : widget Statut des services (sondes HTTP, TCP, Minecraft)

- **Statut** : acceptée le 2026-12-11 (S2, S3, S5 {1, 2, 5, 15} min défaut 2, S7 et S9 validées par Marius selon les recommandations)
- **Date** : 2026-12-11
- **Auteur** : architect (Opus)
- **Destinataire** : `implementer` (Sonnet), en trois lots : SW1, SW2 et SW3 (§9).
- **ROADMAP** : phase 3, « (S) Statut de services (sondes HTTP/TCP, NAS compris) ».
- **À lire avant chaque lot** : `CLAUDE.md`, `docs/DESIGN.md`, `docs/adr/001-widget-contract.md` (§3.1, §3.4, §3.6, §3.8), `docs/specs/http-client.md` (§7, §8.1, §11.3, §11.4, §14 L32 à L60). Pour le format et le minuteur, prendre exemple sur `docs/specs/weather-widget.md` §8.5 et sur `widgets/weather/weather.component.ts`.
- **Hors périmètre** : le widget RSS (`docs/specs/rss-widget.md`, rédigé en parallèle), tout code Rust, toute migration.

> Règle : ne pas improviser. Si une supposition (§1.2) se révèle fausse, ou si un critère ne peut pas être tenu sans s'écarter de cette spec : **s'arrêter et rapporter**.

---

## 1. Contexte

Les sondes existent déjà sur la branche `phase-3-net` (lots OH4 et OH5). Ce widget les **consomme** sans les réimplémenter. Il n'ajoute ni code Rust, ni commande, ni permission Tauri, ni migration.

### 1.1 Faits vérifiés (lecture du code, 2026-12-11)
| # | Fait | Source |
|---|---|---|
| F1 | `ProbeService.run(ctx, targetId)` appelle `assertWidgetPermission(ctx, 'network')`, revalide la réponse (Valibot strict) et garde en mémoire le dernier résultat par cible (50 au plus). `cached(ctx, id)` le relit sans appel. Le service n'a ni minuteur ni partage de la requête en cours. Sur `not_found` ou `wrong_kind`, il oublie la cible. | `core/probes/probe.service.ts` |
| F2 | Côté Rust, `probe_run` prend un verrou **par cible**, donc une seule sonde à la fois par cible. Un second appel attend la fin de la première, puis lit le cache de 30 s (`fromCache: true`, `checkedAt` d'origine). Les cibles publiques passent par le `HostGate` (60 s entre deux requêtes vers un même hôte, attente de 150 s au plus, sinon dernier résultat ou `throttled`). Ce `HostGate` est **le même objet que celui des flux** (`net.host_gate()`, utilisé par `feed/mod.rs` et `probe/mod.rs`). | `src/probe/mod.rs`, `src/feed/mod.rs` |
| F3 | `ProbeResult` = `{ targetId, checkedAt, fromCache, reachable, latencyMs, httpStatus, failure, minecraft }`. Une cible injoignable **n'est pas un rejet**. `failure` ∈ `refused`, `timeout`, `unreachable`, `dns`, `tls`, `forbidden_address`, `blocked`, `network`, `invalid_response`. Pour Minecraft : `motdLines` (0 à 4 lignes de 1 à 120 caractères, sans `§` ni caractère de contrôle ou bidi), `versionName` (≤ 100), `playersOnline` et `playersMax` (entiers ou `null`). Jamais d'icône ni de nom de joueur. | `core/probes/probe.types.ts`, `probe.schemas.ts` ; spec http-client §11.3 |
| F4 | Une réponse HTTP **429 ou 503** d'une cible publique donne `reachable: true` avec le statut, et bloque l'hôte, flux compris. La latence HTTP est mesurée jusqu'aux en-têtes. La latence Minecraft est celle du pong, ou celle de la connexion si le pong manque. | spec http-client §7.4, §7.5 ; `probe/mod.rs` |
| F5 | Rejets possibles de `probe_run` (`ProbeError`) : `invalid_input`, `not_found`, `wrong_kind`, `client_unavailable`, `throttled { retryAfterMs }`, `busy`, `unavailable`, `storage`. Le front y ajoute `invalid_response` et `unknown`. Les clés `probes.errors.*` et `probes.failure.*` existent déjà dans `fr.json` ; `probeErrorKey` et `probeFailureKey` les calculent. | `core/probes/probe-error.ts`, `core/i18n/fr.json` |
| F6 | `NET_ACCESS_REPOSITORY` (`data/net.tokens.ts`) est volontairement hors du barrel de `data/`, pour rester hors du bundle initial. Sa liste `list()` renvoie `NetTarget` (`id`, `kind`, `scope`, `label`, `host`, `port`, `url`…). Un widget peut l'importer directement, comme `data/content.tokens` (précédents : `notes`, `todo`, `shortcuts`). `check-initial-bundle.mjs` interdit `net_target_list` dans le bundle initial. | `data/net.tokens.ts`, `scripts/check-initial-bundle.mjs` |
| F7 | La page Réglages a une section `id="network-access"`, et sa page défile vers le fragment d'URL. Il existe déjà un lien `routerLink="/settings" fragment="backups"` dans `core/backup/backup-alert.component.ts`. | `features/settings/settings.page.ts` |
| F8 | `SETTINGS_REPOSITORY` (clé de la forme `^[a-z][a-z0-9._-]{0,127}$`) sert déjà à `time.zone` et `ui.theme`. Les réglages sont exportés et importés en JSON (sauf `dashboard.last`). | `core/time/time-zone.ts`, `core/backup/config-transfer.ts` |
| F9 | ADR-001 §3.4 : schémas de config en `v.object`, qui **retire** les clés inconnues (jamais `looseObject`). Les schémas stricts (`strictObject`) servent aux réponses Rust (`probe.schemas.ts`), pas aux configs. | ADR-001 ; `widgets/weather/weather.config.ts` |
| F10 | `createNowSignal(60000, destroyRef)` (`core/time/now-signal.ts`) fournit l'heure courante, rafraîchie chaque minute et suspendue quand `document.visibilityState === 'hidden'`. `durationBetween(a, b)` donne une durée en ms. `ManualClock` est dans `core/time/testing/manual-clock.ts`. | `core/time` |
| F11 | Pas de Playwright dans le dépôt (aucun `playwright.config.*`). Budget du bundle initial : avertissement à 500 kB, 480,54 kB aujourd'hui. `fr.json` est chargé à la demande. | `angular.json`, `core/i18n/i18n.providers.ts` |

### 1.2 Supposé (à vérifier)
| # | Supposition | Vérifiée par |
|---|---|---|
| H1 | WebView2 passe `document.visibilityState` à `hidden` quand la fenêtre Tauri est réduite **ou** masquée dans la zone de notification. Si c'est faux, les sondes continuent fenêtre masquée, à la cadence choisie. C'est sans danger (planchers Rust), mais il faut le noter. | M-SW-7 |
| H2 | `navigator.onLine` vaut `false` seulement quand aucune interface réseau n'est connectée. Dans ce cas, le réseau local est coupé aussi, et la pause ne cache aucune sonde du NAS. | M-SW-8 |
| H3 | Le Nextcloud du NAS, sondé par IP, répond par un code 4xx (400 « domaine non approuvé ») ou par 200/302. À noter pendant M-OH4-2. | M-SW-2 |

---

## 2. Décisions (S)

| # | Question | Options | Recommandation |
|---|---|---|---|
| **S1** | Combien de cibles par instance, et sous quelle forme ? | a) une cible par instance ; b) **liste ordonnée `{ targetIds }`** | **b**. Un seul widget « NAS + Minecraft » sur un tableau. L'ordre d'affichage est celui de la liste. 20 cibles au plus, doublons retirés à la lecture (§3). Schéma en `v.object` (ADR-001 §3.4) et non `strictObject` : une config importée avec une clé en trop reste lisible, au lieu de faire refuser tout le fichier d'import. |
| **S2** | Où choisir et où ajouter les cibles ? | a) ajout et consentement depuis le widget ; b) **choix parmi les cibles déjà consenties, ajout dans Réglages › Accès réseau seulement** | **b**. Le formulaire et le dialogue natif de consentement existent déjà dans `features/settings`, qu'un widget ne peut pas importer (ADR-001 §3.1). Les recopier doublerait la surface (N1, N13). La page Réglages reste l'unique endroit où un accès réseau naît ou change. Le panneau du widget fournit un lien `/settings#network-access`. |
| **S3** | Classement d'un statut HTTP | a) proposition de http-client §7.4 : 2xx-3xx en ligne, 401/403 en ligne « protégé », **autres 4xx dégradé**, 5xx dégradé ; b) **2xx-3xx et tous les 4xx en ligne, 5xx dégradé**, avec le code toujours affiché | **b** (validée par Marius le 2026-12-11). Un 4xx prouve que le serveur répond : il signale le chemin ou l'accès, pas une panne. Le Nextcloud de Marius, sondé par IP, peut répondre 400 (H3). Avec a, il resterait « dégradé » en permanence, une fausse alerte. Le code reste visible (« HTTP 404 »), donc un chemin mal saisi se voit. |
| **S4** | Seuil de latence « lente » | a) seuil fixe (par exemple 1 s → dégradé) ; b) **aucun en v1** | **b**. La latence n'a pas le même sens selon le type : connexion TCP, en-têtes HTTP (qui incluent le rendu PHP d'OpenMediaVault), pong Minecraft (ou connexion à défaut). Un seuil commun donnerait de faux « dégradé ». La valeur est affichée, sans jugement. |
| **S5** | Cadence des sondes | a) constante fixe ; b) **réglage global dans Réglages › Accès réseau, liste fermée {1, 2, 5, 15} min, 2 min par défaut**, stocké dans `settings` (clé `net.probe-interval-minutes`) ; c) même chose dans la table Rust `net_settings` ; d) réglage par widget | **b** (**à valider par Marius** : valeurs et défaut). Cela répond à N16 (les délais se règlent dans Accès réseau). La table Rust de c n'apporte rien ici : la valeur des flux est un garde-fou de débit appliqué par le Rust, alors que la cadence des sondes n'est qu'un rythme d'affichage. Les vrais garde-fous restent en Rust et ne bougent pas : 30 s par cible, 60 s par hôte public, `Retry-After`. Une valeur hors liste (import trafiqué) est lue comme 2 min. c coûterait une migration V10, un amendement du contrat IPC et des tests Rust, sans gain de sécurité. Pas de plancher distinct pour Internet : le `HostGate` empêche déjà toute rafale vers un site (voir R-S2). |
| **S6** | Quand sonder ? | — | Au montage : seulement les cibles sans résultat en mémoire de moins d'une période. Ensuite toutes les N minutes par cible. **Pause** quand la fenêtre est masquée (`visibilitychange`) ou hors ligne (`offline`). À la reprise (`visible`, `focus`, `online`), on sonde les cibles **échues**. « Actualiser » sonde tout de suite les cibles qui ne sont pas en cours. Le Rust répond depuis son cache s'il a sondé il y a moins de 30 s. Plusieurs instances sur une même cible ne multiplient pas les requêtes réseau, grâce au verrou par cible et au cache de 30 s (F2). `ProbeService` n'est **pas** modifié. |
| **S7** | Indicateur d'état | a) pastille de 8 px (DESIGN §3) + texte ; b) **icône PrimeIcons de forme distincte et de couleur sémantique, + texte** (visible, ou `sr-only` en compact) | **b**. En taille compacte, le texte d'état ne tient pas. Une pastille ne porterait alors que la couleur, ce qu'interdit DESIGN §1.6. Avec une forme distincte (coche, triangle, croix, point d'interrogation), l'état se lit sans la couleur. Amendement de DESIGN en §12. |
| **S8** | Affichage Minecraft (N12) | — | Le nom affiché est le libellé de la cible (choisi par Marius), puis la latence (« ping »), les joueurs « 31 245 / 200 000 » et la version. Le MOTD (1 à 4 lignes de texte brut) apparaît en grande taille, et sa 1re ligne en taille normale. Chaque ligne est tronquée (`truncate` + `title`). Rien n'est rendu autrement que par interpolation. |
| **S9** | Notification Windows quand un service tombe | a) **pas en v1** ; b) notification émise par le front | **a** (validée par Marius le 2026-12-11). Le front n'a aucune permission de notification (ADR-001 §3.8, amendement timers-reminders : seul le planificateur Rust notifie). Comme les sondes s'arrêtent quand la fenêtre est masquée, une alerte ne partirait que fenêtre ouverte, c'est-à-dire quand Marius voit déjà le widget. Une vraie alerte demanderait une surveillance côté Rust en arrière-plan : c'est une spec à part, si Marius la veut. |
| **S10** | Annonces aux lecteurs d'écran | a) `aria-live` sur toute la liste ; b) **une zone `role="status"` invisible, qui n'annonce que les changements de niveau** | **b**. Pas d'annonce au premier résultat, ni pour une latence qui change, ni pour un résultat depuis le cache. Les changements sont regroupés 1 s puis annoncés : 3 au plus, puis « et N autres changements ». Rien n'est annoncé fenêtre masquée. |
| **S11** | Tests de parcours | a) Playwright ; b) **Vitest (composant + logique) et vérifications manuelles** | **b**. Il n'y a pas d'infrastructure Playwright (F11), et ce parcours dépend d'IPC Tauri réels (NAS, Internet). La logique (classement, format, cadence) se teste en Vitest avec de faux minuteurs. |

---

## 3. Configuration et définition

```ts
// widgets/service-status/service-status.config.ts : importé par la définition (bundle initial) : valibot seulement.
import * as v from 'valibot';

export const STATUS_MAX_TARGETS = 20;
const targetId = v.pipe(v.string(), v.minLength(1), v.maxLength(64));   // même borne que ProbeResult.targetId

export const serviceStatusConfigSchema = v.object({
  targetIds: v.pipe(
    v.array(targetId),
    v.maxLength(50),                                           // borne le travail avant dédoublonnage
    v.transform((ids) => ids.filter((id, i) => ids.indexOf(id) === i)),   // doublons : le premier gagne
    v.maxLength(STATUS_MAX_TARGETS),
  ),
});
export type ServiceStatusConfig = v.InferOutput<typeof serviceStatusConfigSchema>;
export const SERVICE_STATUS_CONFIG_VERSION = 1;
export const serviceStatusDefaults = (): ServiceStatusConfig => ({ targetIds: [] });

// widgets/service-status/service-status.definition.ts
export const serviceStatusWidget = defineWidget<ServiceStatusConfig>({
  type: 'service-status',
  titleKey: 'widgets.serviceStatus.title',
  descriptionKey: 'widgets.serviceStatus.description',
  icon: 'pi pi-server',
  loadComponent: () => import('./service-status.component').then((m) => m.ServiceStatusComponent),
  size: { min: { w: 2, h: 2 }, default: { w: 3, h: 3 }, max: { w: 6, h: 8 } },
  config: { version: SERVICE_STATUS_CONFIG_VERSION, schema: serviceStatusConfigSchema,
            defaults: serviceStatusDefaults, migrations: {} },
  permissions: ['network'],   // pas 'open-url' : le lien vers Réglages est une route interne
});
```
La config ne contient que des identifiants opaques : ni adresse, ni libellé, ni secret. Le libellé vient toujours de `net_target_list`, si bien qu'un renommage dans Réglages se voit sans réécrire la config.

---

## 4. Classement d'un résultat (pur, `status-classify.ts`)

Le classement s'appuie **sur la forme du résultat** et non sur le `kind` de la cible : une cible peut passer de `http_probe` à `minecraft_probe` en gardant son identifiant (§5.8 de http-client). Le `kind` ne sert qu'à choisir le libellé « Port ouvert ».

```ts
export type StatusLevel = 'online' | 'degraded' | 'offline' | 'unknown';
export interface StatusText { readonly key: string; readonly params?: Readonly<Record<string, string | number>> }
export interface StatusView { readonly level: StatusLevel; readonly detail: StatusText | null }
export function classifyResult(result: ProbeResult): StatusView;
```

| Résultat | Niveau | Détail (clé sous `widgets.serviceStatus.`, sauf `probes.*`) |
|---|---|---|
| `reachable`, `minecraft ≠ null` | `online` | `null` (affichage Minecraft §6.3) |
| `reachable`, `httpStatus` 200 à 399 | `online` | `detail.http` `{ status }` |
| `reachable`, `httpStatus` 401 ou 403 | `online` | `detail.httpProtected` `{ status }` |
| `reachable`, `httpStatus` 429 | `online` | `detail.httpLimited` `{ status }` |
| `reachable`, autre `httpStatus` 400 à 499 | `online` (S3) | `detail.http` `{ status }` |
| `reachable`, `httpStatus` 500 à 599, ou 100 à 199 | `degraded` | `detail.http` `{ status }` |
| `reachable`, `httpStatus` et `minecraft` nuls | `online` | `detail.reachable` |
| `failure` ∈ `refused`, `timeout`, `unreachable`, `dns`, `network` | `offline` | `probeFailureKey(failure)` |
| `failure` = `invalid_response` (Minecraft : un service répond, mais pas comme un serveur Minecraft) | `degraded` | `probes.failure.invalidResponse` |
| `failure` ∈ `tls`, `blocked`, `forbidden_address` (état réel inconnu : certificat non vérifiable, défi anti-robot, adresse devenue interdite) | `unknown` | `probeFailureKey(failure)` ; pour `tls`, le texte existant conseille déjà HTTP ou TCP |

Niveaux et rendu (tokens de DESIGN seulement ; l'icône porte `aria-hidden="true"` et un texte l'accompagne toujours) :

| Niveau de ligne | Icône | Classe | Texte (`level.*`) |
|---|---|---|---|
| `online` | `pi pi-check-circle` | `text-success` | « En ligne » |
| `degraded` | `pi pi-exclamation-triangle` | `text-attention` | « Dégradé » |
| `offline` | `pi pi-times-circle` | `text-danger` | « Hors ligne » |
| `unknown` (dont une erreur sans résultat) | `pi pi-question-circle` | `text-fg-muted` | « Inconnu » |
| `checking` (aucun résultat, sonde en cours) | `pi pi-spinner pi-spin` | `text-fg-muted` | « Vérification… » |
| `missing` (`not_found`, `wrong_kind`, id absent de la liste ou cible de `kind` `feed`) | `pi pi-ban` | `text-fg-muted` | « Accès retiré » |

---

## 5. Cadence : réglage (SW1) et planificateur (SW2)

### 5.1 Réglage `ProbeIntervalSetting` (`core/probes/probe-interval.ts`)
```ts
export const PROBE_INTERVAL_MINUTES = [1, 2, 5, 15] as const;
export type ProbeIntervalMinutes = (typeof PROBE_INTERVAL_MINUTES)[number];
export const PROBE_INTERVAL_DEFAULT: ProbeIntervalMinutes = 2;
export const PROBE_INTERVAL_SETTING_KEY = 'net.probe-interval-minutes';

@Injectable({ providedIn: 'root' })
export class ProbeIntervalSetting {          // injecte SETTINGS_REPOSITORY (data/index.ts)
  readonly minutes: Signal<ProbeIntervalMinutes>;   // PROBE_INTERVAL_DEFAULT tant que rien n'est lu
  /** Lecture unique, promesse mémorisée ; ne rejette jamais (absent, hors liste, illisible → défaut). */
  load(): Promise<void>;
  /** Hors liste → rejet TypeError sans écriture ; erreur du dépôt → propagée, signal inchangé. */
  set(minutes: ProbeIntervalMinutes): Promise<void>;
}
```
Il est exporté par `core/probes/index.ts` et ne vérifie aucune permission, car c'est une préférence et non un accès réseau. Il n'est importé que par du code paresseux (widget, section Réglages).

**Réglages** (`net-access-settings.component.ts`) : sous « Actualisation des flux », ajouter un second `<select class="field">` `id="net-probe-interval"`, `data-testid="net-probe-interval"`, libellé `netAccess.probeInterval.label`, une option par valeur (`oneMinute` pour 1, sinon `option`), et une aide `netAccess.probeInterval.hint` reliée par `aria-describedby`. Il suit le même modèle que le sélecteur des flux : désactivé pendant l'écriture, valeur rétablie en cas d'échec, `role="alert"` avec `netAccess.probeInterval.error`, focus rendu au sélecteur. `load()` est appelé dans `reload()`.

### 5.2 Planificateur `StatusPoller` (`widgets/service-status/status-poller.ts`, TypeScript simple, sans DI)
```ts
export type TargetProbeState =
  | { readonly kind: 'checking' }                                         // aucun résultat, sonde en cours
  | { readonly kind: 'result'; readonly result: ProbeResult }
  | { readonly kind: 'error'; readonly error: ProbeError }                // aucun résultat, dernier appel rejeté
  | { readonly kind: 'missing'; readonly reason: 'not_found' | 'wrong_kind' };

export interface StatusPollerDeps {
  run(targetId: string): Promise<ProbeResult>;           // (id) => probeService.run(ctx, id)
  cached(targetId: string): ProbeResult | null;         // (id) => probeService.cached(ctx, id)
  nowIso(): InstantIso;                                  // CLOCK
  intervalMs(): number;                                  // ProbeIntervalSetting.minutes() × 60 000
}
export class StatusPoller {
  constructor(deps: StatusPollerDeps);
  readonly states: Signal<ReadonlyMap<string, TargetProbeState>>;
  readonly inFlight: Signal<ReadonlySet<string>>;
  setTargets(ids: readonly string[]): void;   // ajoute/retire des entrées ; sonde les nouvelles cibles échues
  pause(): void;                              // plus aucun minuteur ; les appels en cours se terminent
  resume(): void;                             // sonde les cibles échues, puis replanifie
  refresh(): Promise<void>;                   // toutes les cibles hors 'missing' et hors vol, tout de suite ; résout quand elles ont fini
  reschedule(): void;                         // après un changement de cadence
  destroy(): void;
}
```
Règles (une entrée par cible : `state`, `lastAttemptAt: InstantIso | null`, `delayMs | null`) :
- **Initialisation d'une entrée** : si `cached(id)` existe, l'état devient `result`, avec `lastAttemptAt = result.checkedAt` et `delayMs = intervalMs()`. Sinon l'état est `checking` et l'entrée est échue.
- **Échue** si `delayMs ≠ null` et (`lastAttemptAt` nul, ou `durationBetween(lastAttemptAt, nowIso()) ≥ delayMs`, ou durée négative : horloge reculée).
- **Un seul appel en vol par cible et par instance.** Une cible en vol n'est jamais relancée, même par `refresh()`.
- **Fin d'appel**, ignorée si l'entrée a été retirée entre-temps ou si `destroy()` a eu lieu :
  - succès → `result`, avec `lastAttemptAt = nowIso()` et `delayMs = intervalMs()` ;
  - `throttled` → l'état ne change pas, et `delayMs = clamp(retryAfterMs, 1 000, intervalMs())` ;
  - `not_found` ou `wrong_kind` → `missing`, `delayMs = null` (plus aucun appel, sauf par `setTargets` après un retrait puis un nouvel ajout) ;
  - `unavailable` ou `client_unavailable` → l'état passe à `error` (ou le `result` est gardé), `delayMs = null` jusqu'au prochain `resume()` ou `refresh()`, qui le remettent à `intervalMs()` ;
  - autre `ProbeError` → l'état passe à `error` (ou le `result` est gardé), `delayMs = intervalMs()`.
- **Un seul `setTimeout`**, armé sur l'échéance la plus proche des entrées qui ne sont pas en vol (délai ≥ 0), et réarmé à chaque fin d'appel, `setTargets`, `resume`, `reschedule`. Aucun minuteur pendant une pause. Pas de `setInterval`.
- Le composant appelle `pause()` sur `visibilitychange` (hidden) et `offline`, et `resume()` sur `visibilitychange` (visible), `focus` et `online`, seulement si `document.visibilityState !== 'hidden'` et `navigator.onLine !== false`. Au montage, il démarre en pause si l'une de ces conditions est fausse.

---

## 6. Composant et affichage (SW3)

### 6.1 Fichiers du widget (`apps/web/src/app/widgets/service-status/`)
`service-status.config.ts`, `service-status.definition.ts`, `status-classify.ts`, `status-format.ts`, `status-poller.ts`, `service-status.component.ts` (+ `.html`) et `service-status-panel.component.ts` (+ `.html`), chacun avec son `.spec.ts` (sauf la définition, couverte par `widgets.providers.spec.ts`).

### 6.2 `ServiceStatusComponent` (`app-service-status-widget`)
Standalone, OnPush, signals. Il injecte le contexte (`injectWidgetContext<ServiceStatusConfig>()`), `ProbeService`, `ProbeIntervalSetting`, `NET_ACCESS_REPOSITORY` (typé `Pick<NetAccessRepository, 'list'>` : **le widget n'appelle que `list()`**, CA-SW3-6 au §9), `CLOCK`, `TimeDisplay`, `TranslocoService`, `DOCUMENT`, `DestroyRef`, `Injector`, `ElementRef`.
- **Cibles** : `targets = signal<readonly NetTarget[] | null>`, lues par `list()` au montage, à la reprise (`visible` / `focus`, au plus une fois par minute) et après un `missing`. Liste en échec → vue `load-error` (bouton « Réessayer »), ou `desktop-only` si `NetAccessError.kind === 'unavailable'` (texte `common.desktopOnly`).
- **Lignes** : `rows = computed(...)`, une par `config().targetIds`, dans cet ordre. Le libellé vient de la cible, ou de `missing.label` si l'identifiant est inconnu. Une cible de `kind` `feed`, ou absente d'une liste **chargée**, est en `missing` et n'est jamais sondée. L'état vient de `poller.states()`.
- **Poller** : un `effect` sur les identifiants sondables (cible connue, `kind` ≠ `feed`) appelle `setTargets` ; un `effect` sur `ProbeIntervalSetting.minutes()` appelle `reschedule()`. `load()` est appelé au montage.
- **Âge** : `now = createNowSignal(60000, destroyRef)`. La donnée est **ancienne** si `durationBetween(checkedAt, now) ≥ 2 × intervalle`, ou si cette durée est négative.
- **Annonces** (S10) : `status-format.ts` exporte `levelChanges(previous, next)`, une fonction pure qui compare deux `Map<id, StatusLevel>` et ne retient que les passages entre `online`, `degraded` et `offline` d'une cible déjà classée. Le texte est écrit après 1 s sans nouveau changement, dans une `<div role="status" class="sr-only">` vidée puis remplie. Rien n'est écrit fenêtre masquée.
- **Dispositions** :
  - `compact = size().w <= 2 || size().h <= 2` ;
  - `large = size().w >= 4 && size().h >= 4` ;
  - sinon taille normale.

### 6.3 Rendu (aucun `innerHTML` ; tout texte externe par interpolation ou `[attr.title]`)
- **Barre du corps** (toutes tailles) : à droite, bouton « Actualiser » (`pi pi-refresh`, désactivé pendant `refresh()`, `aria-busy`) et bouton « Réglages du widget » (`pi pi-cog`, `data-focus-key="settings"`), en `btn btn-invisible btn-icon btn-compact` avec `aria-label`.
- **Vides et erreurs** :
  - `targetIds` vide → `empty-state` (`pi pi-server`, `empty`, bouton `choose`) ;
  - chargement de la liste → `loading`, `role="status"` ;
  - `load-error` → `flash flash-danger`, `role="alert"` ;
  - `desktop-only` → `flash flash-attention`.
- **Liste** : `<ul [attr.aria-label]="listLabel">`, une `box-row` par ligne, défilement `overflow-y-auto min-h-0`.
  - **Compact** : icône + libellé (`truncate`, `flex-1`) + latence à droite (`text-xs tabular-nums text-fg-muted`, si `online` ou `degraded`) ; texte du niveau en `sr-only`.
  - **Normal** :
    - ligne 1 : icône + libellé + texte du niveau (`text-xs`) + latence ;
    - ligne 2 (`text-xs text-fg-muted truncate`, `[attr.title]` = texte complet) : le détail §4 ; pour Minecraft, « joueurs · version » puis la 1re ligne du MOTD ; pour `error`, `probeErrorKey(error)` ; pour `missing`, le texte `missing.notFound` ou `missing.wrongKind` et un bouton `btn btn-compact` « Retirer du widget » ;
    - si la donnée est ancienne, une étiquette `pi pi-clock` + `age.*` en `text-attention`, avec le texte `stale` en `sr-only`.
  - **Grand** : comme normal, avec en plus toutes les lignes du MOTD (une `<span class="block truncate">` par ligne), le message d'échec complet (retour à la ligne permis) et l'âge toujours affiché (`text-fg-muted`, ou `text-attention` s'il est ancien).
- **Minecraft** (S8) :
  - joueurs : `detail.mcPlayers` si `playersOnline` et `playersMax` sont non nuls, `detail.mcPlayersOnline` si seul `playersOnline` l'est, rien sinon ;
  - version : `detail.mcVersion` si `versionName` est non nul ;
  - MOTD : 0 ligne = rien.
- **Panneau dans une carte** (`ServiceStatusPanelComponent`, DESIGN §3 « Panneau ») : il remplace le corps. Premier élément : « Retour ». Échap ferme le panneau, et le focus revient au bouton qui l'a ouvert.
  - Liste à cases des cibles sondables, triées par libellé (`kind` ≠ `feed`) : libellé, type (`netAccess.kind.*`, clés existantes), badge « Réseau local » si `scope === 'lan'`.
  - Liste « Ordre d'affichage » des cibles cochées, avec « Monter » et « Descendre » (`pi pi-arrow-up` / `pi pi-arrow-down`, `aria-label` avec le libellé). Les identifiants `missing` y figurent aussi, avec « Retirer ».
  - À 20 cibles, les cases non cochées sont désactivées et `panel.limit` s'affiche.
  - Pied : `panel.hint` et un lien `<a routerLink="/settings" fragment="network-access">` `panel.manage`. Sans aucune sonde consentie : `panel.none` + ce lien.
  - Chaque changement appelle `ctx.updateConfig(...)` au fil de l'eau (« Enregistrement… » / « Enregistré » en `text-xs text-fg-muted`). Un échec affiche `panel.saveError` (`role="alert"`), par exemple `unavailable` pendant une restauration armée.

### 6.4 Formatage pur (`status-format.ts`)
```ts
/** 0 → { key: 'latency.subMs' } ; < 1000 → 'latency.ms' { value } ; ≥ 1000 → 'latency.s' { value: 1 décimale, Intl.NumberFormat(locale) } */
export function latencyText(ms: number, locale?: string): StatusText;
/** Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(n) ; locale par défaut 'fr-FR' (comme format-bytes.ts). */
export function formatCount(n: number, locale?: string): string;
/** ms = durationBetween(checkedAt, now) : < 60 s (négatif compris) → 'age.justNow' ; < 60 min → 'age.minutes' ; < 24 h → 'age.hours' ; sinon 'age.date' (TimeDisplay 'date-time'). */
export function ageText(checkedAt: InstantIso, now: InstantIso): { key: string; minutes?: number; hours?: number };
export function isStale(checkedAt: InstantIso, now: InstantIso, intervalMs: number): boolean;
export function levelChanges(previous: ReadonlyMap<string, StatusLevel>, next: ReadonlyMap<string, StatusLevel>): readonly string[];
```

---

## 7. Textes FR (`core/i18n/fr.json`)

**`netAccess.probeInterval`** (SW1) : `label` « Actualisation des sondes » ; `option` « Toutes les {{ minutes }} min » ; `oneMinute` « Toutes les minutes » ; `hint` « Rythme du widget Statut des services, fenêtre ouverte. Homebase ne sonde jamais une même cible plus d'une fois toutes les 30 secondes, ni un même site Internet plus d'une fois par minute. » ; `error` « Enregistrement impossible. ».

**`widgets.serviceStatus`** (SW3) :
- `title` « Statut des services » ; `description` « Surveille vos services, votre NAS et des serveurs Minecraft. » ; `listLabel` « Services surveillés » ; `empty` « Aucun service suivi. » ; `choose` « Choisir les services » ; `refresh` « Actualiser » ; `settings` « Réglages du widget » ; `loading` « Chargement… » ; `loadError` « Impossible de lire la liste des accès. » ; `retry` « Réessayer ».
- `level.online` « En ligne » ; `level.degraded` « Dégradé » ; `level.offline` « Hors ligne » ; `level.unknown` « Inconnu » ; `level.checking` « Vérification… » ; `level.missing` « Accès retiré ».
- `detail.http` « HTTP {{ status }} » ; `detail.httpProtected` « HTTP {{ status }} (accès protégé) » ; `detail.httpLimited` « HTTP {{ status }} (le site demande de ralentir) » ; `detail.reachable` « Port ouvert » ; `detail.mcPlayers` « {{ online }} / {{ max }} joueurs » ; `detail.mcPlayersOnline` « {{ online }} joueurs » ; `detail.mcVersion` « Version {{ version }} ».
- `latency.subMs` « < 1 ms » ; `latency.ms` « {{ value }} ms » ; `latency.s` « {{ value }} s » ; `latencySr` « Latence : {{ value }} ».
- `age.justNow` « Vérifié à l'instant » ; `age.minutes` « Vérifié il y a {{ minutes }} min » ; `age.hours` « Vérifié il y a {{ hours }} h » ; `age.date` « Vérifié le {{ date }} » ; `stale` « Donnée ancienne ».
- `missing.label` « Service inconnu » ; `missing.notFound` « Cet accès a été retiré dans Réglages. » ; `missing.wrongKind` « Cet accès n'est pas une sonde. » ; `missing.remove` « Retirer du widget » ; `missing.removeLabel` « Retirer {{ label }} du widget ».
- `announce.change` « {{ label }} : {{ level }}. » ; `announce.more` « Et {{ count }} autres changements. ».
- `panel.back` « Retour » ; `panel.title` « Services suivis » ; `panel.available` « Sondes autorisées » ; `panel.order` « Ordre d'affichage » ; `panel.none` « Aucune sonde autorisée pour l'instant. » ; `panel.manage` « Gérer les accès réseau » ; `panel.hint` « Les services se déclarent dans Réglages › Accès réseau : Windows vous demande de confirmer chaque accès. » ; `panel.moveUp` « Monter {{ label }} » ; `panel.moveDown` « Descendre {{ label }} » ; `panel.limit` « {{ max }} services au plus par widget. » ; `panel.saving` « Enregistrement… » ; `panel.saved` « Enregistré » ; `panel.saveError` « Enregistrement impossible. ».

Les clés `probes.errors.*`, `probes.failure.*`, `netAccess.kind.*`, `netAccess.scope.lan` et `common.desktopOnly` existent déjà et sont réutilisées sans changement. Les nouvelles clés s'ajoutent à la liste de `core/i18n/fr.spec.ts`.

---

## 8. Cas limites

| # | Cas | Comportement |
|---|---|---|
| E1 | Changement d'heure, fuseau | Sans effet : âges et échéances calculés sur des instants UTC (`durationBetween`) ; `age.date` formaté par `TimeDisplay` dans le fuseau de l'utilisateur. |
| E2 | Horloge reculée, sortie de veille | Durée négative → entrée échue et donnée ancienne ; le minuteur en retard compare à `CLOCK` ; `focus` et `visibilitychange` relancent. |
| E3 | Hors ligne (Wi-Fi coupé) | `offline` → pause ; les lignes gardent leur dernier résultat, puis passent en « Donnée ancienne » ; `online` → reprise immédiate des cibles échues. Si `navigator.onLine` reste vrai, les sondes répondent `dns`, `network` ou `timeout`, et la ligne passe « Hors ligne », ce qui est correct. |
| E4 | Doublons | Doublons d'une même config retirés à la lecture. Deux instances sur une même cible : une seule sonde réseau (F2 : verrou par cible + cache de 30 s). |
| E5 | Cible retirée dans Réglages, ou config importée avec un identifiant inconnu (L37) | La ligne passe en « Accès retiré » et n'est plus sondée. Le bouton « Retirer du widget » met à jour la config. Rien n'est retiré automatiquement : la config reste telle quelle tant que Marius ne la change pas. |
| E6 | IP du NAS changée dans Réglages (même identifiant) | La sonde suivante vise la nouvelle adresse. `throttled { 1000 }` si la sonde chevauche la modification → nouvel essai 1 s plus tard. |
| E7 | Cible renommée | Nouveau libellé à la relecture suivante de la liste (reprise ou nouveau montage). |
| E8 | Sonde publique en attente du `HostGate` (jusqu'à 150 s) | La ligne garde son état (`checking` ou dernier résultat). « Actualiser » reste désactivé jusqu'à la fin de son propre appel (R-S3). |
| E9 | 429 ou 503 d'une cible publique | « En ligne » ou « Dégradé » avec le code. L'hôte est bloqué côté Rust, et les sondes suivantes rejouent le dernier résultat (`fromCache`), dont l'âge grandit. |
| E10 | Restauration armée (L47) | Les sondes et la liste restent permises. L'écriture de la config ou du réglage échoue (`unavailable`), avec un message. |
| E11 | Conflit de synchronisation | Sans objet (mono-poste, pas de synchronisation). Deux instances ont chacune leur config. |
| E12 | Hors Tauri (`npm run web:start`) | `list()` → `unavailable` → `common.desktopOnly` ; aucun appel de sonde. |
| E13 | Plus de 20 cibles sélectionnées | Impossible depuis le panneau. Une config importée en contient plus → config invalide (placeholder de l'hôte, ADR-001). |
| E14 | MOTD avec texte de droite à gauche, ligne de 120 caractères | Texte brut, sans contrôle bidi (filtré en Rust puis par le schéma), tronqué par CSS, avec le texte complet dans `title`. |

---

## 9. Lots

Commandes à lancer depuis `F:/Marius/Projects/homebase` (lettre de lecteur **en majuscule**, sinon Vitest ne trouve pas son runner). Aucun lot ne touche `apps/desktop/` : `npm run rust:*` n'est pas requis, mais `git diff --stat -- apps/desktop` doit rester vide.

### SW1 : réglage de cadence (core + Réglages)
Créer `core/probes/probe-interval.ts` (+ `.spec.ts`). Modifier `core/probes/index.ts`, `features/settings/net-access-settings.component.ts` (+ spec), `core/i18n/fr.json` et `fr.spec.ts`.
Tests (`ManualClock` inutile ; faux `SettingsRepository` en mémoire) :
- absent → 2 ;
- valeurs stockées `5` → 5 ; `3`, `"2"`, `null`, `{}` → 2 ;
- dépôt en échec à la lecture → 2, sans rejet ;
- `load()` appelé deux fois → une seule lecture ;
- `set(15)` → écrit `15` sous `net.probe-interval-minutes` et met le signal à jour ;
- `set(3 as never)` → rejet sans écriture ;
- écriture en échec → signal inchangé, erreur propagée ;
- Réglages : options 1, 2, 5, 15 dans l'ordre, valeur courante sélectionnée, échec → valeur rétablie + alerte.
- **CA-SW1-1** Tests verts ; `npm run lint` et `npm run format:check` propres.
- **CA-SW1-2** Aucun changement sous `apps/desktop/` ni dans `data/` : `git diff --stat -- apps/desktop apps/web/src/app/data` vide.

### SW2 : logique du widget (sans interface)
Créer `service-status.config.ts`, `status-classify.ts`, `status-format.ts`, `status-poller.ts` et leurs specs.
Tests :
- **config** : défaut `{ targetIds: [] }` ; `['a','b','a']` → `['a','b']` ; 21 identifiants distincts → invalide ; 51 bruts → invalide ; identifiant vide ou de 65 caractères → invalide ; clé inconnue retirée ; aucune clé ne correspond à l'expression des secrets (ADR-001 §3.4).
- **classement** : une ligne de test par ligne du tableau §4, dont 200, 302, 400, 401, 403, 404, 429, 500, 503, 101 ; TCP joignable ; Minecraft joignable ; chacun des 9 `failure`. Chaque clé produite existe dans `fr.json` (import du JSON, comme `weather-codes.spec.ts`).
- **format** :
  - latence : 0, 3, 999, 1 000, 1 234 → « 1,2 » ;
  - joueurs : comparés à `new Intl.NumberFormat('fr-FR').format(31245)`, construit dans le test, jamais d'espace écrite en dur ;
  - `ageText` : −5 s, 59 s, 60 s, 59 min, 60 min, 23 h, 24 h ;
  - `isStale` : exactement 2 × intervalle → vrai ; négatif → vrai ;
  - `levelChanges` : premier classement ignoré, `online→offline` retenu, `checking→online` ignoré, latence seule ignorée.
- **poller** (`vi.useFakeTimers()`, `ManualClock`, `run` factice à promesses pilotables ; avancer les deux horloges ensemble) :
  - montage sans cache → 1 appel par cible ; avec un cache frais (âge < intervalle) → aucun appel avant l'échéance `checkedAt + intervalle`, puis 1 appel ;
  - intervalle de 2 min → appels à 0, 2 et 4 min ;
  - cible en vol → pas de second appel, ni par le minuteur ni par `refresh()` ;
  - `pause()` à 30 s, 10 min sans appel, `resume()` → appel immédiat des seules cibles échues ;
  - `throttled { retryAfterMs: 5000 }` → nouvel essai à +5 s ; `{ 0 }` → +1 s ; `{ 10 min }` avec un intervalle de 2 min → +2 min ;
  - `not_found` → `missing`, plus aucun appel ; `unavailable` → plus d'appel jusqu'à `resume()` ;
  - autre erreur après un succès → l'état reste `result` ;
  - `setTargets` qui retire une cible en vol → son résultat tardif est ignoré ;
  - `reschedule()` après passage de 2 à 1 min → échéance recalculée ;
  - horloge reculée d'1 h → échue ;
  - `destroy()` → plus aucun appel ni minuteur (`vi.getTimerCount() === 0`).
- **CA-SW2-1** Tests verts, `lint` et `format:check` propres, aucun `any`.
- **CA-SW2-2** `status-*.ts` et la config n'importent ni `@angular/core` (sauf `signal` et `Signal` dans le poller) ni le dépôt : logique testable seule.

### SW3 : composant, panneau, enregistrement
Créer la définition, le composant et le panneau (+ specs). Modifier `widgets/widgets.providers.ts` (+ `provideWidget(serviceStatusWidget)`, ordre alphabétique), `fr.json` et `fr.spec.ts`.
Tests (`FakeProbeApi` comme `PROBE_API`, `FakeNetAccessRepository` comme `NET_ACCESS_REPOSITORY`, `ManualClock`, faux minuteurs, `provideAppI18n()`, `provideRouter([])`) :
- vide → `empty-state` ; 3 cibles (HTTP 200 LAN, TCP refusé, Minecraft avec MOTD de 2 lignes) → 3 `<li>` dans l'ordre de la config, avec icônes et textes du §4 ;
- compact : pas de MOTD, niveau en `sr-only` ; normal : 1re ligne du MOTD + joueurs + version ; grand : les 2 lignes du MOTD ;
- MOTD `<img src=x onerror=alert(1)>` → texte littéral affiché, aucun élément `img` dans le DOM ;
- identifiant inconnu → « Accès retiré » → clic sur « Retirer du widget » → `updateConfig` sans cet identifiant ;
- `list()` → `unavailable` → `common.desktopOnly`, `FakeProbeApi.callCount === 0` ;
- « Actualiser » : un appel par cible, désactivé pendant l'appel ;
- `visibilitychange` (hidden), puis +10 min → aucun appel ; visible → appels ;
- passage `online→offline` d'une cible → la zone `role="status"` contient « OpenMediaVault : Hors ligne. » après 1 s ; premier résultat → zone vide ;
- panneau : cocher, monter, descendre, limite à 20, lien `href` contenant `/settings#network-access`, Échap → focus sur le bouton qui l'a ouvert ;
- une seconde instance sur la même cible, montée **après** la réponse reçue par la première → affiche tout de suite le résultat de `ProbeService.cached`, sans appel avant l'échéance `checkedAt + intervalle`.
- **CA-SW3-1** `npm run test` vert ; `npm run lint` propre (frontières de widgets, jetons de design, garde anti-HTML brut) ; `npm run format:check` propre.
- **CA-SW3-2** `npm run web:build` puis `npm run web:check-bundle` → OK, `net_target_list` absent du bundle initial. Bundle initial ≤ 482 kB (480,54 kB aujourd'hui : la définition seule y entre).
- **CA-SW3-3** `rg -n "innerHTML|bypassSecurityTrust" apps/web/src/app/widgets/service-status` vide ; aucune couleur brute (contrôlée par `check-design-tokens`).
- **CA-SW3-4** Seules les classes sémantiques de DESIGN sont utilisées, et chaque état a une icône **et** un texte (visible ou `sr-only`).
- **CA-SW3-5** Le widget ne déclare que `network` ; `git diff --stat -- apps/desktop` vide.
- **CA-SW3-6** Moindre privilège sur le dépôt réseau : `rg -n "NET_ACCESS_REPOSITORY" apps/web/src/app/widgets/service-status --glob '!*.spec.ts'` donne une seule ligne, de la forme `private readonly netTargets: Pick<NetAccessRepository, 'list'> = inject(NET_ACCESS_REPOSITORY);`. Tout appel à `request`, `update`, `rename`, `remove` ou `setSettings` sur ce champ est alors une erreur de compilation.
- **CA-SW3-M** M-SW-1 à M-SW-12 (§10), faites par Marius.

Commandes de chaque lot : `npm run format:check`, `npm run lint`, `npm run test` ; SW3 en plus : `npm run web:build`, `npm run web:check-bundle`. Rapport de fin de lot : fichiers, sortie des commandes, suppositions H1 à H3, écarts, puis revue `reviewer`.

---

## 10. Vérifications manuelles (Marius, `npm run dev`)
- **M-SW-1** Cible « OpenMediaVault » (`http://192.168.0.253/`, réseau local, HTTP) : « En ligne », « HTTP 200 » (ou 3xx), quelques ms.
- **M-SW-2** (H3) Nextcloud sur le NAS : « En ligne » et son code (200, 302 ou 400) ; noter le code.
- **M-SW-3** TCP `192.168.0.253:80` → « En ligne · Port ouvert » ; port 81 → « Hors ligne » avec « Connexion refusée… ».
- **M-SW-4** HTTPS `https://192.168.0.253/` → « Hors ligne » (refusée) ou « Inconnu » avec le conseil HTTP/TCP (`tls`).
- **M-SW-5** Serveur Minecraft `mc.hypixel.net:25565` : « En ligne », ping d'environ 100 à 200 ms, joueurs « x / y » avec séparateur de milliers, version, MOTD lisible sans `§` (2 lignes en grande taille, 1 en taille normale, aucune en compacte), aucune image.
- **M-SW-6** Deux widgets sur Hypixel : mêmes valeurs, même âge.
- **M-SW-7** (H1) Réduire la fenêtre, puis la masquer dans la zone de notification, 5 min chaque fois : au retour, l'âge est ancien, puis les lignes se mettent à jour en quelques secondes. Noter si les sondes ont continué fenêtre masquée.
- **M-SW-8** (H2) Wi-Fi coupé : lignes en « Donnée ancienne » ou « Hors ligne » ; au retour du réseau, mise à jour immédiate.
- **M-SW-9** Retirer « OpenMediaVault » dans Réglages → « Accès retiré » → « Retirer du widget ».
- **M-SW-10** « Actualisation des sondes » à 1 min puis 15 min : la cadence suit ; après un redémarrage, la valeur est conservée.
- **M-SW-11** Thèmes clair, sombre et carte teintée : icônes et textes lisibles. Le Narrateur n'annonce que les changements d'état (couper le NAS ou le port pour provoquer un « Hors ligne »).
- **M-SW-12** Exporter puis réimporter la configuration : le widget garde ses identifiants. Sur une installation sans ces cibles : « Accès retiré ».

---

## 11. Risques
- **R-S1** (H1) Si WebView2 ne signale pas la fenêtre masquée dans la zone de notification, les sondes continuent en arrière-plan à la cadence choisie, toujours bornées par le Rust. Correctif possible plus tard : événement de fenêtre Tauri relayé par `core/system`.
- **R-S2** Une sonde HTTP **publique** vers l'hôte d'un flux (par exemple `https://hypixel.net/`) partage le `HostGate` de ce flux. À 1 min, elle prend la plupart des créneaux de 60 s de l'hôte : le flux attend, ou répond depuis son historique. Le site n'est jamais trop sollicité, seule la fraîcheur du flux en pâtit. À indiquer dans l'aide : pour un site déjà suivi en flux, choisir au moins 2 min. Pas de cas réel aujourd'hui (`mc.hypixel.net` est un autre hôte).
- **R-S3** Une attente du `HostGate` (≤ 150 s) garde « Actualiser » désactivé aussi longtemps. Le cas est rare et accepté.
- **R-S4** Classer les 4xx « en ligne » (S3) peut masquer un chemin mal saisi. Le code reste affiché.
- **R-S5** Les latences n'ont pas le même sens selon le type de sonde (S4). Accepté, sans comparaison entre types.
- **R-S6** Le choix des cibles et le format des âges recouvrent probablement la mini-spec RSS. Le code reste dans chaque dossier de widget (R1 de l'ADR-001). Si les deux sont identiques une fois livrés, une factorisation vers `core/` se fera par amendement.
- **R-S7** Les résultats ne sont gardés qu'en mémoire : au démarrage de l'application, les lignes sont en « Vérification… » jusqu'à 7 s (Minecraft : 5 s + 2 s).

---

## 12. Amendements proposés (appliqués par le coordinateur le 2026-12-12 ; §12.1 appliqué au lot SW3)

### 12.1 `docs/DESIGN.md` §3, puce « Badges et compteurs »
Remplacer « Pastilles d'état (point de 8 px) pour les statuts de services. » par : « Statuts de services *(amendement, spec service-status-widget)* : icône PrimeIcons de forme distincte par état (`pi-check-circle` en ligne, `pi-exclamation-triangle` dégradé, `pi-times-circle` hors ligne, `pi-question-circle` inconnu), colorée par `text-success` / `text-attention` / `text-danger` / `text-fg-muted`, toujours doublée d'un texte (visible ou `sr-only`) : la couleur seule ne porte jamais l'état. »

### 12.2 `docs/specs/http-client.md`
- §3.11, ligne « Sondes », et §18 R16 : ajouter « *Tranché par la mini-spec service-status-widget (S5)* : réglage global « Actualisation des sondes » dans Réglages › Accès réseau, liste fermée {1, 2, 5, 15} min, 2 min par défaut, clé `settings` `net.probe-interval-minutes` (rythme d'affichage côté front ; les planchers Rust restent l'autorité). »
- §7.4, parenthèse « proposition pour sa mini-spec » : ajouter « *Tranché (service-status-widget S3)* : 2xx à 4xx en ligne (code affiché), 5xx et 1xx dégradé. »

### 12.3 `docs/ROADMAP.md`, phase 3
- Cocher la moitié « Statut » de « (O) Mini-specs des widgets RSS et Statut de services… » une fois cette spec acceptée.
- Remplacer « (S) Statut de services (sondes HTTP/TCP, NAS compris) » par trois lignes : « (S) Lot SW1 (spec service-status-widget) : réglage de cadence des sondes », « (S) Lot SW2 : logique du widget Statut », « (S) Lot SW3 : widget Statut des services (HTTP, TCP, Minecraft, NAS compris) ».
- Ajouter : « Vérifications manuelles M-SW-1 à M-SW-12 (Marius) ».

### 12.4 `docs/adr/001-widget-contract.md` §3.8, ligne `network`
Ajouter : « *Amendement (spec service-status-widget)* : le widget `service-status` lit la liste des cibles (`NET_ACCESS_REPOSITORY.list()`) et sonde par `ProbeService` ; il ne crée, ne modifie ni ne supprime aucune cible. »
