import { NetAccessError, type NetTarget } from '../../data/net-access';
import {
  buildInput,
  defaultLabelFor,
  defaultLabelOf,
  formFieldFor,
  withRefreshedDefaultLabel,
  emptyForm,
  formFromTarget,
  identityOf,
  netAccessErrorKey,
  netAccessErrorSeverity,
  targetAddress,
  type NetTargetForm,
} from './net-target-form';

function lanForm(over: Partial<NetTargetForm>): NetTargetForm {
  return { ...emptyForm('lan'), ...over };
}

function target(over: Partial<NetTarget>): NetTarget {
  return {
    id: 't1',
    kind: 'feed',
    scope: 'public',
    label: 'Label',
    url: null,
    host: 'example.com',
    port: null,
    consentedAt: '2026-12-10T10:00:00.000Z',
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
    ...over,
  };
}

describe('label with a hidden character', () => {
  it.each(['\u2028', '\u2029', '\u2060', '\u061C', '\u180E'])(
    'refuses U+%s on the label field',
    (c) => {
      const form = {
        ...emptyForm(),
        kind: 'minecraft_probe' as const,
        host: 'mc.example.com',
        port: '25565',
      };
      expect(buildInput({ ...form, label: `a${c}b` })).toEqual({ ok: false, field: 'label' });
      expect(buildInput({ ...form, label: 'Mon serveur' })).toMatchObject({ ok: true });
    },
  );
});

describe('Minecraft target', () => {
  it('builds a public input from host and port, with no URL or path', () => {
    expect(
      buildInput({
        ...emptyForm(),
        kind: 'minecraft_probe',
        host: ' mc.example.com ',
        port: '25565',
      }),
    ).toEqual({
      ok: true,
      input: { kind: 'minecraft_probe', host: 'mc.example.com', port: 25565 },
    });
    expect(buildInput({ ...emptyForm(), kind: 'minecraft_probe', port: '25565' })).toEqual({
      ok: false,
      field: 'host',
    });
    expect(
      buildInput({ ...emptyForm(), kind: 'minecraft_probe', host: 'mc.example.com', port: '0' }),
    ).toEqual({ ok: false, field: 'port' });
  });

  it('builds a LAN input from an IP literal and port, ignoring the path', () => {
    expect(
      buildInput(
        lanForm({
          ip: '192.168.0.50',
          protocol: 'minecraft',
          port: '25565',
          path: '/x',
          label: 'MC',
        }),
      ),
    ).toEqual({
      ok: true,
      input: { kind: 'minecraft_probe', host: '192.168.0.50', port: 25565, label: 'MC' },
    });
    expect(buildInput(lanForm({ ip: '', protocol: 'minecraft', port: '25565' }))).toEqual({
      ok: false,
      field: 'ip',
    });
  });

  it('round-trips a public and a LAN target through formFromTarget and buildInput', () => {
    const publicTarget = target({
      kind: 'minecraft_probe',
      host: 'mc.example.com',
      port: 25566,
    });
    expect(formFromTarget(publicTarget)).toMatchObject({
      mode: 'internet',
      kind: 'minecraft_probe',
      host: 'mc.example.com',
      port: '25566',
    });
    expect(buildInput(formFromTarget(publicTarget))).toEqual({
      ok: true,
      input: { kind: 'minecraft_probe', host: 'mc.example.com', port: 25566, label: 'Label' },
    });
    const lanTarget = target({
      kind: 'minecraft_probe',
      scope: 'lan',
      host: '192.168.0.50',
      port: 25565,
    });
    expect(formFromTarget(lanTarget)).toMatchObject({
      mode: 'lan',
      protocol: 'minecraft',
      kind: 'minecraft_probe',
      ip: '192.168.0.50',
      port: '25565',
    });
    expect(buildInput(formFromTarget(lanTarget))).toEqual({
      ok: true,
      input: { kind: 'minecraft_probe', host: '192.168.0.50', port: 25565, label: 'Label' },
    });
  });

  it('shows host:port without path, and the Minecraft protocol on the LAN', () => {
    expect(
      targetAddress(target({ kind: 'minecraft_probe', host: 'mc.example.com', port: 25565 })),
    ).toEqual({ text: 'mc.example.com:25565', protocol: null });
    expect(
      targetAddress(
        target({ kind: 'minecraft_probe', scope: 'lan', host: '192.168.0.50', port: 25565 }),
      ),
    ).toEqual({ text: '192.168.0.50:25565', protocol: 'minecraft' });
  });

  it('follows the Rust default label (domain, or ip:port on the LAN)', () => {
    expect(defaultLabelFor({ kind: 'minecraft_probe', host: 'MC.Example.com', port: 25565 })).toBe(
      'mc.example.com',
    );
    expect(defaultLabelFor({ kind: 'minecraft_probe', host: '192.168.0.50', port: 25565 })).toBe(
      '192.168.0.50:25565',
    );
    const lanTarget = target({
      kind: 'minecraft_probe',
      scope: 'lan',
      host: '192.168.0.50',
      port: 25565,
      label: '192.168.0.50:25565',
    });
    expect(
      withRefreshedDefaultLabel(lanTarget, {
        kind: 'minecraft_probe',
        host: '192.168.0.51',
        port: 25565,
        label: '192.168.0.50:25565',
      }),
    ).toEqual({
      kind: 'minecraft_probe',
      host: '192.168.0.51',
      port: 25565,
      label: '192.168.0.51:25565',
    });
  });

  it('identifies by kind, host and port', () => {
    expect(identityOf({ kind: 'minecraft_probe', host: 'a.example', port: 25565 })).toBe(
      'minecraft_probe|a.example|25565',
    );
  });
});

