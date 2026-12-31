import { computed, signal } from '@angular/core';
import { HIDDEN_CHARS, codePointLength, hbTrim } from '../../core/text';
import type { PendingWrites } from '../../core/widgets';
import { DataError, type DataErrorKind } from '../../data';
import {
  RESOURCE_LIMITS,
  type ResourceArticle,
  type ResourceArticleInput,
} from '../../data/resources';

/** Delay between the last change and the automatic save. */
export const ARTICLE_SAVE_DEBOUNCE_MS = 1_000;
/** The character counter of the body appears above this length. */
export const BODY_COUNTER_FROM = 90_000;

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';
export type TextProblem = 'required' | 'tooLong' | 'hidden';
export type BodyProblem = 'tooLong' | 'invalid';
export type TagProblem = 'tooLong' | 'hidden' | 'limit';

/** Trimmed NFC text, as Rust will keep it, and why it would refuse it (null: accepted). */
export function checkText(raw: string, max: number): { text: string; problem: TextProblem | null } {
  const text = hbTrim(raw.normalize('NFC'));
  let problem: TextProblem | null = null;
  if (text === '') problem = 'required';
  else if (codePointLength(text) > max) problem = 'tooLong';
  else if (HIDDEN_CHARS.test(text)) problem = 'hidden';
  return { text, problem };
}

/**
 * What the user is typing in one article, and its automatic save: one loop at a time, which picks
 * up the changes made while it writes. Nothing typed is ever overwritten by an answer, and a failed
 * save keeps the change pending. One draft per article: switching article disposes the old one.
 */
export class ArticleDraft {
  private readonly titleState = signal('');
  private readonly bodyState = signal('');
  private readonly categoryState = signal<string | null>(null);
  private readonly tagsState = signal<readonly string[]>([]);
  private readonly tagInputState = signal('');
  private readonly tagProblemState = signal<TagProblem | null>(null);
  private readonly saveStateState = signal<SaveState>('idle');
  private readonly errorState = signal<DataErrorKind | null>(null);
  private readonly missingState = signal(false);

  readonly title = this.titleState.asReadonly();
  readonly body = this.bodyState.asReadonly();
  readonly categoryId = this.categoryState.asReadonly();
  readonly tags = this.tagsState.asReadonly();
  /** Text of the tag field, not a tag yet. */
  readonly tagInput = this.tagInputState.asReadonly();
  readonly tagProblem = this.tagProblemState.asReadonly();
  readonly saveState = this.saveStateState.asReadonly();
  /** Kind of the last failed save. */
  readonly saveError = this.errorState.asReadonly();
  /** The article no longer exists: the text stays on screen to be copied. */
  readonly missing = this.missingState.asReadonly();

  readonly titleProblem = computed(
    () => checkText(this.titleState(), RESOURCE_LIMITS.articleTitleMaxChars).problem,
  );
  readonly bodyProblem = computed<BodyProblem | null>(() => {
    const body = this.bodyState();
    if (body.length > RESOURCE_LIMITS.bodyMaxChars) return 'tooLong';
    return body.includes('\u0000') ? 'invalid' : null;
  });

  private lastValidTitle: string;
  private version = 0;
  private savedVersion = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | null = null;
  private discarded = false;
  private readonly unregister: () => void;

  constructor(
    readonly id: string,
    article: ResourceArticle,
    private readonly persist: (id: string, input: ResourceArticleInput) => Promise<unknown>,
    pendingWrites: PendingWrites,
  ) {
    this.titleState.set(article.title);
    this.lastValidTitle = article.title;
    this.bodyState.set(article.body);
    this.categoryState.set(article.categoryId);
    this.tagsState.set(article.tags);
    // An import or a restoration writes what is pending first.
    this.unregister = pendingWrites.register(() => this.flush());
  }

  setTitle(title: string): void {
    this.titleState.set(title);
    this.changed();
  }

