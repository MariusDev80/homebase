import { ApplicationInitStatus } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideAppI18n } from '../../../core/i18n';
import { ResourceStore } from '../../../core/resources/resource.store';
import { UrlOpener } from '../../../core/system';
import {
  FakeResourceRepository,
  fakeResourceId,
} from '../../../core/testing/fake-resource.repository';
import type { ResourceImage } from '../../../data/resources';
import { RESOURCE_REPOSITORY } from '../../../data/resources.tokens';
import { renderMarkdown, type RenderedMarkdown } from './markdown-renderer';
import { MarkdownViewComponent } from './markdown-view.component';

const TARGET = fakeResourceId(100);
const IMAGE_ID = fakeResourceId(200);
const IMAGE: ResourceImage = {
  id: IMAGE_ID,
  path: `images/${IMAGE_ID}.webp`,
  width: 10,
  height: 20,
  byteSize: 1,
};

describe('MarkdownViewComponent', () => {
  let repository: FakeResourceRepository;
  let fixture: ComponentFixture<MarkdownViewComponent>;
  let activated: string[];
  let renders: RenderedMarkdown[];
  let openUrl: ReturnType<typeof vi.spyOn>;
  let windowOpen: ReturnType<typeof vi.spyOn>;

  const host = () => fixture.nativeElement as HTMLElement;
  const anchor = () => host().querySelector('a') as HTMLAnchorElement;

  async function show(source: string, images: readonly ResourceImage[] = []) {
    fixture = TestBed.createComponent(MarkdownViewComponent);
    fixture.componentRef.setInput('source', source);
    fixture.componentRef.setInput('images', images);
    fixture.componentInstance.articleActivated.subscribe((id) => activated.push(id));
    fixture.componentInstance.rendered.subscribe((value) => renders.push(value));
    await fixture.whenStable();
  }

  beforeEach(async () => {
    repository = new FakeResourceRepository();
    await repository.createArticle({ id: TARGET, title: 'Cible', categoryId: null });
    activated = [];
    renders = [];
    TestBed.configureTestingModule({
      providers: [provideAppI18n(), { provide: RESOURCE_REPOSITORY, useValue: repository }],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    openUrl = vi.spyOn(TestBed.inject(UrlOpener), 'open').mockResolvedValue();
    windowOpen = vi.spyOn(window, 'open').mockReturnValue(null);
    document.body.innerHTML = '';
  });

  afterEach(() => vi.restoreAllMocks());

  it('renders into the .hb-markdown host and reports the insertion', async () => {
    await show(`# Titre\n\n![i](images/${IMAGE_ID}.webp)`, [IMAGE]);
    expect(host().classList).toContain('hb-markdown');
    expect(host().querySelector('h2')?.textContent).toBe('Titre');
    expect(renders.at(-1)?.images[0].element).toBe(host().querySelector('img'));
  });

  it('replaces the content when the source changes', async () => {
    await show('un');
    fixture.componentRef.setInput('source', 'deux');
    await fixture.whenStable();
    expect(host().textContent?.trim()).toBe('deux');
  });

  it('emits the article id once on click and on Enter, nothing on middle click', async () => {
    await show(`[**lien**](resources/${TARGET})`);
    (host().querySelector('strong') as HTMLElement).click();
    expect(activated).toEqual([TARGET]);

    anchor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(activated).toEqual([TARGET, TARGET]);

    anchor().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, repeat: true }),
    );
    anchor().dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true }));
    anchor().dispatchEvent(new MouseEvent('click', { button: 1, bubbles: true }));
    expect(activated).toHaveLength(2);
  });

  it('does nothing for an external link', async () => {
    await show('[x](https://evil.example/)');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor().dispatchEvent(click);
    anchor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(activated).toEqual([]);
    expect(openUrl).not.toHaveBeenCalled();
    expect(windowOpen).not.toHaveBeenCalled();
    expect(anchor().hasAttribute('href')).toBe(false);
  });

  it('shows the current title for a link without text, and the image of a linked image', async () => {
    await show(`[](resources/${TARGET})\n\n[![i](images/${IMAGE_ID}.webp)](resources/${TARGET})`, [
      IMAGE,
    ]);
    const anchors = host().querySelectorAll('a');
    expect(anchors[0].textContent).toBe('Cible');
    expect(anchors[1].querySelector('img')).not.toBeNull();
    (anchors[1].querySelector('img') as HTMLElement).click();
    expect(activated).toEqual([TARGET]);
  });

  it('labels missing images and articles, without interpolating the user text', async () => {
    await show(
      `![{{ a }}](images/x.png) ![](images/x.png) [vieux](resources/${fakeResourceId(999)})`,
    );
    const texts = [...host().querySelectorAll('.hb-markdown-missing')].map((e) => e.textContent);
    expect(texts).toEqual([
      '{{ a }} (image introuvable)',
      'image introuvable',
      'vieux (article introuvable)',
    ]);
  });

  it('renders once more when the titles arrive, then never for a change of the list', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const list = repository.listArticles.bind(repository);
    vi.spyOn(repository, 'listArticles').mockImplementation(async () => {
      await gate;
      return list();
    });
    await show(`[](resources/${TARGET})`);
    expect(renders).toHaveLength(1);

    release();
    await vi.waitFor(() => expect(renders).toHaveLength(2));
    expect(anchor().textContent).toBe('Cible');

    const node = anchor();
    const store = TestBed.inject(ResourceStore);
    await store.updateArticle(TARGET, {
      title: 'Nouveau',
      body: '',
      categoryId: null,
      tags: [],
    });
    await store.createArticle({ id: fakeResourceId(101), title: 'Autre', categoryId: null });
    await fixture.whenStable();
    expect(renders).toHaveLength(2);
    expect(anchor()).toBe(node);
  });

  it('shows the source as text when it cannot be rendered', async () => {
    await show('avant');
    const source = '>'.repeat(99_000) + '<img src=x onerror=alert(1)>';
    // Makes sure that this input does take the fallback.
    expect(() =>
      renderMarkdown(source, {
        images: [],
        articleTitles: null,
        missingImage: String,
        missingArticle: String,
      }),
    ).toThrow();
    fixture.componentRef.setInput('source', source);
    await fixture.whenStable();
    expect(host().textContent).toBe(source);
    expect(host().children).toHaveLength(0);
  });

  it('shows the source as text past the parsing deadline', async () => {
    await show('avant');
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 100));
    const source = '*a '.repeat(50) + ' a*'.repeat(50);
    fixture.componentRef.setInput('source', source);
    await fixture.whenStable();
    expect(host().textContent).toBe(source);
    expect(host().children).toHaveLength(0);
  });
});
