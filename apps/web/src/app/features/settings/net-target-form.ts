import { HIDDEN_CHARS, hbTrim } from '../../core/text';
import {
  NetAccessError,
  type NetAccessErrorKind,
  type NetTarget,
  type NetTargetInput,
} from '../../data/net-access';

// Pure helpers of the "Accès réseau" form (spec http-client §5.7, §5.8). The front builds the input
// and never decides anything else: Rust revalidates everything and deduces the scope.

export type NetFormMode = 'internet' | 'lan';
export type NetFormKind = 'feed' | 'http_probe' | 'tcp_probe' | 'minecraft_probe';
export type NetLanProtocol = 'http' | 'https' | 'tcp' | 'minecraft';
export type NetFormField = 'url' | 'host' | 'ip' | 'port' | 'path' | 'label';

/** Raw values of the form: every field is the text typed by the user. */
export interface NetTargetForm {
  readonly mode: NetFormMode;
  /** Internet mode only. */
  readonly kind: NetFormKind;
  readonly url: string;
  readonly host: string;
  readonly ip: string;
  readonly port: string;
  /** LAN mode only. */
  readonly protocol: NetLanProtocol;
  readonly path: string;
  readonly label: string;
}

export const DEFAULT_PATH = '/';
export const DEFAULT_LAN_PORT = '80';
export const DEFAULT_MINECRAFT_PORT = '25565';

export function emptyForm(mode: NetFormMode = 'internet'): NetTargetForm {
  return {
    mode,
    kind: 'feed',
    url: '',
    host: '',
    ip: '',
    port: mode === 'lan' ? DEFAULT_LAN_PORT : '',
    protocol: 'http',
    path: DEFAULT_PATH,
    label: '',
  };
}

export type BuildResult =
  | { readonly ok: true; readonly input: NetTargetInput }
  | { readonly ok: false; readonly field: NetFormField };

function parsePort(text: string): number | null {
  const trimmed = hbTrim(text);
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  const port = Number(trimmed);
  return port >= 1 && port <= 65535 ? port : null;
}

/** `[::1]` for an IPv6 literal, the text unchanged otherwise. */
function hostForUrl(ip: string): string {
  return ip.includes(':') && !ip.startsWith('[') ? `[${ip}]` : ip;
}

