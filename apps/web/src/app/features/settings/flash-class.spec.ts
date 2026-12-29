import { flashClass } from './flash-class';

describe('flashClass', () => {
  it('maps a severity to its classes', () => {
    expect(flashClass('danger')).toBe('flash flash-danger');
    expect(flashClass('attention')).toBe('flash flash-attention');
    expect(flashClass('info')).toBe('flash');
  });
});
