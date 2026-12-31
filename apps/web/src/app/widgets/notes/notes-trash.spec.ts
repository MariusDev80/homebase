import { ApplicationInitStatus, Component, input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { DashboardStore } from '../../core/dashboard/dashboard.store';
import { provideAppI18n } from '../../core/i18n';
import { FakeDashboardRepository } from '../../core/testing/fake-dashboard.repository';
import { FakeNoteRepository } from '../../core/testing/fake-note.repository';
import { FakeSettingsRepository } from '../../core/testing/fake-settings.repository';
import { FakeTrashRepository } from '../../core/testing/fake-trash.repository';
import { FakeWidgetInstanceRepository } from '../../core/testing/fake-widget-instance.repository';
import { TrashService } from '../../core/trash/trash.service';
import { UndoNotice, type Notice } from '../../core/trash/undo-notice';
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

    expect(await TestBed.inject(TrashService).undo(notice.current() as Notice)).toBeNull();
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