  setBody(body: string): void {
    this.bodyState.set(body);
    this.changed();
  }

  setCategory(categoryId: string | null): void {
    this.categoryState.set(categoryId);
    this.changed();
  }

  setTagInput(text: string): void {
    this.tagInputState.set(text);
    this.tagProblemState.set(null);
  }

  /** Turns the text of the tag field into tags. What cannot be one stays in the field. */
  commitTags(): void {
    const parts = this.tagInputState().split(',');
    let tags = this.tagsState();
    const refused: string[] = [];
    let problem: TagProblem | null = null;
    for (const part of parts) {
      const { text, problem: reason } = checkText(part, RESOURCE_LIMITS.tagMaxChars);
      if (reason === 'required') continue;
      const key = text.toLowerCase();
      if (reason === null && tags.some((tag) => tag.toLowerCase() === key)) continue;
      if (reason === null && tags.length < RESOURCE_LIMITS.maxTagsPerArticle) {
        tags = [...tags, text];
        continue;
      }
      refused.push(part);
      problem = reason ?? 'limit';
    }
    this.tagInputState.set(refused.join(','));
    this.tagProblemState.set(problem);
    if (tags !== this.tagsState()) {
      this.tagsState.set(tags);
      this.changed();
    }
  }

  removeTag(tag: string): void {
    this.tagsState.update((tags) => tags.filter((other) => other !== tag));
    this.tagProblemState.set(null);
    this.changed();
  }

  /** True when leaving would lose something that was typed. */
  hasUnsaved(): boolean {
    const title = this.titleProblem();
    return (
      this.version > this.savedVersion ||
      this.tagInputState().trim() !== '' ||
      // An empty title loses nothing: the last valid one is kept (spec resources 5.5).
      (title !== null && title !== 'required')
    );
  }

  /** Commits the tag field and saves right now. Never rejects. */
  flush(): Promise<void> {
    if (this.discarded) return Promise.resolve();
    this.commitTags();
    return this.saveNow();
  }

  /** Saves right now, leaving the tag field alone (focus moving inside or out of the page). */
  saveNow(): Promise<void> {
    clearTimeout(this.timer);
    if (this.discarded) return Promise.resolve();
    this.running ??= this.drain().finally(() => (this.running = null));
    return this.running;
  }

  /** The user chose to leave without saving: nothing more is written. */
  discard(): void {
    this.discarded = true;
    clearTimeout(this.timer);
  }

  /** The departure that followed `discard` did not happen. */
  resume(): void {
    this.discarded = false;
  }

  /** Writes what is pending, then forgets the draft. The flusher stays until that write is over. */
  dispose(): void {
    void this.flush().finally(this.unregister);
  }

  private changed(): void {
    this.version++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.saveNow(), ARTICLE_SAVE_DEBOUNCE_MS);
  }

  private async drain(): Promise<void> {
    let wrote = false;
    while (
      this.version > this.savedVersion &&
      !this.discarded &&
      !this.missingState() &&
      this.bodyProblem() === null
    ) {
      const version = this.version;
      const { text, problem } = checkText(this.titleState(), RESOURCE_LIMITS.articleTitleMaxChars);
      const title = problem === null ? text : this.lastValidTitle;
      this.saveStateState.set('saving');
      try {
        await this.persist(this.id, {
          title,
          body: this.bodyState(),
          categoryId: this.categoryState(),
          tags: this.tagsState(),
        });
      } catch (error) {
        const kind = error instanceof DataError ? error.kind : 'unknown';
        if (kind === 'not_found') this.missingState.set(true);
        // The version is not acknowledged: the next change, blur or departure tries again.
        this.errorState.set(kind);
        this.saveStateState.set('error');
        return;
      }
      this.savedVersion = version;
      this.lastValidTitle = title;
      this.errorState.set(null);
      wrote = true;
    }
    if (wrote) this.saveStateState.set('saved');
  }
}
