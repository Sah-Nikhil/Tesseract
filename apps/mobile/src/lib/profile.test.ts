const mockFiles = new Map<string, string>();
const mockStore = new Map<string, string>();

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: (k: string) => Promise.resolve(mockStore.get(k) ?? null),
    setItem: (k: string, v: string) => Promise.resolve(void mockStore.set(k, v)),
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
      mockFiles.set(to.uri, mockFiles.get(this.uri)!);
      return Promise.resolve();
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

  test('v0_45_1 the first letter is a whole one', () => {
    const { initialOf } = fresh();
    expect(initialOf('  nikhil')).toBe('N');
    expect(initialOf('😀 me')).toBe('😀');
    expect(initialOf('   ')).toBeNull();
  });
});
