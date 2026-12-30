export type ImageImportErrorKind = 'unsupported' | 'unreadable' | 'too_large';

/** Why a chosen or pasted image cannot be imported (spec resources 5.6). */
export class ImageImportError extends Error {
  constructor(readonly kind: ImageImportErrorKind) {
    super(`Image import failed: ${kind}`);
    this.name = 'ImageImportError';
  }
}

/** Turns a chosen or pasted file into the bytes handed to the Rust side (WebP, or GIF as is). */
export abstract class ImageNormalizer {
  /** Rejects with ImageImportError: 'unsupported' | 'unreadable' | 'too_large'. */
  abstract normalize(file: Blob): Promise<Uint8Array>;
}
