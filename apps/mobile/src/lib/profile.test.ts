const mockFiles = new Map<string, string>();
const mockStore = new Map<string, string>();
const mockFails = { get: false, set: false };
/** Resolves a copy by hand, by its source. */
const mockHeld = new Map<string, () => void>();
let mockIds = 0;

jest.mock('./uuid', () => ({ uuidv7: () => `id${++mockIds}` }));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: (k: string) => (mockFails.get ? Promise.reject(new Error('busy')) : Promise.resolve(mockStore.get(k) ?? null)),
    setItem: (k: string, v: string) => (mockFails.set ? Promise.reject(new Error('full')) : Promise.resolve(void mockStore.set(k, v))),
  },
}));
jest.mock('expo-file-system', () => {
  const join = (parts: unknown[]) => parts.map((p) => (typeof p === 'string' ? p : (p as { uri: string }).uri)).join('/');
  class File {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    get exists() {
      return mockFiles.has(this.uri);
    }
    delete() {
      mockFiles.delete(this.uri);
    }
    copy(to: File): Promise<void> {
      if (!mockFiles.has(this.uri)) return Promise.reject(new Error("no such picture"));
      const put = () => void mockFiles.set(to.uri, mockFiles.get(this.uri)!);
      if (!this.uri.includes('slow')) return Promise.resolve(put());
      return new Promise((resolve) => mockHeld.set(this.uri, () => resolve(put())));
    }
  }
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) {
      this.uri = join(parts);
    }
    create() {}
  }
  return { File, Directory, Paths: { document: 'file:///files' } };
});

type Module = typeof import('./profile');
const fresh = (): Module => {
  let mod!: Module;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- a new copy is a new launch
    mod = require('./profile') as Module;
  });
  return mod;
};
const kept = () => JSON.parse(mockStore.get('tesseract.profile') ?? '{}') as { name?: string; picture?: string | null };

beforeEach(() => {
  mockFiles.clear();
  mockStore.clear();
  mockFails.get = mockFails.set = false;
});

describe('v0_45_1 the profile', () => {
  test('v0_45_1 changing one half after a launch keeps the other', async () => {
    mockStore.set('tesseract.profile', JSON.stringify({ name: 'Asha', picture: '1.jpg' }));
    await fresh().setProfileName('  Meera ');
    expect(kept()).toEqual({ name: 'Meera', picture: '1.jpg' });
  });

  test('v0_45_1 a new picture replaces the old file, and a failed one leaves it', async () => {
    const p = fresh();
    mockFiles.set('cache/a', 'A');
    await p.setProfilePicture('cache/a');
    const first = kept().picture!;
    await expect(p.setProfilePicture('cache/gone')).rejects.toThrow('no such picture');
    expect(kept().picture).toBe(first);
    expect(mockFiles.has(`file:///files/profile/${first}`)).toBe(true);
    await p.setProfilePicture(null);
    expect(kept().picture).toBeNull();
    expect([...mockFiles.keys()]).toEqual(['cache/a']);
  });

  test('v0_45_1 a picture chosen while the last one is still copied is the one that stays', async () => {
    const p = fresh();
    mockFiles.set('cache/slow-a', 'A').set('cache/b', 'B');
    const a = p.setProfilePicture('cache/slow-a');
    const b = p.setProfilePicture('cache/b');
    for (let i = 0; i < 20 && !mockHeld.has('cache/slow-a'); i++) await Promise.resolve();
    mockHeld.get('cache/slow-a')!();
    await Promise.all([a, b]);
    expect([...mockFiles.keys()].filter((f) => f.startsWith('file:')).map((f) => mockFiles.get(f))).toEqual(['B']);
    expect(mockFiles.get(`file:///files/profile/${kept().picture!}`)).toBe('B');
  });

  test('v0_45_1 a store that could not be read is not an empty one', async () => {
    mockStore.set('tesseract.profile', JSON.stringify({ name: 'Asha', picture: '1.jpg' }));
    const p = fresh();
    mockFails.get = true;
    await expect(p.setProfileName('Meera')).rejects.toThrow('busy');
    mockFails.get = false;
    await p.setProfileName('Meera');
    expect(kept()).toEqual({ name: 'Meera', picture: '1.jpg' });
  });

  test('v0_45_1 a removal that could not be stored keeps the picture and its file', async () => {
    const p = fresh();
    mockFiles.set('cache/a', 'A');
    await p.setProfilePicture('cache/a');
    mockFails.set = true;
    await expect(p.setProfilePicture(null)).rejects.toThrow('full');
    expect(mockFiles.has(`file:///files/profile/${kept().picture!}`)).toBe(true);
  });

  test('v0_45_1 the first letter is a whole one', () => {
    const { initialOf } = fresh();
    expect(initialOf('  nikhil')).toBe('N');
    expect(initialOf('😀 me')).toBe('😀');
    expect(initialOf('श्रेया')).toBe('श्रे');
    expect(initialOf('👩🏽‍💻 Maya')).toBe('👩🏽‍💻');
    expect(initialOf('🇮🇳 Asha')).toBe('🇮🇳');
    expect(initialOf('   ')).toBeNull();
  });
});
