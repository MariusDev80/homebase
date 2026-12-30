import { PendingWrites } from '../../core/widgets';
import { DataError, type DataErrorKind } from '../../data';
import type { ResourceArticle, ResourceArticleInput } from '../../data/resources';
import { ARTICLE_SAVE_DEBOUNCE_MS, ArticleDraft } from './article-draft';

const ID = '00000000-0000-4000-8000-000000000001';
const ARTICLE: ResourceArticle = {
  id: ID,
  title: 'Titre',
  body: 'corps',
  categoryId: null,
  tags: [],
  images: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const failure = (kind: DataErrorKind) => new DataError(kind, 'failed');

describe('ArticleDraft', () => {
  let writes: ResourceArticleInput[];
  let pending: { resolve: () => void; reject: (error: unknown) => void }[];
  let manual: boolean;
  let inFlight: number;
  let maxInFlight: number;
  let nextFailure: unknown;
  let pendingWrites: PendingWrites;
  let draft: ArticleDraft;

  const write = async (_id: string, input: ResourceArticleInput): Promise<void> => {
    writes.push(input);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (nextFailure !== undefined) {
        const error = nextFailure;
        nextFailure = undefined;
        throw error;
      }
      if (manual) {
        await new Promise<void>((resolve, reject) => pending.push({ resolve, reject }));
      }
    } finally {
      inFlight--;
    }
  };
  const wait = (ms = ARTICLE_SAVE_DEBOUNCE_MS) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(() => {
    vi.useFakeTimers();
    writes = [];
    pending = [];
    manual = false;
    inFlight = 0;
    maxInFlight = 0;
    nextFailure = undefined;
    pendingWrites = new PendingWrites();
    draft = new ArticleDraft(ID, ARTICLE, write, pendingWrites);
  });

  afterEach(() => vi.useRealTimers());

  it('saves once, one second after the last keystroke', async () => {
    draft.setBody('a');
    await wait(900);
    draft.setBody('ab');
    await wait(999);
    expect(writes).toHaveLength(0);
    await wait(1);
    expect(writes).toEqual([{ title: 'Titre', body: 'ab', categoryId: null, tags: [] }]);
    expect(draft.saveState()).toBe('saved');
    expect(draft.hasUnsaved()).toBe(false);
  });

  it('writes again with the last text when typed during a save, never twice at once', async () => {
    manual = true;
    draft.setBody('un');
    await wait();
    expect(draft.saveState()).toBe('saving');
    draft.setBody('deux');
    await wait();
    draft.setBody('trois');
    const flushed = draft.flush();
    expect(writes).toHaveLength(1);
    pending[0]?.resolve();
    await wait(0);
    expect(writes.map((w) => w.body)).toEqual(['un', 'trois']);
    expect(draft.hasUnsaved()).toBe(true);
    pending[1]?.resolve();
    await flushed;
    expect(maxInFlight).toBe(1);
    expect(draft.hasUnsaved()).toBe(false);
    await wait();
    expect(writes).toHaveLength(2);
  });

  it('keeps a failed change and writes the latest text on the next try', async () => {
    nextFailure = failure('storage');
    draft.setBody('perdu ?');
    await wait();
    expect(draft.saveState()).toBe('error');
    expect(draft.saveError()).toBe('storage');
    expect(draft.hasUnsaved()).toBe(true);
    expect(draft.body()).toBe('perdu ?');
    draft.setBody('perdu ? non');
    await wait();
    expect(writes.at(-1)?.body).toBe('perdu ? non');
    expect(draft.saveState()).toBe('saved');
    expect(draft.saveError()).toBeNull();
    expect(draft.hasUnsaved()).toBe(false);
  });

  it('keeps the text and stops writing when the article no longer exists', async () => {
    nextFailure = failure('not_found');
    draft.setBody('à copier');
    await wait();
    expect(draft.missing()).toBe(true);
    draft.setBody('à copier encore');
    await draft.flush();
    expect(writes).toHaveLength(1);
    expect(draft.body()).toBe('à copier encore');
    expect(draft.hasUnsaved()).toBe(true);
  });

  it('saves the other fields with the last valid title', async () => {
    draft.setTitle('Nouveau');
    await wait();
    draft.setTitle('   ');
    draft.setBody('b');
    await wait();
    expect(writes.at(-1)).toMatchObject({ title: 'Nouveau', body: 'b' });
    expect(draft.titleProblem()).toBe('required');
    // Nothing typed would be lost by leaving.
    expect(draft.hasUnsaved()).toBe(false);

    for (const [title, problem] of [
      ['x'.repeat(201), 'tooLong'],
      ['a\u200Bb', 'hidden'],
    ] as const) {
      draft.setTitle(title);
      await wait();
      expect(writes.at(-1)?.title).toBe('Nouveau');
      expect(draft.titleProblem()).toBe(problem);
      expect(draft.hasUnsaved()).toBe(true);
    }
    draft.setTitle('é'.repeat(200));
    expect(draft.titleProblem()).toBeNull();
  });

  it('does not save a body over 100 000 UTF-16 units or with a NUL', async () => {
    draft.setBody('a'.repeat(100_001));
    await draft.flush();
    expect(draft.bodyProblem()).toBe('tooLong');
    draft.setBody('a\u0000');
    await draft.flush();
    expect(draft.bodyProblem()).toBe('invalid');
    expect(writes).toHaveLength(0);
    expect(draft.hasUnsaved()).toBe(true);
    draft.setBody('a'.repeat(100_000));
    await draft.flush();
    expect(writes).toHaveLength(1);
    expect(draft.hasUnsaved()).toBe(false);
  });

  it('turns the tag field into tags and keeps what cannot be one', async () => {
    draft.setTagInput(' Un , un, Deux,');
    draft.commitTags();
    expect(draft.tags()).toEqual(['Un', 'Deux']);
    expect(draft.tagInput()).toBe('');

    draft.setTagInput('x'.repeat(33));
    draft.commitTags();
    expect(draft.tagProblem()).toBe('tooLong');
    expect(draft.tagInput()).toBe('x'.repeat(33));
    expect(draft.hasUnsaved()).toBe(true);

    draft.setTagInput('3,4,5,6,7,8,9,10,11');
    draft.commitTags();
    expect(draft.tags()).toHaveLength(10);
    expect(draft.tagInput()).toBe('11');
    expect(draft.tagProblem()).toBe('limit');

    draft.removeTag('Un');
    draft.commitTags();
    expect(draft.tags()).toContain('11');
    expect(draft.tagInput()).toBe('');
    await draft.flush();
    expect(writes.at(-1)?.tags).toContain('11');
  });

  it('keeps a tag typed but not validated on flush, but not on a plain blur save', async () => {
    draft.setTagInput('brouillon');
    await draft.saveNow();
    expect(writes).toHaveLength(0);
    await draft.flush();
    expect(writes.at(-1)?.tags).toEqual(['brouillon']);
  });

  it('makes PendingWrites.flushAll wait for the save in progress', async () => {
    manual = true;
    draft.setBody('un');
    await wait();
    draft.setBody('deux');
    let done = false;
    const all = pendingWrites.flushAll().then(() => (done = true));
    await wait(0);
    expect(done).toBe(false);
    pending[0]?.resolve();
    await wait(0);
    expect(done).toBe(false);
    pending[1]?.resolve();
    await all;
    expect(writes.map((w) => w.body)).toEqual(['un', 'deux']);
  });

  it('writes what is pending when disposed, then unregisters', async () => {
    manual = true;
    draft.setBody('dernier');
    draft.dispose();
    expect(writes.map((w) => w.body)).toEqual(['dernier']);
    expect(pendingWrites.count).toBe(1);
    pending[0]?.resolve();
    await wait(0);
    expect(pendingWrites.count).toBe(0);
  });

  it('writes nothing once discarded, until resumed', async () => {
    draft.setBody('abandon');
    draft.discard();
    await wait();
    await draft.flush();
    expect(writes).toHaveLength(0);
    draft.resume();
    await draft.flush();
    expect(writes.map((w) => w.body)).toEqual(['abandon']);
  });
});
