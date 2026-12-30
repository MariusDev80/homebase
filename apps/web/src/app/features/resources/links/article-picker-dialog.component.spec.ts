import { ApplicationInitStatus } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DataError } from '../../../data';
import { RESOURCE_REPOSITORY } from '../../../data/resources.tokens';
import { provideAppI18n } from '../../../core/i18n';
import {
  FakeResourceRepository,
  fakeResourceId,
} from '../../../core/testing/fake-resource.repository';
import {
  ARTICLE_PICKER_LIMIT,
  ArticlePickerDialogComponent,
  type ArticlePick,
} from './article-picker-dialog.component';

const CURRENT = fakeResourceId(500);

describe('ArticlePickerDialogComponent (CA-R12-1, CA-R12-3)', () => {
  let fixture: ComponentFixture<ArticlePickerDialogComponent>;
  let repo: FakeResourceRepository;
  let closed: (ArticlePick | null)[];

  beforeEach(() => {
    repo = new FakeResourceRepository();
    closed = [];
  });

  afterEach(() => {
    document.querySelectorAll('p-dialog, .p-dialog-mask').forEach((node) => node.remove());
  });

  let next = 1;
  async function article(title: string, categoryId: string | null = null): Promise<string> {
    const id = fakeResourceId(next++);
    await repo.createArticle({ id, title, categoryId });
    return id;
  }

  async function settle(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    await fixture.whenStable();
  }

  async function setup(): Promise<void> {
    TestBed.configureTestingModule({
      imports: [ArticlePickerDialogComponent],
      providers: [provideAppI18n(), { provide: RESOURCE_REPOSITORY, useValue: repo }],
    });
    await TestBed.compileComponents();
    await TestBed.inject(ApplicationInitStatus).donePromise;
    fixture = TestBed.createComponent(ArticlePickerDialogComponent);
    fixture.componentRef.setInput('excludeId', CURRENT);
    fixture.componentInstance.closed.subscribe((value) => closed.push(value));
    fixture.detectChanges();
    await settle();
  }

  const find = <T extends HTMLElement = HTMLElement>(testid: string): T | null =>
    document.querySelector<T>(`[data-testid="${testid}"]`);
  const results = (): HTMLButtonElement[] => [
    ...document.querySelectorAll<HTMLButtonElement>('[data-testid="article-picker-result"]'),
  ];
  const titles = (): string[] =>
    results().map((button) => button.querySelector('bdi')?.textContent ?? '');
  const announced = (): string => find('article-picker-status')?.textContent?.trim() ?? '';

  async function type(value: string): Promise<void> {
    const field = find<HTMLInputElement>('article-picker-search') as HTMLInputElement;
    field.value = value;
    field.dispatchEvent(new Event('input'));
    await settle();
  }

  it('focuses the search field and lists other articles in French order', async () => {
    await article('Zèbre');
    await article('Note 10');
    await article('écran');
    await article('Note 2');
    await repo.createArticle({ id: CURRENT, title: 'Current one', categoryId: null });
    await setup();
    expect(document.activeElement).toBe(find('article-picker-search'));
    expect(titles()).toEqual(['écran', 'Note 2', 'Note 10', 'Zèbre']);
    expect(announced()).toBe('4 résultats');
    expect(document.querySelector('.p-dialog-close-button')).toBeNull();
  });

  it('searches by title substring, ignoring accents and case', async () => {
    await article('Été à la mer');
    await article('Le Cœur');
    await article('Hiver');
    await setup();
    await type('ETE');
    expect(titles()).toEqual(['Été à la mer']);
    expect(announced()).toBe('1 résultat');
    await type('coeur');
    expect(titles()).toEqual(['Le Cœur']);
    await type('  ');
    expect(results()).toHaveLength(3);
  });

  it('shows the category path, or that there is none', async () => {
    const root = await repo.createCategory({ parentId: null, name: 'Cuisine' });
    const child = await repo.createCategory({ parentId: root.id, name: 'Desserts' });
    await article('A', child.id);
    await article('B');
    await setup();
    const path = (button: HTMLButtonElement) =>
      button.querySelector('span')?.textContent?.replace(/\s+/g, ' ').trim();
    expect(results().map(path)).toEqual(['Cuisine / Desserts', 'Sans catégorie']);
  });

  it('caps the list at 50 results and asks to refine', async () => {
    for (let i = 1; i <= ARTICLE_PICKER_LIMIT + 1; i++) await article(`Article ${i}`);
    await setup();
    expect(results()).toHaveLength(50);
    expect(find('article-picker-refine')?.textContent).toContain('Affinez votre recherche');
    expect(announced()).toBe('50 résultats affichés sur 51. Affinez votre recherche');
    await type('Article 51');
    expect(titles()).toEqual(['Article 51']);
    expect(find('article-picker-refine')).toBeNull();
  });

  it('does not ask to refine at exactly 50 results', async () => {
    for (let i = 1; i <= ARTICLE_PICKER_LIMIT; i++) await article(`Article ${i}`);
    await setup();
    expect(results()).toHaveLength(50);
    expect(find('article-picker-refine')).toBeNull();
  });

  it('says there is no other article when only the current one exists', async () => {
    await repo.createArticle({ id: CURRENT, title: 'Current one', categoryId: null });
    await setup();
    expect(find('article-picker-no-other')?.textContent).toContain('Aucun autre article');
    expect(announced()).toBe('Aucun autre article');
    expect(results()).toHaveLength(0);
  });

  it('says there is no result for a search that matches nothing', async () => {
    await article('A');
    await setup();
    await type('zzz');
    expect(find('article-picker-no-result')?.textContent).toContain('Aucun résultat');
    expect(announced()).toBe('Aucun résultat');
  });

  it('shows a loading state until the list is read', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const list = repo.listArticles.bind(repo);
    vi.spyOn(repo, 'listArticles').mockImplementation(async () => {
      await gate;
      return list();
    });
    await article('A');
    await setup();
    expect(find('article-picker-loading')).not.toBeNull();
    expect(announced()).toBe('Chargement des articles…');
    release();
    await settle();
    expect(find('article-picker-loading')).toBeNull();
    expect(titles()).toEqual(['A']);
  });

  it('shows the error and reads again on Retry, keeping the focus inside', async () => {
    await article('A');
    repo.failNext(new DataError('busy', 'locked'));
    await setup();
    expect(find('article-picker-error')).not.toBeNull();
    find<HTMLButtonElement>('article-picker-retry')?.click();
    await settle();
    expect(find('article-picker-error')).toBeNull();
    expect(titles()).toEqual(['A']);
    expect(document.activeElement).toBe(find('article-picker-search'));
  });

  it('renders titles as text only', async () => {
    await article('<img src=x onerror=alert(1)> **a]b**');
    await setup();
    expect(titles()).toEqual(['<img src=x onerror=alert(1)> **a]b**']);
    expect(find('article-picker-list')?.querySelector('img')).toBeNull();
  });

  it('emits the chosen article from a focusable button', async () => {
    const id = await article('A');
    await setup();
    const [button] = results();
    button.focus();
    expect(document.activeElement).toBe(button);
    button.click();
    expect(closed).toEqual([{ id, title: 'A' }]);
  });

  it('Escape closes with null and prevents the default of the search field', async () => {
    await article('A');
    await setup();
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    find('article-picker-search')?.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(closed).toEqual([null]);
  });

  it('the Cancel button closes with null', async () => {
    await setup();
    find<HTMLButtonElement>('article-picker-cancel')?.click();
    expect(closed).toEqual([null]);
  });
});