describe('buildInput', () => {
  it('builds a LAN HTTP probe URL with the port', () => {
    expect(buildInput(lanForm({ ip: '192.168.0.253', port: '80' }))).toEqual({
      ok: true,
      input: { kind: 'http_probe', url: 'http://192.168.0.253:80/' },
    });
  });

  it('puts an IPv6 literal between brackets, once', () => {
    const expected = { ok: true, input: { kind: 'http_probe', url: 'https://[fd00::1]:8443/x' } };
    expect(
      buildInput(lanForm({ ip: 'fd00::1', protocol: 'https', port: '8443', path: '/x' })),
    ).toEqual(expected);
    expect(
      buildInput(lanForm({ ip: '[fd00::1]', protocol: 'https', port: '8443', path: '/x' })),
    ).toEqual(expected);
  });

  it('defaults the path to / and adds the missing leading slash', () => {
    const url = (path: string) => {
      const result = buildInput(lanForm({ ip: '10.0.0.2', port: '8080', path }));
      return result.ok && result.input.kind === 'http_probe' ? result.input.url : null;
    };
    expect(url('')).toBe('http://10.0.0.2:8080/');
    expect(url('  ')).toBe('http://10.0.0.2:8080/');
    expect(url('status?a=1')).toBe('http://10.0.0.2:8080/status?a=1');
  });

  it('builds a TCP probe from host and port, without a path', () => {
    expect(
      buildInput(lanForm({ ip: '192.168.0.253', protocol: 'tcp', port: '22', path: '/x' })),
    ).toEqual({ ok: true, input: { kind: 'tcp_probe', host: '192.168.0.253', port: 22 } });
  });

  it('builds the internet forms and trims', () => {
    expect(
      buildInput({
        ...emptyForm(),
        kind: 'feed',
        url: ' https://hypixel.net/x.rss ',
        label: ' SB ',
      }),
    ).toEqual({ ok: true, input: { kind: 'feed', url: 'https://hypixel.net/x.rss', label: 'SB' } });
    expect(buildInput({ ...emptyForm(), kind: 'http_probe', url: 'https://a.example/' })).toEqual({
      ok: true,
      input: { kind: 'http_probe', url: 'https://a.example/' },
    });
    expect(
      buildInput({ ...emptyForm(), kind: 'tcp_probe', host: 'a.example', port: '443' }),
    ).toEqual({
      ok: true,
      input: { kind: 'tcp_probe', host: 'a.example', port: 443 },
    });
  });

  it('never produces a scope key and omits an empty label', () => {
    const result = buildInput(lanForm({ ip: '10.0.0.2', label: '  ' }));
    expect(result.ok && Object.keys(result.input).sort()).toEqual(['kind', 'url']);
  });

  it('reports the field it cannot build', () => {
    expect(buildInput(emptyForm())).toEqual({ ok: false, field: 'url' });
    expect(buildInput({ ...emptyForm(), kind: 'tcp_probe' })).toEqual({ ok: false, field: 'host' });
    expect(buildInput({ ...emptyForm(), kind: 'tcp_probe', host: 'a.example', port: '0' })).toEqual(
      {
        ok: false,
        field: 'port',
      },
    );
    expect(buildInput(lanForm({}))).toEqual({ ok: false, field: 'ip' });
    expect(buildInput(lanForm({ ip: '10.0.0.2', port: '8o' }))).toEqual({
      ok: false,
      field: 'port',
    });
    expect(buildInput(lanForm({ ip: '10.0.0.2', port: '65536' }))).toEqual({
      ok: false,
      field: 'port',
    });
  });
});

