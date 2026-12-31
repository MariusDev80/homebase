import { Injectable, inject } from '@angular/core';
import { IMAGE_DOM } from './image-dom';
import { IMAGE_HEADER_BYTES, SourceImageFormat, detectImageFormat } from './image-format';
import { ImageImportError, ImageNormalizer } from './image-normalizer';

const MAX_SOURCE_BYTES = 30 * 1024 * 1024;
/** Same ceiling as the Rust side (MAX_IMAGE_BYTES). */
const MAX_OUTPUT_BYTES = 5 * 1024 * 1024;
const MAX_SOURCE_SIDE = 16_384;
const MAX_SOURCE_PIXELS = 50_000_000;
const MAX_OUTPUT_SIDE = 2_048;
const MAX_GIF_SIDE = 4_096;
/** Signature (6 bytes) and logical screen descriptor (7 bytes). */
const GIF_HEADER_BYTES = 13;
const WEBP_TYPE = 'image/webp';
const WEBP_QUALITIES = [0.85, 0.7];

/** Canvas implementation (spec resources 5.6). An animated WebP or AVIF becomes a still image. */
@Injectable({ providedIn: 'root' })
export class CanvasImageNormalizer extends ImageNormalizer {
  private readonly dom = inject(IMAGE_DOM);

  async normalize(file: Blob): Promise<Uint8Array> {
    if (file.size > MAX_SOURCE_BYTES) throw new ImageImportError('too_large');
    try {
      const header = await readBytes(file.slice(0, IMAGE_HEADER_BYTES));
      const format = detectImageFormat(header);
      if (format === null) throw new ImageImportError('unsupported');
      return format === 'gif' ? await this.keepGif(file) : await this.toWebp(file, format);
    } catch (error) {
      // Anything unexpected (file gone, drawing refused) means the image cannot be read.
      throw error instanceof ImageImportError ? error : new ImageImportError('unreadable');
    }
  }

  private async keepGif(file: Blob): Promise<Uint8Array> {
    if (file.size > MAX_OUTPUT_BYTES) throw new ImageImportError('too_large');
    if (file.size < GIF_HEADER_BYTES) throw new ImageImportError('unreadable');
    const bytes = await readBytes(file);
    const width = bytes[6] | (bytes[7] << 8);
    const height = bytes[8] | (bytes[9] << 8);
    if (width === 0 || height === 0) throw new ImageImportError('unreadable');
    if (width > MAX_GIF_SIDE || height > MAX_GIF_SIDE) throw new ImageImportError('too_large');
    return bytes;
  }

  private async toWebp(file: Blob, format: SourceImageFormat): Promise<Uint8Array> {
    // The URL gets the type found in the bytes, so a lying declared type cannot pick the decoder.
    const url = this.dom.createObjectUrl(file.slice(0, file.size, `image/${format}`));
    try {
      const image = await this.load(url);
      const canvas = this.draw(image);
      for (const quality of WEBP_QUALITIES) {
        const blob = await encode(canvas, quality);
        if (blob.size <= MAX_OUTPUT_BYTES) return await readBytes(blob);
      }
      throw new ImageImportError('too_large');
    } finally {
      this.dom.revokeObjectUrl(url);
    }
  }

  private load(url: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const image = this.dom.createImage();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new ImageImportError('unreadable'));
      image.src = url;
    });
  }

  /** Checks the source dimensions, then draws it on a canvas of at most 2048 px a side. */
  private draw(image: HTMLImageElement): HTMLCanvasElement {
    const { naturalWidth: width, naturalHeight: height } = image;
    if (width === 0 || height === 0) throw new ImageImportError('unreadable');
    if (width > MAX_SOURCE_SIDE || height > MAX_SOURCE_SIDE || width * height > MAX_SOURCE_PIXELS) {
      throw new ImageImportError('too_large');
    }

    const scale = Math.min(1, MAX_OUTPUT_SIDE / Math.max(width, height));
    const canvas = this.dom.createCanvas();
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new ImageImportError('unreadable');
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  }
}

/** A browser without a WebP encoder silently returns a PNG: the type is checked. */
function encode(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob?.type === WEBP_TYPE) resolve(blob);
        else reject(new ImageImportError('unreadable'));
      },
      WEBP_TYPE,
      quality,
    );
  });
}

async function readBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}
