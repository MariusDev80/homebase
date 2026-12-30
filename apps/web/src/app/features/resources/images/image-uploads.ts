import { signal } from '@angular/core';
import { escapeMarkdownText } from '../../../core/resources/escape-markdown';
import { DataError } from '../../../data';
import type { ResourceImage } from '../../../data/resources';
import { ImageImportError, type ImageImportErrorKind } from './image-normalizer';

export type ImageUploadError =
  ImageImportErrorKind | 'limit' | 'storage' | 'unavailable' | 'missing' | 'failed';

export interface ImageUploadFailure {
  /** null: the pasted image, which has no name worth showing. */
  readonly name: string | null;
  readonly reason: ImageUploadError;
}

export interface ImageUploadTarget {
  normalize(file: Blob): Promise<Uint8Array>;
  upload(bytes: Uint8Array): Promise<ResourceImage>;
  /** False once the article is left: nothing more is sent nor inserted. */
  isCurrent(): boolean;
  insert(image: ResourceImage, alt: string): void;
}

/** Images being added to one article, one at a time. */
export class ImageUploads {
  private readonly pendingState = signal(0);
  private readonly failuresState = signal<readonly ImageUploadFailure[]>([]);
  private queue: Promise<void> = Promise.resolve();
  /** Never reset, unlike the report: a waiter compares it. */
  private failed = 0;

  readonly pending = this.pendingState.asReadonly();
  readonly failures = this.failuresState.asReadonly();

  constructor(private readonly target: ImageUploadTarget) {}

  add(files: readonly File[], pasted: boolean): void {
    if (files.length === 0) return;
    // A new batch: the report of the former one goes.
    if (this.pendingState() === 0) this.failuresState.set([]);
    this.pendingState.update((count) => count + files.length);
    for (const file of files) {
      this.queue = this.queue.then(() => this.addOne(file, pasted ? null : file.name));
    }
  }

  /**
   * Waits until nothing is being added any more, the files added during the wait included.
   * False when one of them failed meanwhile.
   */
  async settled(): Promise<boolean> {
    const failedBefore = this.failed;
    let awaited: Promise<void>;
    do {
      awaited = this.queue;
      await awaited;
    } while (awaited !== this.queue);
    return this.failed === failedBefore;
  }

  private async addOne(file: Blob, name: string | null): Promise<void> {
    try {
      if (!this.target.isCurrent()) return;
      const bytes = await this.target.normalize(file);
      if (!this.target.isCurrent()) return;
      const image = await this.target.upload(bytes);
      if (!this.target.isCurrent()) return;
      const alt = name === null ? '' : escapeMarkdownText(name.replace(/\.[^.]*$/, ''));
      this.target.insert(image, alt);
    } catch (error) {
      this.failed++;
      this.failuresState.update((failures) => [...failures, { name, reason: reasonOf(error) }]);
    } finally {
      this.pendingState.update((count) => count - 1);
    }
  }
}

function reasonOf(error: unknown): ImageUploadError {
  if (error instanceof ImageImportError) return error.kind;
  switch (error instanceof DataError ? error.kind : null) {
    case 'forbidden':
      return 'limit';
    case 'storage':
      return 'storage';
    case 'unavailable':
      return 'unavailable';
    case 'not_found':
      return 'missing';
    default:
      return 'failed';
  }
}