describe('formFromTarget (inverse analysis)', () => {
  it('reads a LAN HTTP target', () => {
    const form = formFromTarget(
      target({
        kind: 'http_probe',
        scope: 'lan',
        url: 'http://192.168.0.253/',
        host: '192.168.0.253',
      }),
    );
    expect(form).toMatchObject({
      mode: 'lan',
      protocol: 'http',
      ip: '192.168.0.253',
      port: '80',
      path: '/',
      label: 'Label',
    });
  });

  it('reads HTTPS, an explicit port, a path with query, and IPv6', () => {
    expect(
      formFromTarget(
        target({
          kind: 'http_probe',
          scope: 'lan',
          url: 'https://[fd00::1]/a/b?c=1',
          host: 'fd00::1',
        }),
      ),
    ).toMatchObject({ protocol: 'https', ip: 'fd00::1', port: '443', path: '/a/b?c=1' });
    expect(
      formFromTarget(
        target({
          kind: 'http_probe',
          scope: 'lan',
          url: 'http://10.0.0.2:8080/',
          host: '10.0.0.2',
        }),
      ),
    ).toMatchObject({ port: '8080' });
  });

  it('reads a LAN TCP target and public targets', () => {
    expect(
      formFromTarget(target({ kind: 'tcp_probe', scope: 'lan', host: '10.0.0.2', port: 22 })),
    ).toMatchObject({ mode: 'lan', protocol: 'tcp', ip: '10.0.0.2', port: '22' });
    expect(
      formFromTarget(target({ kind: 'tcp_probe', host: 'a.example', port: 443 })),
    ).toMatchObject({ mode: 'internet', kind: 'tcp_probe', host: 'a.example', port: '443' });
    expect(formFromTarget(target({ kind: 'feed', url: 'https://a.example/rss' }))).toMatchObject({
      mode: 'internet',
      kind: 'feed',
      url: 'https://a.example/rss',
    });
  });

  it('round-trips to the same identity', () => {
    const lan = target({
      kind: 'http_probe',
      scope: 'lan',
      url: 'http://192.168.0.253:80/',
      host: '192.168.0.253',
    });
    const result = buildInput(formFromTarget(lan));
    expect(result.ok && identityOf(result.input)).toBe(
      identityOf({ kind: 'http_probe', url: 'http://192.168.0.253:80/' }),
    );
  });
});

describe('targetAddress', () => {
  it('shows the URL, host:port, or ip:port with the protocol on the LAN', () => {
    expect(targetAddress(target({ kind: 'feed', url: 'https://a.example/rss' }))).toEqual({
      text: 'https://a.example/rss',
      protocol: null,
    });
    expect(targetAddress(target({ kind: 'tcp_probe', host: 'a.example', port: 22 }))).toEqual({
      text: 'a.example:22',
      protocol: null,
    });
    expect(
      targetAddress(
        target({
          kind: 'http_probe',
          scope: 'lan',
          url: 'http://192.168.0.253/',
          host: '192.168.0.253',
        }),
      ),
    ).toEqual({ text: '192.168.0.253:80', protocol: 'http' });
    expect(
      targetAddress(target({ kind: 'tcp_probe', scope: 'lan', host: '192.168.0.253', port: 22 })),
    ).toEqual({ text: '192.168.0.253:22', protocol: 'tcp' });
  });
});

