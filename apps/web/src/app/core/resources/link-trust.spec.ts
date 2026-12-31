import { TestBed } from '@angular/core/testing';
import { DataError } from '../../data/data-error';
import { RESOURCE_LINK_REPOSITORY } from '../../data/resources.tokens';
import { FakeResourceLinkRepository } from '../testing/fake-resource-link.repository';
import { LinkTrust } from './link-trust';

const URL_A = 'https://a.example/';

describe('LinkTrust', () => {
  let repo: FakeResourceLinkRepository;
  let trust: LinkTrust;

  beforeEach(() => {
    repo = new FakeResourceLinkRepository();
    TestBed.configureTestingModule({
      providers: [{ provide: RESOURCE_LINK_REPOSITORY, useValue: repo }],
    });
    trust = TestBed.inject(LinkTrust);
  });

  it('reads once, on the first need', async () => {
    expect(trust.choices()).toBeNull();
    expect(repo.calls.list).toBe(0);
    await expect(Promise.all([trust.lookup(URL_A), trust.lookup(URL_A)])).resolves.toEqual([
      'ask',
      'ask',
    ]);
    expect(repo.calls.list).toBe(1);
    expect(trust.choices()).toEqual([]);
  });

  it('compares the normalised address exactly', async () => {
    await repo.set(URL_A, 'trusted');
    await repo.set('https://a.example/page', 'blocked');
    await expect(trust.lookup('HTTPS://A.example')).resolves.toBe('trusted');
    await expect(trust.lookup('https://a.example/page')).resolves.toBe('blocked');
    for (const other of [
      'https://a.example/page#b',
      'https://a.example/page?x=1',
      'http://a.example/',
      'https://sub.a.example/',
      'not a url',
    ]) {
      await expect(trust.lookup(other)).resolves.toBe('ask');
    }
  });

  it('does not cache a failed read', async () => {
    await repo.set(URL_A, 'trusted');
    repo.failNext(new DataError('storage', 'no'));
    await expect(trust.lookup(URL_A)).resolves.toBe('unreadable');
    expect(trust.choices()).toBeNull();
    await expect(trust.lookup(URL_A)).resolves.toBe('trusted');
    expect(repo.calls.list).toBe(2);
  });

  it('updates the memory only after a successful write', async () => {
    await trust.load();
    repo.failNext(new DataError('forbidden', 'full'));
    await expect(trust.remember(URL_A, 'trusted')).rejects.toBeInstanceOf(DataError);
    await expect(trust.lookup(URL_A)).resolves.toBe('ask');

    await trust.remember('https://A.example', 'trusted');
    expect(repo.items.map((item) => item.url)).toEqual([URL_A]);
    await expect(trust.lookup(URL_A)).resolves.toBe('trusted');
    await trust.remember(URL_A, 'blocked');
    await expect(trust.lookup(URL_A)).resolves.toBe('blocked');
    expect(trust.choices()).toHaveLength(1);

    const id = trust.choices()![0]!.id;
    repo.failNext(new DataError('busy', 'no'));
    await expect(trust.forget(id)).rejects.toBeInstanceOf(DataError);
    await expect(trust.lookup(URL_A)).resolves.toBe('blocked');
    await trust.forget(id);
    await expect(trust.lookup(URL_A)).resolves.toBe('ask');
    expect(repo.calls.list).toBe(1);
  });

  it('is not overwritten by a read in flight when writing', async () => {
    const lookup = trust.lookup(URL_A);
    const remember = trust.remember(URL_A, 'trusted');
    await Promise.all([lookup, remember]);
    await expect(trust.lookup(URL_A)).resolves.toBe('trusted');
  });

  it('refuses to remember something that is not a web address', async () => {
    await expect(trust.remember('javascript:alert(1)', 'trusted')).rejects.toBeInstanceOf(
      DataError,
    );
    expect(repo.calls.set).toBe(0);
  });
});
