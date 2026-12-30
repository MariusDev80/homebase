import { ApplicationInitStatus } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideAppI18n } from '../../../core/i18n';
import { LinkTrust, RESOURCES_CONTEXT, type LinkVerdict } from '../../../core/resources/link-trust';
import { UrlOpener } from '../../../core/system/url-opener';
import { FakeResourceLinkRepository } from '../../../core/testing/fake-resource-link.repository';
import { DataError } from '../../../data/data-error';
import { RESOURCE_LINK_REPOSITORY } from '../../../data/resources.tokens';
import { ExternalLinkDialogComponent, OPEN_ARM_DELAY_MS } from './external-link-dialog.component';

const URL_A = 'https://a.example/page?x=1#b';

describe('ExternalLinkDialogComponent', () => {
  let repo: FakeResourceLinkRepository;
  let open: ReturnType<typeof vi.fn>;
  let fixture: ComponentFixture<ExternalLinkDialogComponent>;
  let closed: number;
  let link: HTMLElement;

  beforeEach(() => {
    repo = new FakeResourceLinkRepository();
    open = vi.fn().mockResolvedValue(undefined);
    closed = 0;
    link = document.createElement('span');
    link.tabIndex = 0;
    document.body.appendChild(link);
  });

  afterEach(() => {
    fixture?.destroy();
    link.remove();
    vi.useRealTimers();
  });

  async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(0);
    }
    fixture.detectChanges();
  }

  async function show(
    options: {
      url?: string;
      text?: string;
      verdict?: Exclude<LinkVerdict, 'trusted'>;
      armed?: boolean;
    } = {},
  ): Promise<void> {
    TestBed.configureTestingModule({
      providers: [
        provideAppI18n(),
        { provide: RESOURCE_LINK_REPOSITORY, useValue: repo },
        { provide: UrlOpener, useValue: { open } },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    link.focus();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fixture = TestBed.createComponent(ExternalLinkDialogComponent);
    fixture.componentRef.setInput('url', options.url ?? URL_A);
    fixture.componentRef.setInput('text', options.text ?? 'Un texte');
    fixture.componentRef.setInput('verdict', options.verdict ?? 'ask');
    fixture.componentInstance.closed.subscribe(() => closed++);
    await settle();
    if (options.armed !== false) {
      await vi.advanceTimersByTimeAsync(OPEN_ARM_DELAY_MS);
      await settle();
    }
  }

  const find = <T extends HTMLElement>(id: string): T | null =>
    document.body.querySelector<T>(`[data-testid="${id}"]`);
  const text = (id: string): string | undefined => find(id)?.textContent?.trim();
  const dialog = (): HTMLElement => document.body.querySelector<HTMLElement>('.p-dialog')!;

  async function click(id: string): Promise<void> {
    find(id)!.click();
    await settle();
  }

  const escape = async (): Promise<void> => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
  };

  const remembered = () => repo.items.map((item) => [item.url, item.choice]);

  describe('choices (RD10)', () => {
    it('unchecked, open: opens and remembers nothing', async () => {
      await show();
      expect(text('link-open')).toBe('Ouvrir');
      await click('link-open');
      expect(open).toHaveBeenCalledExactlyOnceWith(RESOURCES_CONTEXT, URL_A);
      expect(remembered()).toEqual([]);
      expect(closed).toBe(1);
    });

    it('unchecked, cancel: neither opens nor remembers', async () => {
      await show();
      expect(text('link-cancel')).toBe('Annuler');
      await click('link-cancel');
      expect(open).not.toHaveBeenCalled();
      expect(repo.calls.set).toBe(0);
      expect(closed).toBe(1);
    });

    it('checked, trust: opens and remembers trusted', async () => {
      await show();
      await click('link-remember');
      expect(text('link-open')).toBe('Ouvrir et faire confiance');
      await click('link-open');
      expect(open).toHaveBeenCalledExactlyOnceWith(RESOURCES_CONTEXT, URL_A);
      expect(remembered()).toEqual([[URL_A, 'trusted']]);
      expect(closed).toBe(1);
    });

    it('checked, block: does not open and remembers blocked', async () => {
      await show();
      await click('link-remember');
      expect(text('link-cancel')).toBe('Ne pas ouvrir et bloquer');
      await click('link-cancel');
      expect(open).not.toHaveBeenCalled();
      expect(remembered()).toEqual([[URL_A, 'blocked']]);
      expect(closed).toBe(1);
    });

    it.each([false, true])('Escape (checked: %s): neither opens nor remembers', async (checked) => {
      await show();
      if (checked) await click('link-remember');
      await escape();
      expect(open).not.toHaveBeenCalled();
      expect(repo.calls.set).toBe(0);
      expect(closed).toBe(1);
    });
  });

  it('names the focusable area of the address', async () => {
    await show();
    const area = document.querySelector('[data-testid="link-address"]')!.parentElement!;
    expect(area.getAttribute('role')).toBe('group');
    const label = document.getElementById(area.getAttribute('aria-labelledby')!);
    expect(label?.textContent?.trim()).toBe('Adresse');
  });

  it('starts unchecked and has no close cross', async () => {
    await show();
    expect(find<HTMLInputElement>('link-remember')!.checked).toBe(false);
    expect(document.body.querySelector('.p-dialog-close-button')).toBeNull();
  });

  it('keeps "open" disabled during the first 500 ms', async () => {
    await show({ armed: false });
    expect(find<HTMLButtonElement>('link-open')!.disabled).toBe(true);
    await click('link-open');
    expect(open).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(OPEN_ARM_DELAY_MS);
    await settle();
    expect(find<HTMLButtonElement>('link-open')!.disabled).toBe(false);
  });

  it('focuses "cancel", traps the focus and gives it back to the link', async () => {
    await show();
    expect(document.activeElement).toBe(find('link-cancel'));
    expect(document.body.querySelector('[data-p-hidden-focusable="true"]')).not.toBeNull();
    fixture.destroy();
    expect(document.activeElement).toBe(link);
  });

  describe('blocked mode', () => {
    it('only offers to close, with the focus on it', async () => {
      await show({ verdict: 'blocked' });
      expect(dialog().textContent).toContain('Vous avez bloqué ce lien');
      expect(find('link-open')).toBeNull();
      expect(find('link-remember')).toBeNull();
      expect(text('link-address')).toBe(URL_A);
      expect(document.activeElement).toBe(find('link-close'));
      await click('link-close');
      expect(open).not.toHaveBeenCalled();
      expect(closed).toBe(1);
    });

    it('opens once after a change of mind, leaving the link blocked', async () => {
      await repo.set(URL_A, 'blocked');
      await show({ verdict: 'blocked' });
      await click('link-change-mind');
      expect(document.activeElement).toBe(find('link-cancel'));
      // The second click of a double click lands on "open": still disabled.
      expect(find<HTMLButtonElement>('link-open')!.disabled).toBe(true);
      expect(remembered()).toEqual([[URL_A, 'blocked']]);
      await vi.advanceTimersByTimeAsync(OPEN_ARM_DELAY_MS);
      await settle();
      await click('link-open');
      expect(open).toHaveBeenCalledOnce();
      expect(remembered()).toEqual([[URL_A, 'blocked']]);
    });

    it('trusts the link after a change of mind with the box checked', async () => {
      await repo.set(URL_A, 'blocked');
      await show({ verdict: 'blocked' });
      await click('link-change-mind');
      await vi.advanceTimersByTimeAsync(OPEN_ARM_DELAY_MS);
      await click('link-remember');
      await click('link-open');
      expect(remembered()).toEqual([[URL_A, 'trusted']]);
    });
  });

  it('says that the choices are unreadable', async () => {
    await show({ verdict: 'unreadable' });
    expect(text('link-unreadable')).toContain('illisibles');
    expect(find('link-open')).not.toBeNull();
  });

  describe('failures', () => {
    it('opens anyway when remembering fails, and says so', async () => {
      await show();
      await click('link-remember');
      repo.failNext(new DataError('unavailable', 'restore pending'));
      await click('link-open');
      expect(open).toHaveBeenCalledOnce();
      expect(text('link-error')).toBe("Lien ouvert, mais votre choix n'a pas été gardé");
      expect(closed).toBe(0);
      expect(find('link-open')).toBeNull();
      expect(document.activeElement).toBe(find('link-close'));
      await click('link-close');
      expect(closed).toBe(1);
    });

    it('points to the settings when the ceiling is reached', async () => {
      await show();
      await click('link-remember');
      repo.failNext(new DataError('forbidden', 'limit'));
      await click('link-cancel');
      const errors = dialog().textContent;
      expect(errors).toContain("Votre choix n'a pas été gardé");
      expect(errors).toContain('Réglages');
      expect(open).not.toHaveBeenCalled();
    });

    it('keeps the requested trust when opening fails', async () => {
      open.mockRejectedValue(new Error('no browser'));
      await show();
      await click('link-remember');
      await click('link-open');
      expect(text('link-error')).toBe("Impossible d'ouvrir le lien");
      expect(remembered()).toEqual([[URL_A, 'trusted']]);
      expect(closed).toBe(0);
    });
  });

  describe('what is shown', () => {
    it.each([
      // X29: the first "a" is cyrillic.
      ['https://\u0430pple.example/', 'x', true],
      // X30: the text claims another address.
      ['https://evil.example/', 'https://banque.example/', false],
      // X31
      ['https://evil.example\\@banque.example/', 'x', false],
      ['https://banque.example.evil.example/#banque.example', 'x', false],
    ])('shows and opens the normalised address of %s', async (url, linkText, unusual) => {
      const parsed = new URL(url);
      await show({ url, text: linkText });
      expect(text('link-host')).toBe(parsed.host);
      expect(text('link-address')).toBe(parsed.href);
      expect(text('link-text')).toBe(linkText);
      expect(find('link-unusual-host') !== null).toBe(unusual);
      await click('link-open');
      expect(open).toHaveBeenCalledExactlyOnceWith(RESOURCES_CONTEXT, parsed.href);
    });

    it('shows the punycode host with its port', async () => {
      await show({ url: 'https://\u0430pple.example:8443/' });
      expect(text('link-host')).toMatch(/^xn--[a-z0-9-]+\.example:8443$/);
    });

    it('removes the hidden characters of the link text (X32) and caps it', async () => {
      await show({ text: `a\u202Eb\u200Bc\nd ${'z'.repeat(300)}` });
      const shown = text('link-text')!;
      expect(shown.startsWith('abc d zzz')).toBe(true);
      expect(shown).toHaveLength(200);
    });

    it.each([URL_A, '', '\u200B'])('shows no link text for %j', async (linkText) => {
      await show({ text: linkText });
      expect(find('link-text')).toBeNull();
    });

    it('renders the text as text, never as markup', async () => {
      await show({ text: '<img src=x onerror=alert(1)>' });
      expect(text('link-text')).toBe('<img src=x onerror=alert(1)>');
      expect(find('link-text')!.querySelector('img')).toBeNull();
    });
  });

  it('forgetting is visible to the next lookup', async () => {
    await show();
    await click('link-remember');
    await click('link-open');
    const trust = TestBed.inject(LinkTrust);
    await expect(trust.lookup(URL_A)).resolves.toBe('trusted');
  });
});
