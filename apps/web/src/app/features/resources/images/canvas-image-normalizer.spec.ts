import { TestBed } from '@angular/core/testing';
import { CanvasImageNormalizer } from './canvas-image-normalizer';
import { IMAGE_DOM, ImageDom } from './image-dom';
import { ImageImportError, ImageImportErrorKind } from './image-normalizer';

const MIB = 1024 * 1024;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0];

/** A file of exactly `size` bytes starting with `head`. */
function file(head: number[], size = head.length, type = ''): Blob {
  const bytes = new Uint8Array(size);
  bytes.set(head.slice(0, size));
  return new Blob([bytes], { type });
}

function gif(width: number, height: number, size = 20, version = '89a'): Blob {
  const head = [...('GIF' + version)].map((char) => char.charCodeAt(0));
  head.push(width & 0xff, width >> 8, height & 0xff, height >> 8, 0, 0, 0);
  return file(head, size);
}

/** What the fake canvas hands to the toBlob callback. */
const encoded = (size = 4, type = 'image/webp') => new Blob([new Uint8Array(size)], { type });

function setup(
  options: {
    width?: number;
    height?: number;
    loadFails?: boolean;
    noContext?: boolean;
    drawFails?: boolean;
    outputs?: (Blob | null)[];
  } = {},
) {
  const { width = 800, height = 600, outputs = [encoded()] } = options;
  const context = {
    imageSmoothingQuality: 'low',
    drawImage: vi.fn(() => {
      if (options.drawFails) throw new Error('draw');
    }),
  };
  let call = 0;
  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => (options.noContext ? null : context)),
    toBlob: vi.fn<(callback: BlobCallback, type?: string, quality?: number) => void>((callback) =>
      callback(outputs[call++]),
    ),
  };
  const image = {
    naturalWidth: width,
    naturalHeight: height,
    onload: null as (() => void) | null,
    onerror: null as (() => void) | null,
    set src(_url: string) {
      queueMicrotask(() => (options.loadFails ? this.onerror?.() : this.onload?.()));
    },
  };
  let urls = 0;
  const dom = {
    createObjectUrl: vi.fn<(blob: Blob) => string>(() => `blob:test/${++urls}`),
    revokeObjectUrl: vi.fn<(url: string) => void>(),
    createImage: vi.fn(() => image as unknown as HTMLImageElement),
    createCanvas: vi.fn(() => canvas as unknown as HTMLCanvasElement),
  } satisfies ImageDom;
  TestBed.configureTestingModule({ providers: [{ provide: IMAGE_DOM, useValue: dom }] });
  const normalizer = TestBed.inject(CanvasImageNormalizer);
  return { normalizer, dom, canvas, context };
}

async function expectFailure(promise: Promise<unknown>, kind: ImageImportErrorKind) {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ImageImportError);
  expect((error as ImageImportError).kind).toBe(kind);
}

function expectAllRevoked(dom: ReturnType<typeof setup>['dom']) {
  expect(dom.revokeObjectUrl.mock.calls.map(([url]) => url)).toEqual(
    dom.createObjectUrl.mock.results.map((result) => result.value),
  );
}

