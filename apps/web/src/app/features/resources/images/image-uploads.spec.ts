import type { ResourceImage } from '../../../data/resources';
import { ImageUploads } from './image-uploads';

describe('ImageUploads.settled', () => {
  const file = new File(['x'], 'a.png', { type: 'image/png' });

  function uploads(normalize: () => Promise<Uint8Array>): ImageUploads {
    return new ImageUploads({
      normalize,
      upload: async () => ({ id: '1', path: 'images/1.webp' }) as ResourceImage,
      isCurrent: () => true,
      insert: () => undefined,
    });
  }

  it('resolves true at once when nothing is being added', async () => {
    expect(await uploads(async () => new Uint8Array()).settled()).toBe(true);
  });

  it('covers the files added during the wait, and reports their failure', async () => {
    let release!: () => void;
    let calls = 0;
    const queue = uploads(() =>
      ++calls === 1
        ? new Promise((resolve) => (release = () => resolve(new Uint8Array())))
        : Promise.reject(new Error('broken')),
    );
    queue.add([file], false);
    const settled = queue.settled();
    queue.add([file], false);
    await Promise.resolve();
    release();
    expect(await settled).toBe(false);
    expect(queue.pending()).toBe(0);
    // A former failure does not count against a later wait.
    expect(await queue.settled()).toBe(true);
  });
});
