import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  output,
  signal,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { buildCategoryTree, type CategoryNode } from '../../core/resources/category-tree';
import { ResourceStore } from '../../core/resources/resource.store';
import { DataError } from '../../data';
import { RESOURCE_LIMITS, type ResourceCategory } from '../../data/resources';

interface Entry {
  readonly category: ResourceCategory;
  /** A root category has depth 1. */
  readonly depth: number;
  /** Levels of the subtree, the category itself included. */
  readonly height: number;
  readonly hasChildren: boolean;
  /** Names from the root down to the category. */
  readonly path: string;
}

/** `scope` is 'add' or the id of the category the failure belongs to. */
interface Failure {
  readonly scope: string;
  readonly key: string;
}

const ADD = 'add';

/** Depth first, in the displayed order. */
function flatten(nodes: readonly CategoryNode[], depth: number, prefix: string): Entry[] {
  return nodes.flatMap((node) => {
    const path = prefix + node.category.name;
    const below = flatten(node.children, depth + 1, `${path} › `);
    const height = 1 + Math.max(0, ...below.map((entry) => entry.depth - depth));
    const hasChildren = node.children.length > 0;
    return [{ category: node.category, depth, height, hasChildren, path }, ...below];
  });
}

function errorKey(error: unknown, action: 'save' | 'remove'): string {
  const kind = error instanceof DataError ? error.kind : 'unknown';
  const base = 'resources.categories.errors';
  switch (kind) {
    case 'conflict':
      return `${base}.${action === 'save' ? 'duplicate' : 'hasChildren'}`;
    case 'forbidden':
      return `${base}.limit`;
    case 'not_found':
      return `${base}.notFound`;
    case 'invalid_input':
      return `${base}.invalid`;
    case 'unavailable':
      return `${base}.unavailable`;
    default:
      return `${base}.generic`;
  }
}

