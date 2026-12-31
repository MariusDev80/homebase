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

describe('ImageUploads, once an addition is not wanted', () => {
  const file = new File(['x'], 'a.png', { type: 'image/png' });
  const image = { id: '1', path: 'images/1.webp' } as ResourceImage;
  const bytes = async () => new Uint8Array();

  it('does not insert when the article was left during the upload', async () => {
    let current = true;
    let release!: () => void;
    const insert = vi.fn();
    const queue = new ImageUploads({
      normalize: bytes,
      upload: () => new Promise((resolve) => (release = () => resolve(image))),
      isCurrent: () => current,
      insert,
    });
    queue.add([file], false);
    await new Promise((resolve) => setTimeout(resolve));
    current = false;
    release();
    await queue.settled();
    expect(insert).not.toHaveBeenCalled();
  });

  it('gives up what will never end, and takes new files', async () => {
    let release!: () => void;
    const insert = vi.fn();
    const upload = vi.fn(async () => image);
    const queue = new ImageUploads({
      normalize: vi
        .fn(bytes)
        .mockImplementationOnce(
          () => new Promise((resolve) => (release = () => resolve(new Uint8Array()))),
        ),
      upload,
      isCurrent: () => true,
      insert,
    });
    queue.add([file, file], false);
    const settled = queue.settled();
    await Promise.resolve();
    queue.abandon();
    expect(await settled).toBe(true);
    expect(queue.pending()).toBe(0);
    queue.add([file], false);
    await queue.settled();
    release();
    await new Promise((resolve) => setTimeout(resolve));
    expect(upload).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(queue.pending()).toBe(0);
  });
});
