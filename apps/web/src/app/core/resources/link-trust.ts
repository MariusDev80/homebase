import { Injectable, inject, signal } from '@angular/core';
import { DataError } from '../../data/data-error';
import type { LinkChoice, ResourceLinkChoice } from '../../data/resources';
import { RESOURCE_LINK_REPOSITORY } from '../../data/resources.tokens';
import { parseWebUrl } from '../system/web-url';
import type { WidgetContext } from '../widgets';

/** Verdict on an external link of an article. `unreadable` = the stored choices cannot be read. */
export type LinkVerdict = 'trusted' | 'blocked' | 'ask' | 'unreadable';

/** Context under which the links of the articles are opened with `UrlOpener`. */
export const RESOURCES_CONTEXT: Pick<WidgetContext, 'type' | 'permissions'> = {
  type: 'resources',
  permissions: new Set(['open-url']),
};

/**
 * Remembered choices about external links (spec resources 5.7). Only caller of
 * RESOURCE_LINK_REPOSITORY. Addresses are compared by strict equality of the normalised form
 * (`URL.href`). Repository calls are serialised, so that a read in flight can never overwrite the
 * result of a later write.
 */
@Injectable({ providedIn: 'root' })
export class LinkTrust {
  private readonly repository = inject(RESOURCE_LINK_REPOSITORY);
  private readonly stored = signal<readonly ResourceLinkChoice[] | null>(null);
  private queue: Promise<unknown> = Promise.resolve();

  /** Sorted by address; null until the first successful read. */
  readonly choices = this.stored.asReadonly();

  /** Reads the choices unless already in memory. Rejects on failure; a failure is not cached. */
  async load(): Promise<void> {
    await this.read();
  }

  /** Never rejects. */
  async lookup(url: string): Promise<LinkVerdict> {
    try {
      const choices = await this.read();
      const parsed = parseWebUrl(url);
      if (!parsed.ok) return 'ask';
      return choices.find((item) => item.url === parsed.url)?.choice ?? 'ask';
    } catch {
      return 'unreadable';
    }
  }

  async remember(url: string, choice: LinkChoice): Promise<void> {
    const parsed = parseWebUrl(url);
    if (!parsed.ok) throw new DataError('invalid_input', 'Not a web address');
    await this.serial(async () => {
      const saved = await this.repository.set(parsed.url, choice);
      this.stored.update((list) =>
        list === null
          ? null
          : [...list.filter((item) => item.url !== saved.url), saved].sort((a, b) =>
              a.url < b.url ? -1 : a.url > b.url ? 1 : 0,
            ),
      );
    });
  }

  async forget(id: string): Promise<void> {
    await this.serial(async () => {
      await this.repository.remove(id);
      this.stored.update((list) => list?.filter((item) => item.id !== id) ?? null);
    });
  }

  private read(): Promise<readonly ResourceLinkChoice[]> {
    return this.serial(async () => {
      const known = this.stored();
      if (known !== null) return known;
      const list = await this.repository.list();
      this.stored.set(list);
      return list;
    });
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
