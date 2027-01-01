import { ApplicationInitStatus, Component, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BackupService, ConfigTransferService, type ConfigImportPlan } from '../../core/backup';
import { DashboardStore } from '../../core/dashboard/dashboard.store';
import { provideAppI18n } from '../../core/i18n';
import { FakeDashboardRepository } from '../../core/testing/fake-dashboard.repository';
import { FakeNoteRepository } from '../../core/testing/fake-note.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { FakeTrashRepository } from '../../core/testing/fake-trash.repository';
import { FakeWidgetInstanceRepository } from '../../core/testing/fake-widget-instance.repository';
import { TrashService } from '../../core/trash/trash.service';
import { UndoNotice, type DeletionNotice } from '../../core/trash/undo-notice';
import { provideWidget } from '../../core/widgets';
import { WidgetHostComponent } from '../../core/widgets/widget-host.component';
import {
  DASHBOARD_REPOSITORY,
  SETTINGS_REPOSITORY,
  WIDGET_INSTANCE_REPOSITORY,
  type WidgetInstanceRecord,
} from '../../data';
import { NOTE_REPOSITORY } from '../../data/content.tokens';
import { TRASH_REPOSITORY } from '../../data/trash.tokens';
import { notesWidget } from './notes.definition';

@Component({
  imports: [WidgetHostComponent],
  template: `
    @for (instance of store().instances(); track instance.id) {
      <app-widget-host [instance]="instance" />
    }
  `,
})
class BoardComponent {
  readonly store = input.required<DashboardStore>();
}

