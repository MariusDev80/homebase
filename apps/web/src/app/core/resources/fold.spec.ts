import { foldTerm } from './fold';

describe('foldTerm (CA-R4-2)', () => {
  it.each([
    ['Été', 'ete'],
    ['ÉTÉ', 'ete'],
    ['Été'.normalize('NFD'), 'ete'],
    ['Çà où naïf', 'ca ou naif'],
    ['cœur', 'coeur'],
    ['ŒUVRE', 'oeuvre'],
    ['Ægis', 'aegis'],
    ['abc-123', 'abc-123'],
    ['', ''],
  ])('folds %j to %j', (term, folded) => {
    expect(foldTerm(term)).toBe(folded);
  });
});
