import type { IdGenerator } from '../clock';
import type { LinkChoice, ResourceLinkChoice, ResourceLinkRepository } from '../resources';
import { invokeCommand } from './invoke-command';
import { parseResourceLinkChoice, parseResourceLinkChoiceList } from './resource-wire';

/** ResourceLinkRepository over the `resource_link_*` Rust commands. */
export class TauriResourceLinkRepository implements ResourceLinkRepository {
  constructor(private readonly newId: IdGenerator) {}

  async list(): Promise<ResourceLinkChoice[]> {
    return parseResourceLinkChoiceList(await invokeCommand<unknown>('resource_link_list', {}));
  }

  /** The id is only used for a new address: Rust keeps the id of an existing choice. */
  async set(url: string, choice: LinkChoice): Promise<ResourceLinkChoice> {
    return parseResourceLinkChoice(
      await invokeCommand<unknown>('resource_link_set', {
        input: { id: this.newId(), url, choice },
      }),
    );
  }

  remove(id: string): Promise<boolean> {
    return invokeCommand<boolean>('resource_link_delete', { id });
  }
}
