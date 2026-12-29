import { closeUndo, offerUndo, SEND_AFTER_MS, UNDO_MS, undoable } from './undo-trash';

describe('v0_45_1 the Undo bar', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    closeUndo();
    jest.useRealTimers();
  });

  test('v0_45_1 it is gone before the desktop can be told', () => {
    offerUndo({ id: 'a', title: 'A' });
    jest.advanceTimersByTime(UNDO_MS);
    expect(undoable()).toBeNull();
    expect(SEND_AFTER_MS).toBeGreaterThan(UNDO_MS);
  });

  test('v0_45_1 a second delete gets its whole time', () => {
    offerUndo({ id: 'a', title: 'A' });
    jest.advanceTimersByTime(UNDO_MS - 100);
    offerUndo({ id: 'b', title: 'B' });
    jest.advanceTimersByTime(UNDO_MS - 100);
    expect(undoable()?.id).toBe('b');
    jest.advanceTimersByTime(100);
    expect(undoable()).toBeNull();
  });
});
