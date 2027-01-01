import { TestBed } from '@angular/core/testing';
import { IMPORT_TRASH_KEY, UndoNotice } from './undo-notice';

const GROUP = '00000000-0000-4000-8000-000000000001';

describe('UndoNotice after an import', () => {
  afterEach(() => sessionStorage.clear());

  it('reads the group once, then removes it', () => {
    sessionStorage.setItem(IMPORT_TRASH_KEY, GROUP);
    expect(TestBed.inject(UndoNotice).current()).toEqual({ kind: 'import', groupId: GROUP });
    expect(sessionStorage.getItem(IMPORT_TRASH_KEY)).toBeNull();
    TestBed.resetTestingModule();
    expect(TestBed.inject(UndoNotice).current()).toBeNull();
  });

  it.each(['', 'nope', `${GROUP}x`, '<img src=x>'])('ignores "%s" and removes it', (value) => {
    sessionStorage.setItem(IMPORT_TRASH_KEY, value);
    expect(TestBed.inject(UndoNotice).current()).toBeNull();
    expect(sessionStorage.getItem(IMPORT_TRASH_KEY)).toBeNull();
  });
});
