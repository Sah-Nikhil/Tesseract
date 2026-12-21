import { createNoteWriteGate, sendPendingSnapshot } from './note-session';

test('a snapshot taken before restore is not sent after the restore changes the note', async () => {
  const gate = createNoteWriteGate();
  const stamp = gate.pullStamp();
  await gate.hold('n', () => { gate.markChanged('n'); return Promise.resolve(); });
  const send = jest.fn();
  await expect(sendPendingSnapshot(gate, stamp, 'n', send)).rejects.toThrow('note changed during restore');
  expect(send).not.toHaveBeenCalled();
});

test('restore waits for an already running snapshot send', async () => {
  const gate = createNoteWriteGate();
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const send = sendPendingSnapshot(gate, gate.pullStamp(), 'n', () => blocked);
  let restored = false;
  const restore = gate.hold('n', () => { restored = true; return Promise.resolve(); });
  await Promise.resolve();
  expect(restored).toBe(false);
  release();
  await send;
  await restore;
  expect(restored).toBe(true);
});