describe('CanvasImageNormalizer', () => {
  it('returns the WebP bytes drawn at high smoothing quality', async () => {
    const { normalizer, dom, canvas, context } = setup();

    const bytes = await normalizer.normalize(file(PNG));

    expect(bytes).toEqual(new Uint8Array(4));
    expect(context.imageSmoothingQuality).toBe('high');
    expect(context.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 800, 600);
    expect(canvas.toBlob).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 'image/webp', 0.85);
    expect(dom.createObjectUrl).toHaveBeenCalledTimes(1);
    expectAllRevoked(dom);
  });

  it('types the blob URL from the bytes, not from the declared type', async () => {
    const { normalizer, dom } = setup();

    await normalizer.normalize(file(JPEG, 12, 'image/svg+xml'));

    expect(dom.createObjectUrl.mock.calls[0][0].type).toBe('image/jpeg');
  });

  it.each([
    ['SVG declared as PNG', new Blob(['<svg onload="x"></svg>'], { type: 'image/png' })],
    ['HTML declared as JPEG', new Blob(['<!DOCTYPE html><p>x</p>'], { type: 'image/jpeg' })],
    ['an empty file', new Blob([], { type: 'image/png' })],
    ['a file under 12 bytes', file(PNG, 11, 'image/png')],
  ])('refuses %s as unsupported without creating a URL', async (_name, input) => {
    const { normalizer, dom } = setup();

    await expectFailure(normalizer.normalize(input), 'unsupported');

    expect(dom.createObjectUrl).not.toHaveBeenCalled();
  });

  it('accepts a source of exactly 30 MiB and refuses one byte more', async () => {
    const { normalizer, dom } = setup();

    await expect(normalizer.normalize(file(PNG, 30 * MIB))).resolves.toBeInstanceOf(Uint8Array);
    await expectFailure(normalizer.normalize(file(PNG, 30 * MIB + 1)), 'too_large');

    expect(dom.createObjectUrl).toHaveBeenCalledTimes(1);
    expectAllRevoked(dom);
  });

  it.each([
    [16_384, 1],
    [1, 16_384],
    [10_000, 5_000],
  ])('accepts a %i x %i source', async (width, height) => {
    const { normalizer } = setup({ width, height });

    await expect(normalizer.normalize(file(PNG))).resolves.toBeInstanceOf(Uint8Array);
  });

  it.each([
    [16_385, 1],
    [1, 16_385],
    [10_000, 5_001],
  ])('refuses a %i x %i source before any drawing', async (width, height) => {
    const { normalizer, dom, context } = setup({ width, height });

    await expectFailure(normalizer.normalize(file(PNG)), 'too_large');

    expect(dom.createCanvas).not.toHaveBeenCalled();
    expect(context.drawImage).not.toHaveBeenCalled();
    expectAllRevoked(dom);
  });

  it.each([
    ['fails to load', { loadFails: true }],
    ['has no width', { width: 0 }],
    ['has no height', { height: 0 }],
    ['gets no 2d context', { noContext: true }],
    ['cannot be drawn', { drawFails: true }],
  ])('reports unreadable when the image %s', async (_name, options) => {
    const { normalizer, dom } = setup(options);

    await expectFailure(normalizer.normalize(file(PNG)), 'unreadable');

    expect(dom.createObjectUrl).toHaveBeenCalledTimes(1);
    expectAllRevoked(dom);
  });

  it.each([
    ['landscape', 4000, 3000, 2048, 1536],
    ['portrait', 3000, 4000, 1536, 2048],
    ['very wide', 16_000, 2, 2048, 1],
    ['very tall', 1, 16_000, 1, 2048],
    ['already at the limit', 2048, 100, 2048, 100],
    ['small', 20, 10, 20, 10],
  ])('sizes the canvas for a %s image', async (_name, width, height, outWidth, outHeight) => {
    const { normalizer, canvas } = setup({ width, height });

    await normalizer.normalize(file(PNG));

    expect([canvas.width, canvas.height]).toEqual([outWidth, outHeight]);
  });

  it.each([
    ['a PNG', encoded(4, 'image/png')],
    ['null', null],
  ])('reports unreadable when toBlob returns %s', async (_name, output) => {
    const { normalizer, dom } = setup({ outputs: [output] });

    await expectFailure(normalizer.normalize(file(PNG)), 'unreadable');

    expectAllRevoked(dom);
  });

  it('keeps a result of exactly 5 MiB without a second try', async () => {
    const { normalizer, canvas } = setup({ outputs: [encoded(5 * MIB)] });

    await expect(normalizer.normalize(file(PNG))).resolves.toHaveLength(5 * MIB);

    expect(canvas.toBlob).toHaveBeenCalledTimes(1);
  });

  it('tries again at 0.7 when the result is over 5 MiB', async () => {
    const { normalizer, dom, canvas } = setup({
      outputs: [encoded(5 * MIB + 1), encoded(3)],
    });

    await expect(normalizer.normalize(file(PNG))).resolves.toHaveLength(3);

    expect(canvas.toBlob.mock.calls.map((call) => call[2])).toEqual([0.85, 0.7]);
    expectAllRevoked(dom);
  });

  it.each([
    ['still over 5 MiB', encoded(5 * MIB + 1), 'too_large' as const],
    ['a PNG', encoded(4, 'image/png'), 'unreadable' as const],
    ['null', null, 'unreadable' as const],
  ])('fails when the second try is %s', async (_name, second, kind) => {
    const { normalizer, dom, canvas } = setup({ outputs: [encoded(5 * MIB + 1), second] });

    await expectFailure(normalizer.normalize(file(PNG)), kind);

    expect(canvas.toBlob).toHaveBeenCalledTimes(2);
    expectAllRevoked(dom);
  });

  it.each([
    ['GIF87a', gif(10, 20, 20, '87a')],
    ['GIF89a at 4096 px', gif(4096, 4096)],
    ['GIF of 5 MiB', gif(1, 1, 5 * MIB)],
  ])('returns a %s unchanged, without decoding it', async (_name, input) => {
    const { normalizer, dom } = setup();

    const bytes = await normalizer.normalize(input);

    const source = new Uint8Array(await input.arrayBuffer());
    expect(bytes.length).toBe(source.length);
    expect(bytes.every((byte, i) => byte === source[i])).toBe(true);
    expect(dom.createObjectUrl).not.toHaveBeenCalled();
    expect(dom.createImage).not.toHaveBeenCalled();
  });

  it.each([
    ['over 5 MiB', gif(1, 1, 5 * MIB + 1), 'too_large' as const],
    ['4097 px wide', gif(4097, 1), 'too_large' as const],
    ['4097 px high', gif(1, 4097), 'too_large' as const],
    ['of zero width', gif(0, 1), 'unreadable' as const],
    ['of zero height', gif(1, 0), 'unreadable' as const],
    ['truncated', gif(1, 1, 12), 'unreadable' as const],
  ])('refuses a GIF %s', async (_name, input, kind) => {
    const { normalizer } = setup();

    await expectFailure(normalizer.normalize(input), kind);
  });

  it('reports unreadable when the file itself cannot be read', async () => {
    const { normalizer } = setup();
    const broken = {
      size: 100,
      slice: () => ({ arrayBuffer: () => Promise.reject(new Error('NotReadableError')) }),
    } as unknown as Blob;

    await expectFailure(normalizer.normalize(broken), 'unreadable');
  });
});
