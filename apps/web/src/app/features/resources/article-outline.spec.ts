import { articleOutline } from './article-outline';

/** "2a 3b" gives a level 2 heading "a" and a level 3 heading "b". */
const outline = (headings: string) =>
  articleOutline(headings.split(' ').map((h) => ({ level: Number(h[0]), text: h.slice(1) }))).map(
    ({ heading, nested }) => (nested ? '>' : '') + heading.text,
  );

describe('articleOutline', () => {
  it('lists three sections, with the level just below indented', () => {
    expect(outline('2a 3b 4c 2d 2e 3f')).toEqual(['a', '>b', 'd', 'e', '>f']);
  });

  it('lists nothing for two sections, however many subsections they have', () => {
    expect(outline('2a 3b 3c 3d 2e')).toEqual([]);
  });

  it('counts below a lone title, which is not listed', () => {
    expect(outline('2t 3a 3b 3c 3d 3e')).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(outline('2t 3a 3b')).toEqual([]);
  });

  it('lists nothing without a repeated level, or without headings', () => {
    expect(outline('2a 3b 4c')).toEqual([]);
    expect(articleOutline([])).toEqual([]);
  });
});
