import type { IdGenerator } from '../clock';
import type { Reminder, ReminderDelivery, ReminderInput } from '../models';
import type { DeliveryKey, MarkSeenTarget, ReminderRepository } from '../repositories';
import { invokeCommand } from './invoke-command';

/** Exact wire shape of ReminderInputDto: no extra field (deny_unknown_fields on the Rust side). */
function wireInput(input: ReminderInput): ReminderInput {
  return {
    title: input.title,
    startLocal: input.startLocal,
    timeZone: input.timeZone,
    rrule: input.rrule,
    exdates: [...input.exdates],
    enabled: input.enabled,
  };
}

/** ReminderRepository over the `reminder_*` Rust commands. */
export class TauriReminderRepository implements ReminderRepository {
  constructor(private readonly newId: IdGenerator) {}

  list(): Promise<Reminder[]> {
    return invokeCommand<Reminder[]>('reminder_list');
  }

  create(
    input: ReminderInput & { readonly id?: string; readonly alarm?: boolean },
  ): Promise<Reminder> {
    return invokeCommand<Reminder>('reminder_create', {
      input: { id: input.id ?? this.newId(), ...wireInput(input), alarm: input.alarm ?? false },
    });
  }

  update(id: string, input: ReminderInput): Promise<Reminder> {
    return invokeCommand<Reminder>('reminder_update', { id, input: wireInput(input) });
  }

  remove(id: string): Promise<boolean> {
    return invokeCommand<boolean>('reminder_delete', { id });
  }

  unseenDeliveries(limit: number): Promise<ReminderDelivery[]> {
    return invokeCommand<ReminderDelivery[]>('reminder_unseen_deliveries', { limit });
  }

  markSeen(target: MarkSeenTarget): Promise<number> {
    // Exact wire shape of MarkSeenDto and SeenKeyDto (deny_unknown_fields).
    const key = ({ reminderId, occurrenceKey }: DeliveryKey): DeliveryKey => ({
      reminderId,
      occurrenceKey,
    });
    const wire =
      target.kind === 'many'
        ? { kind: 'many', items: target.items.map(key) }
        : { kind: 'one', ...key(target) };
    return invokeCommand<number>('reminder_mark_seen', { target: wire });
  }
}