describe('error display', () => {
  const error = (kind: ConstructorParameters<typeof NetAccessError>[0], reason?: 'scheme') =>
    new NetAccessError(kind, 'x', { reason });

  it('maps every kind to a translation key', () => {
    expect(netAccessErrorKey(error('forbidden_url', 'scheme'))).toBe(
      'netAccess.errors.forbiddenUrl.scheme',
    );
    expect(netAccessErrorKey(error('forbidden_url'))).toBe('netAccess.errors.forbiddenUrl.invalid');
    expect(netAccessErrorKey(error('dialog_busy'))).toBe('netAccess.errors.dialogBusy');
    expect(netAccessErrorKey(error('window_hidden'))).toBe('netAccess.errors.windowHidden');
    expect(netAccessErrorKey(error('declined'))).toBe('netAccess.errors.declined');
    expect(netAccessErrorKey(error('blocked'))).toBe('netAccess.errors.unknown');
    expect(netAccessErrorKey(new Error('x'))).toBe('netAccess.errors.unknown');
  });

  it('shows a refusal as neutral and a busy dialog as a retry hint', () => {
    expect(netAccessErrorSeverity(error('declined'))).toBe('info');
    expect(netAccessErrorSeverity(error('dialog_busy'))).toBe('attention');
    expect(netAccessErrorSeverity(error('window_hidden'))).toBe('attention');
    expect(netAccessErrorSeverity(error('dns'))).toBe('danger');
  });
});

describe('form refinements', () => {
  it('refuses an emptied label when asked to (editing)', () => {
    expect(
      buildInput({ ...emptyForm(), url: 'https://a.example/', label: ' ' }, { requireLabel: true }),
    ).toEqual({
      ok: false,
      field: 'label',
    });
    expect(buildInput({ ...emptyForm(), url: 'https://a.example/' })).toMatchObject({ ok: true });
  });

  it.each(['10.0.0.2/x', '10.0.0.2?a', '10.0.0.2#a', 'me@10.0.0.2', '10.0.0. 2'])(
    'refuses %s as a LAN address',
    (ip) => {
      expect(buildInput(lanForm({ ip }))).toEqual({ ok: false, field: 'ip' });
    },
  );

  it('keeps the kind of an edited LAN probe, never the "feed" default', () => {
    expect(
      formFromTarget(
        target({ kind: 'http_probe', scope: 'lan', url: 'http://10.0.0.2/', host: '10.0.0.2' }),
      ).kind,
    ).toBe('http_probe');
    expect(
      formFromTarget(target({ kind: 'tcp_probe', scope: 'lan', host: '10.0.0.2', port: 22 })).kind,
    ).toBe('tcp_probe');
  });

  it.each([
    [
      'IPv6 https with path and query',
      { kind: 'http_probe', scope: 'lan', url: 'https://[fd00::1]:8443/a/b?c=1', host: 'fd00::1' },
      { kind: 'http_probe', url: 'https://[fd00::1]:8443/a/b?c=1', label: 'Label' },
    ],
    [
      'LAN TCP',
      { kind: 'tcp_probe', scope: 'lan', host: '192.168.0.253', port: 22 },
      { kind: 'tcp_probe', host: '192.168.0.253', port: 22, label: 'Label' },
    ],
    [
      'public TCP',
      { kind: 'tcp_probe', host: 'a.example', port: 443 },
      { kind: 'tcp_probe', host: 'a.example', port: 443, label: 'Label' },
    ],
    [
      'feed',
      { kind: 'feed', url: 'https://a.example/rss?x=1' },
      { kind: 'feed', url: 'https://a.example/rss?x=1', label: 'Label' },
    ],
    [
      'public http_probe',
      { kind: 'http_probe', url: 'https://a.example/status' },
      { kind: 'http_probe', url: 'https://a.example/status', label: 'Label' },
    ],
  ] as const)('round trip: %s', (_name, over, expected) => {
    expect(buildInput(formFromTarget(target(over)))).toEqual({ ok: true, input: expected });
  });
});

