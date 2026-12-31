import { DOCUMENT, InjectionToken, inject } from '@angular/core';

/** The browser calls the normalizer needs; replaced in tests (jsdom decodes and draws nothing). */
export interface ImageDom {
  createObjectUrl(blob: Blob): string;
  revokeObjectUrl(url: string): void;
  createImage(): HTMLImageElement;
  createCanvas(): HTMLCanvasElement;
}

export const IMAGE_DOM = new InjectionToken<ImageDom>('IMAGE_DOM', {
  providedIn: 'root',
  factory: () => {
    const document = inject(DOCUMENT);
    return {
      createObjectUrl: (blob) => URL.createObjectURL(blob),
      revokeObjectUrl: (url) => URL.revokeObjectURL(url),
      createImage: () => document.createElement('img'),
      createCanvas: () => document.createElement('canvas'),
    };
  },
});