function normalizePath(path: string): string {
  const trimmed = hbTrim(path);
  if (trimmed === '') return DEFAULT_PATH;
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function withLabel<T extends NetTargetInput>(input: T, label: string): T {
  const trimmed = hbTrim(label);
  return trimmed === '' ? input : { ...input, label: trimmed };
}

export interface BuildOptions {
  /** Editing: an emptied label is refused (Rust keeps the old one only when none is sent). */
  readonly requireLabel?: boolean;
}

/** Characters that turn a typed "IP" into something else once put in a URL. */
const NOT_AN_IP = /[/?#@\s]/;

/** Form to the Rust input. Only what cannot be built (empty field, unusable port) is refused here. */
export function buildInput(form: NetTargetForm, options: BuildOptions = {}): BuildResult {
  const label = hbTrim(form.label);
  if ((options.requireLabel === true && label === '') || HIDDEN_CHARS.test(label)) {
    return { ok: false, field: 'label' };
  }
  if (form.mode === 'lan') {
    const ip = hbTrim(form.ip);
    if (ip === '' || NOT_AN_IP.test(ip)) return { ok: false, field: 'ip' };
    const port = parsePort(form.port);
    if (port === null) return { ok: false, field: 'port' };
    if (form.protocol === 'tcp' || form.protocol === 'minecraft') {
      const kind = form.protocol === 'tcp' ? 'tcp_probe' : 'minecraft_probe';
      return { ok: true, input: withLabel({ kind, host: ip, port }, form.label) };
    }
    const url = `${form.protocol}://${hostForUrl(ip)}:${port}${normalizePath(form.path)}`;
    return { ok: true, input: withLabel({ kind: 'http_probe', url }, form.label) };
  }
  if (form.kind === 'feed' || form.kind === 'http_probe') {
    const url = hbTrim(form.url);
    if (url === '') return { ok: false, field: 'url' };
    return { ok: true, input: withLabel({ kind: form.kind, url }, form.label) };
  }
  const host = hbTrim(form.host);
  if (host === '') return { ok: false, field: 'host' };
  const port = parsePort(form.port);
  if (port === null) return { ok: false, field: 'port' };
  return { ok: true, input: withLabel({ kind: form.kind, host, port }, form.label) };
}

/** What identifies the contacted thing: the input without its label. */
export function identityOf(input: NetTargetInput): string {
  return input.kind === 'feed' || input.kind === 'http_probe'
    ? `${input.kind}|${input.url}`
    : `${input.kind}|${input.host}|${input.port}`;
}

/** Inverse analysis: a stored target to the form that would build it back. */
export function formFromTarget(target: NetTarget): NetTargetForm {
  const base = { ...emptyForm(), label: target.label };
  if (target.kind === 'tcp_probe' || target.kind === 'minecraft_probe') {
    const port = String(target.port ?? '');
    return target.scope === 'lan'
      ? {
          ...base,
          mode: 'lan',
          kind: target.kind,
          protocol: target.kind === 'tcp_probe' ? 'tcp' : 'minecraft',
          ip: target.host,
          port,
        }
      : { ...base, mode: 'internet', kind: target.kind, host: target.host, port };
  }
  const url = target.url ?? '';
  if (target.scope === 'lan' && target.kind === 'http_probe') {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        const protocol: NetLanProtocol = parsed.protocol === 'https:' ? 'https' : 'http';
        return {
          ...base,
          mode: 'lan',
          kind: target.kind,
          protocol,
          ip: parsed.hostname.replace(/^\[|\]$/g, ''),
          port: parsed.port === '' ? (protocol === 'https' ? '443' : '80') : parsed.port,
          path: `${parsed.pathname}${parsed.search}`,
        };
      }
    } catch {
      // Not a parsable URL: edited as plain text below.
    }
  }
  return { ...base, mode: 'internet', kind: target.kind, url };
}

export interface TargetAddress {
  /** URL, `host:port`, or `ip:port` (with the path when it is not `/`) for the local network. */
  readonly text: string;
  /** Protocol shown after the address, for the local network only. */
  readonly protocol: NetLanProtocol | null;
}

/** Address shown in the list (§5.7). */
export function targetAddress(target: NetTarget): TargetAddress {
  const form = formFromTarget(target);
  if (form.mode === 'lan') {
    const path =
      form.protocol === 'tcp' || form.protocol === 'minecraft' || form.path === DEFAULT_PATH
        ? ''
        : form.path;
    return { text: `${hostForUrl(form.ip)}:${form.port}${path}`, protocol: form.protocol };
  }
  if (target.kind === 'tcp_probe' || target.kind === 'minecraft_probe') {
    return { text: `${hostForUrl(target.host)}:${target.port ?? ''}`, protocol: null };
  }
  return { text: target.url ?? target.host, protocol: null };
}

// ---- Error display -------------------------------------------------------------------------

const REASON_KEYS = {
  invalid: 'invalid',
  scheme: 'scheme',
  credentials: 'credentials',
  too_long: 'tooLong',
  port: 'port',
  local_name: 'localName',
  single_label: 'singleLabel',
  lan_not_allowed: 'lanNotAllowed',
} as const;

const ERROR_KEYS: Readonly<Record<Exclude<NetAccessErrorKind, 'forbidden_url'>, string>> = {
  invalid_input: 'invalidInput',
  forbidden_address: 'forbiddenAddress',
  private_name: 'privateName',
  dns: 'dns',
  already_exists: 'alreadyExists',
  limit_reached: 'limitReached',
  declined: 'declined',
  dialog_busy: 'dialogBusy',
  window_hidden: 'windowHidden',
  wrong_kind: 'wrongKind',
  not_found: 'notFound',
  busy: 'busy',
  unavailable: 'unavailable',
  storage: 'storage',
  corrupt_data: 'storage',
  // Kinds of the feed and probe commands: not produced by these commands.
  client_unavailable: 'unknown',
  network: 'unknown',
  timeout: 'unknown',
  upstream_status: 'unknown',
  blocked: 'unknown',
  too_many_redirects: 'unknown',
  insecure_redirect: 'unknown',
  too_large: 'unknown',
  not_a_feed: 'unknown',
  invalid_response: 'unknown',
  throttled: 'unknown',
  unknown: 'unknown',
};