describe('default label (Rust effective_label)', () => {
  const lan = target({
    kind: 'http_probe',
    scope: 'lan',
    url: 'http://192.168.0.253/',
    host: '192.168.0.253',
    label: '192.168.0.253:80',
  });

  it('knows the label Rust gives a target without one', () => {
    expect(defaultLabelOf(lan)).toBe('192.168.0.253:80');
    expect(
      defaultLabelOf(target({ kind: 'tcp_probe', scope: 'lan', host: 'fd00::1', port: 22 })),
    ).toBe('[fd00::1]:22');
    expect(defaultLabelOf(target({ host: 'hypixel.net', url: 'https://hypixel.net/x' }))).toBe(
      'hypixel.net',
    );
  });

  it('computes the new default only where the result is certain', () => {
    expect(defaultLabelFor({ kind: 'http_probe', url: 'http://192.168.0.253:8080/x' })).toBe(
      '192.168.0.253:8080',
    );
    expect(defaultLabelFor({ kind: 'http_probe', url: 'https://10.0.0.2/' })).toBe('10.0.0.2:443');
    expect(defaultLabelFor({ kind: 'tcp_probe', host: '192.168.1.5', port: 22 })).toBe(
      '192.168.1.5:22',
    );
    expect(defaultLabelFor({ kind: 'feed', url: 'https://Hypixel.NET./rss' })).toBe('hypixel.net');
    expect(defaultLabelFor({ kind: 'tcp_probe', host: 'MC.Hypixel.net.', port: 25565 })).toBe(
      'mc.hypixel.net',
    );
    // Not guaranteed: IPv6, public IP literal, numeric host, internationalised TCP host.
    expect(defaultLabelFor({ kind: 'http_probe', url: 'http://[fd00::1]/' })).toBeNull();
    expect(defaultLabelFor({ kind: 'http_probe', url: 'https://8.8.8.8/' })).toBeNull();
    expect(defaultLabelFor({ kind: 'tcp_probe', host: '2130706433', port: 22 })).toBeNull();
    expect(defaultLabelFor({ kind: 'tcp_probe', host: 'bücher.example', port: 22 })).toBeNull();
  });

  it('replaces a stale default label, and only that', () => {
    const next = {
      kind: 'http_probe',
      url: 'http://192.168.0.253:8080/',
      label: '192.168.0.253:80',
    } as const;
    expect(withRefreshedDefaultLabel(lan, next)).toEqual({ ...next, label: '192.168.0.253:8080' });
    expect(withRefreshedDefaultLabel(lan, { ...next, label: 'Mon NAS' })).toEqual({
      ...next,
      label: 'Mon NAS',
    });
    expect(
      withRefreshedDefaultLabel(lan, {
        kind: 'http_probe',
        url: 'http://[fd00::1]/',
        label: '192.168.0.253:80',
      }).label,
    ).toBe('192.168.0.253:80');
  });
});

describe('formFieldFor', () => {
  it('reflects a Rust field on the field the form has', () => {
    expect(formFieldFor(emptyForm(), 'url')).toBe('url');
    expect(formFieldFor({ ...emptyForm(), kind: 'tcp_probe' }, 'host')).toBe('host');
    expect(formFieldFor(emptyForm('lan'), 'url')).toBe('ip');
    expect(formFieldFor(emptyForm('lan'), 'host')).toBe('ip');
    expect(formFieldFor(emptyForm('lan'), 'port')).toBe('port');
    expect(formFieldFor(emptyForm(), 'port')).toBeNull();
    expect(formFieldFor(emptyForm(), 'label')).toBe('label');
    expect(formFieldFor(emptyForm(), 'id')).toBeNull();
    expect(formFieldFor(emptyForm(), undefined)).toBeNull();
  });
});
