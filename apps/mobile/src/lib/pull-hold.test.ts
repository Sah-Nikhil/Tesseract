import { HOLD_FLAG, HOLD_MAX_MS, RELEASE_FLAG, holdPulledPageForDeviceTest, type HoldFiles } from './pull-hold';

function files(dirUri: string, present: string[]): HoldFiles & { names: Set<string> } {
  const names = new Set(present);
  return { dirUri, names, exists: (n) => names.has(n), remove: (n) => void names.delete(n) };
}

const TEST_DIR = 'file:///data/user/0/com.v3sper.tesseract.test/files/';
const REAL_DIR = 'file:///data/user/0/com.v3sper.tesseract/files/';

describe('v0_37_2 the device-test page hold (review round 3, S3)', () => {
  test('v0_37_2 the real app never holds, even with the flag', async () => {
    const f = files(REAL_DIR, [HOLD_FLAG]);
    expect(await holdPulledPageForDeviceTest(() => f, () => {}, () => Promise.reject(new Error('slept')))).toBe(false);
    expect(f.names.has(HOLD_FLAG)).toBe(true);
  });

  test('v0_37_2 the test app without the flag goes straight on', async () => {
    expect(await holdPulledPageForDeviceTest(() => files(TEST_DIR, []), () => {}, () => Promise.reject(new Error('slept')))).toBe(false);
  });

  test('v0_37_2 a flagged page waits for the release, once, and clears both flags', async () => {
    const f = files(TEST_DIR, [HOLD_FLAG]);
    let slept = 0;
    const sleep = () => {
      slept += 1;
      if (slept === 3) f.names.add(RELEASE_FLAG);
      return Promise.resolve();
    };
    const lines: string[] = [];
    expect(await holdPulledPageForDeviceTest(() => f, (l) => lines.push(l), sleep)).toBe(true);
    expect(slept).toBe(3);
    expect([...f.names]).toEqual([]);
    expect(lines).toHaveLength(2);
  });

  test('v0_37_2 a forgotten hold ends on its own', async () => {
    const f = files(TEST_DIR, [HOLD_FLAG]);
    let t = 0;
    expect(await holdPulledPageForDeviceTest(() => f, () => {}, () => {
      t += 60_000;
      return Promise.resolve();
    }, () => t)).toBe(true);
    expect(t).toBeGreaterThanOrEqual(HOLD_MAX_MS);
  });

  test('v0_37_2 a files dir that cannot be read never fails the pull (review round 4, N6)', async () => {
    const broken = () => {
      throw new Error('no files dir');
    };
    expect(await holdPulledPageForDeviceTest(broken, () => {})).toBe(false);
  });
});