/** i18n key (`netAccess.errors.…`) of an error. */
export function netAccessErrorKey(error: unknown): string {
  if (!(error instanceof NetAccessError)) return 'netAccess.errors.unknown';
  if (error.kind === 'forbidden_url') {
    return `netAccess.errors.forbiddenUrl.${REASON_KEYS[error.reason ?? 'invalid']}`;
  }
  return `netAccess.errors.${ERROR_KEYS[error.kind]}`;
}

export type NetErrorSeverity = 'info' | 'attention' | 'danger';

/** `declined` is a choice, not a failure; `dialog_busy` and `window_hidden` only ask to retry. */
export function netAccessErrorSeverity(error: unknown): NetErrorSeverity {
  if (!(error instanceof NetAccessError)) return 'danger';
  if (error.kind === 'declined') return 'info';
  if (error.kind === 'dialog_busy' || error.kind === 'window_hidden') return 'attention';
  return 'danger';
}

// ---- Default label (spec §5.2: the displayed host, `IP:port` on the local network) ---------------

const RFC1918 =
  /^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

/** Label Rust gives a stored target that had none (`effective_label`). */
export function defaultLabelOf(target: NetTarget): string {
  if (target.scope !== 'lan') return target.host;
  const form = formFromTarget(target);
  return `${hostForUrl(form.ip)}:${form.port}`;
}

/**
 * Default label Rust would give this input, or null when the exact result cannot be guaranteed.
 * Sure cases: a domain name (lowercase ASCII, no trailing dot; public), or an RFC 1918 IPv4 literal
 * (`ip:port`; local). Not guaranteed, hence null: IPv6, other IP literals (their scope depends on
 * Rust's classification), internationalised names on a TCP host, numeric hosts that a URL parser
 * rewrites.
 */
export function defaultLabelFor(input: NetTargetInput): string | null {
  let host: string;
  let port: string;
  if (input.kind === 'feed' || input.kind === 'http_probe') {
    let url: URL;
    try {
      url = new URL(input.url.trim());
    } catch {
      return null;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    host = url.hostname;
    port = url.port === '' ? (url.protocol === 'https:' ? '443' : '80') : url.port;
  } else {
    host = input.host.trim().toLowerCase();
    port = String(input.port);
    if (!/^[a-z0-9.-]+$/.test(host)) return null;
  }
  host = host.replace(/\.+$/, '');
  if (RFC1918.test(host)) return `${host}:${port}`;
  const lastLabel = host.split('.').at(-1) ?? '';
  return DOMAIN.test(host) && /[a-z]/.test(lastLabel) ? host : null;
}

/**
 * Update input: when the label is still the (now stale) default of the edited target, the new
 * default replaces it, like a target added without label. Otherwise unchanged.
 */
export function withRefreshedDefaultLabel(
  editing: NetTarget,
  input: NetTargetInput,
): NetTargetInput {
  if (input.label === undefined || input.label !== defaultLabelOf(editing)) return input;
  const next = defaultLabelFor(input);
  return next === null ? input : { ...input, label: next };
}

/** Form field that shows a Rust `invalid_input { field }`, when the form has one. */
export function formFieldFor(
  form: NetTargetForm,
  rustField: string | undefined,
): NetFormField | null {
  switch (rustField) {
    case 'label':
      return 'label';
    case 'port':
      return form.mode === 'lan' || form.kind === 'tcp_probe' || form.kind === 'minecraft_probe'
        ? 'port'
        : null;
    case 'url':
    case 'host':
      if (form.mode === 'lan') return 'ip';
      return form.kind === 'tcp_probe' || form.kind === 'minecraft_probe' ? 'host' : 'url';
    default:
      return null;
  }
}