describe('Notes widget through the trash', () => {
  it('comes back identical after being deleted right after typing (CA-1)', async () => {
    const dashboards = new FakeDashboardRepository();
    const instances = new FakeWidgetInstanceRepository();
    const trash = new FakeTrashRepository(dashboards, instances);
    const notes = new FakeNoteRepository();
    const home = await dashboards.create({ name: 'Accueil' });
    const record: WidgetInstanceRecord = instances.seed({
      dashboardId: home.id,
      widgetType: 'notes',
      grid: { x: 3, y: 2, w: 4, h: 3 },
      config: { noteId: 'n-1' },
      configVersion: notesWidget.config.version,
    });
    notes.seed({ id: 'n-1', widgetInstanceId: record.id, title: 'Courses', body: 'Lait' });
    TestBed.configureTestingModule({
      providers: [
        provideAppI18n(),
        provideRouter([{ path: '**', children: [] }]),
        provideWidget(notesWidget),
        { provide: DASHBOARD_REPOSITORY, useValue: dashboards },
        { provide: WIDGET_INSTANCE_REPOSITORY, useValue: instances },
        { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
        { provide: TRASH_REPOSITORY, useValue: trash },
        { provide: NOTE_REPOSITORY, useValue: notes },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const store = TestBed.inject(DashboardStore);
    await store.open(home.id, 'Accueil');
    const fixture = TestBed.createComponent(BoardComponent);
    fixture.componentRef.setInput('store', store);
    const el = fixture.nativeElement as HTMLElement;
    const body = () => el.querySelector<HTMLTextAreaElement>('[data-testid="notes-body"]');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(body()?.value).toBe('Lait');
    });

    const field = body() as HTMLTextAreaElement;
    field.value = 'Lait et pain';
    field.dispatchEvent(new Event('input'));
    const trashWidget = trash.trashWidget.bind(trash);
    let savedAtTrashTime: string | undefined;
    vi.spyOn(trash, 'trashWidget').mockImplementation((group, id) => {
      savedAtTrashTime = notes.notes.get('n-1')?.body;
      return trashWidget(group, id);
    });
    (el.querySelector('[data-testid="widget-menu"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (el.querySelector('[data-testid="widget-menu-remove"]') as HTMLButtonElement).click();
    const notice = TestBed.inject(UndoNotice);
    await vi.waitFor(() => expect(notice.current()).not.toBeNull());
    fixture.detectChanges();
    expect(savedAtTrashTime).toBe('Lait et pain');
    expect(body()).toBeNull();

    expect(await TestBed.inject(TrashService).undo(notice.current() as DeletionNotice)).toBeNull();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(body()?.value).toBe('Lait et pain');
    });
    expect(el.querySelector<HTMLInputElement>('[data-testid="notes-title"]')?.value).toBe(
      'Courses',
    );
    expect(store.instances()).toEqual([record]);
  });
});

describe('Notes widget, export then import (CA-21)', () => {
  it('shows the note in one widget only once the replaced one is restored', async () => {
    const ID = (k: number) => `00000000-0000-4000-8000-${String(k).padStart(12, '0')}`;
    const dashboards = new FakeDashboardRepository();
    const instances = new FakeWidgetInstanceRepository();
    const trash = new FakeTrashRepository(dashboards, instances);
    const notes = new FakeNoteRepository();
    const home = await dashboards.create({ id: ID(1), name: 'Accueil' });
    const record = instances.seed({
      id: ID(2),
      dashboardId: home.id,
      widgetType: 'notes',
      grid: { x: 0, y: 0, w: 4, h: 3 },
      config: { noteId: ID(3) },
      configVersion: notesWidget.config.version,
    });
    notes.seed({ id: ID(3), widgetInstanceId: record.id, title: 'Courses', body: 'Lait' });
    let file = '';
    const backup = {
      isAvailable: () => true,
      saveConfigFile: (text: string) => {
        file = text;
        return Promise.resolve(true);
      },
      // What the Rust import does (see import_trash_tests): the widget absent from the file goes
      // to the trash with its note, and the widgets of the file are created.
      applyConfigImport: async (plan: ConfigImportPlan) => {
        await trash.trashWidget(ID(9), record.id);
        for (const dashboard of plan.dashboards) {
          for (const widget of dashboard.widgets) {
            instances.seed({
              id: widget.id,
              dashboardId: dashboard.id,
              widgetType: widget.widgetType,
              grid: widget.grid,
              config: JSON.parse(widget.config) as { noteId: string },
              configVersion: widget.configVersion,
            });
          }
        }
        return { trashGroupId: ID(9) };
      },
    };
    TestBed.configureTestingModule({
      providers: [
        provideAppI18n(),
        provideRouter([{ path: '**', children: [] }]),
        provideWidget(notesWidget),
        { provide: DASHBOARD_REPOSITORY, useValue: dashboards },
        { provide: WIDGET_INSTANCE_REPOSITORY, useValue: instances },
        { provide: SETTINGS_REPOSITORY, useValue: new FakeSettingsRepository() },
        { provide: TRASH_REPOSITORY, useValue: trash },
        { provide: NOTE_REPOSITORY, useValue: notes },
        { provide: BackupService, useValue: backup },
      ],
    });
    await TestBed.inject(ApplicationInitStatus).donePromise;
    const transfer = TestBed.inject(ConfigTransferService);
    const service = TestBed.inject(TrashService);
    const store = TestBed.inject(DashboardStore);
    await transfer.exportToFile();
    // A file that replaces the widget by another one naming the same note.
    const analysis = await transfer.analyze(file.replaceAll(ID(2), ID(4)));
    if (!analysis.ok) throw new Error(JSON.stringify(analysis.issues));
    const { trashGroupId } = await transfer.apply(analysis.plan);
    const stored = [...notes.notes.values()];
    await service.restore(trashGroupId!);
    store.close();
    await store.open(home.id, 'Accueil');

    const fixture = TestBed.createComponent(BoardComponent);
    fixture.componentRef.setInput('store', store);
    const el = fixture.nativeElement as HTMLElement;
    const values = () =>
      Array.from(
        el.querySelectorAll<HTMLTextAreaElement>('[data-testid="notes-body"]'),
        (a) => a.value,
      );
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(store.instances()).toHaveLength(2);
      expect(values()).toContain('Lait');
    });
    await fixture.whenStable();
    fixture.detectChanges();
    // Exactly one widget shows the note, the other one no copy of it.
    expect(values().filter((v) => v === 'Lait')).toHaveLength(1);
    expect(values().filter((v) => v !== 'Lait' && v !== '')).toEqual([]);
    // No note lost, none duplicated.
    expect([...notes.notes.values()]).toEqual(stored);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ widgetInstanceId: ID(2), title: 'Courses', body: 'Lait' });
  });
});
