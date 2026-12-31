import { Injectable } from '@angular/core';

/** `id` is an article id. `reset`: too much changed (category removed, its articles moved), rebuild. */
export type ResourceChange =
  { readonly kind: 'saved' | 'removed'; readonly id: string } | { readonly kind: 'reset' };

export type ResourceChangeListener = (change: ResourceChange) => void;

/** Small bus between the resource store and what caches articles (the search index). */
@Injectable({ providedIn: 'root' })
export class ResourceChanges {
  private readonly listeners = new Set<ResourceChangeListener>();

  /** Returns the function that unsubscribes. */
  subscribe(listener: ResourceChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Synchronous. A failing listener never fails the write that is being announced. */
  notify(change: ResourceChange): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(change);
      } catch (error) {
        console.error('ResourceChanges listener failed', error);
      }
    }
  }
}