/** Panel to add, rename, move and delete the categories (spec resources 5.2). */
@Component({
  selector: 'app-category-manager',
  imports: [TranslocoPipe],
  templateUrl: './category-manager.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block', '(keydown.escape)': 'onEscape($event)' },
})
export class CategoryManagerComponent {
  private readonly store = inject(ResourceStore);
  private readonly transloco = inject(TranslocoService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly closed = output<void>();

  protected readonly nameMaxChars = RESOURCE_LIMITS.categoryNameMaxChars;
  protected readonly entries = computed(() =>
    flatten(buildCategoryTree(this.store.categories()).roots, 1, ''),
  );
  protected readonly full = computed(
    () => this.store.categories().length >= RESOURCE_LIMITS.maxCategories,
  );

  protected readonly addName = signal('');
  private readonly addParent = signal<string | null>(null);
  protected readonly edit = signal<{
    readonly id: string;
    readonly name: string;
    readonly parentId: string | null;
  } | null>(null);
  protected readonly confirming = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly failure = signal<Failure | null>(null);
  protected readonly announcement = signal('');

  /** Parents a new category can have. */
  protected readonly addParents = computed(() =>
    this.entries().filter((entry) => entry.depth < RESOURCE_LIMITS.maxCategoryDepth),
  );
  protected readonly selectedAddParent = computed(() =>
    this.allowed(this.addParents(), this.addParent()),
  );

  /** Parents the edited category can move to: not itself, not below it, within the depth limit. */
  protected readonly editParents = computed(() => {
    const id = this.edit()?.id;
    const entries = this.entries();
    const start = entries.findIndex((entry) => entry.category.id === id);
    const moved = entries[start];
    if (!moved) return [];
    // Its descendants follow it in depth-first order.
    let end = start + 1;
    while (end < entries.length && (entries[end]?.depth ?? 0) > moved.depth) end++;
    return entries.filter(
      (entry, index) =>
        (index < start || index >= end) &&
        entry.depth + moved.height <= RESOURCE_LIMITS.maxCategoryDepth,
    );
  });
  protected readonly selectedEditParent = computed(() =>
    this.allowed(this.editParents(), this.edit()?.parentId ?? null),
  );

  /** What the deletion being confirmed does to the articles. */
  protected readonly removal = computed(() => {
    const entry = this.entries().find((e) => e.category.id === this.confirming());
    if (!entry) return null;
    const { id, name, parentId } = entry.category;
    const count = this.store.articles().filter((a) => a.categoryId === id).length;
    const parent = this.entries().find((e) => e.category.id === parentId);
    const suffix = count === 0 ? 'None' : count === 1 ? 'One' : 'Many';
    return {
      key: `resources.categories.confirm${suffix}`,
      params: {
        name,
        count,
        target: parent?.category.name ?? this.transloco.translate('resources.list.uncategorized'),
      },
    };
  });

  constructor() {
    this.focus('[data-focus="back"]');
  }

  protected onAddName(event: Event): void {
    this.addName.set((event.target as HTMLInputElement).value);
  }

  protected onAddParent(event: Event): void {
    this.addParent.set((event.target as HTMLSelectElement).value || null);
  }

  protected onEditName(event: Event): void {
    const name = (event.target as HTMLInputElement).value;
    this.edit.update((edit) => edit && { ...edit, name });
  }

  protected onEditParent(event: Event): void {
    const parentId = (event.target as HTMLSelectElement).value || null;
    this.edit.update((edit) => edit && { ...edit, parentId });
  }

  protected async add(event: Event): Promise<void> {
    // The CSP forbids form submission (form-action 'none'): the form is handled here.
    event.preventDefault();
    if (this.busy() || this.full()) return;
    this.cancelRowAction();
    const name = this.validName(this.addName(), ADD);
    if (name === null) {
      this.focus('#category-add-name');
      return;
    }
    await this.commit(ADD, 'save', async () => {
      await this.store.createCategory({ name, parentId: this.selectedAddParent() });
      this.addName.set('');
      this.announce('added', name);
    });
    this.focus('#category-add-name');
  }

  protected openEdit(category: ResourceCategory): void {
    this.cancelRowAction();
    const { id, name, parentId } = category;
    this.edit.set({ id, name, parentId });
    this.focus('#category-edit-name');
  }

  protected cancelEdit(): void {
    const id = this.edit()?.id;
    this.cancelRowAction();
    if (id) this.focusRow(id, 'edit');
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    const edit = this.edit();
    if (!edit || this.busy()) return;
    const name = this.validName(edit.name, edit.id);
    if (name === null) {
      this.focus('#category-edit-name');
      return;
    }
    const saved = await this.commit(edit.id, 'save', async () => {
      await this.store.updateCategory(edit.id, { name, parentId: this.selectedEditParent() });
      this.edit.set(null);
      this.announce('saved', name);
    });
    if (saved) this.focusRow(edit.id, 'edit');
    else this.focus('#category-edit-name', '[data-focus="back"]');
  }

  protected askRemove(id: string): void {
    this.cancelRowAction();
    this.confirming.set(id);
    this.focus('[data-focus="confirm-cancel"]');
  }

  protected cancelRemove(): void {
    const id = this.confirming();
    this.cancelRowAction();
    if (id) this.focusRow(id, 'remove');
  }

  protected async remove(category: ResourceCategory): Promise<void> {
    if (this.busy()) return;
    const { id, name } = category;
    const index = this.entries().findIndex((entry) => entry.category.id === id);
    const removed = await this.commit(id, 'remove', async () => {
      await this.store.removeCategory(id);
      this.confirming.set(null);
      this.announce('removed', name);
    });
    if (!removed) {
      this.focus('[data-focus="confirm-cancel"]', '[data-focus="back"]');
      return;
    }
    const entries = this.entries();
    const next = entries[Math.min(index, entries.length - 1)];
    if (next) this.focusRow(next.category.id, 'edit');
    else this.focus('#category-add-name');
  }

  /** Escape leaves the row action in progress, else the panel. */
  protected onEscape(event: Event): void {
    event.preventDefault();
    if (this.busy()) return;
    if (this.edit()) this.cancelEdit();
    else if (this.confirming()) this.cancelRemove();
    else this.closed.emit();
  }

  private cancelRowAction(): void {
    this.edit.set(null);
    this.confirming.set(null);
    this.failure.set(null);
  }

  private allowed(parents: readonly Entry[], id: string | null): string | null {
    return parents.some((entry) => entry.category.id === id) ? id : null;
  }

  private validName(raw: string, scope: string): string | null {
    const name = raw.normalize('NFC').trim();
    const length = [...name].length;
    if (length >= 1 && length <= this.nameMaxChars) {
      this.failure.set(null);
      return name;
    }
    this.failure.set({ scope, key: 'resources.categories.errors.nameInvalid' });
    return null;
  }

  /** Never rejects: a failure is shown next to what caused it. */
  private async commit(
    scope: string,
    action: 'save' | 'remove',
    run: () => Promise<void>,
  ): Promise<boolean> {
    this.busy.set(true);
    this.failure.set(null);
    try {
      await run();
      return true;
    } catch (error) {
      this.failure.set({ scope, key: errorKey(error, action) });
      // The list on screen is stale: read it again.
      const kind = error instanceof DataError ? error.kind : null;
      if (kind === 'not_found' || (kind === 'conflict' && action === 'remove')) {
        await this.store.reload();
      }
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  private announce(event: 'added' | 'saved' | 'removed', name: string): void {
    this.announcement.set(this.transloco.translate(`resources.categories.${event}`, { name }));
  }

  private focusRow(id: string, control: 'edit' | 'remove'): void {
    this.focus(`[data-category-row="${id}"] [data-focus="${control}"]`, '[data-focus="back"]');
  }

  /** Focuses the first selector found once the view is up to date. */
  private focus(...selectors: string[]): void {
    afterNextRender(
      () => {
        for (const selector of selectors) {
          const target = this.host.nativeElement.querySelector<HTMLElement>(selector);
          if (target) {
            target.focus();
            return;
          }
        }
      },
      { injector: this.injector },
    );
  }
}
