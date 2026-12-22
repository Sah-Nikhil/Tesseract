import type { DB } from '@op-engineering/op-sqlite';
import { ensureAttachmentDownloaded } from './attachments';

const mockFiles = new Map<string, string>();
const mockListRemote = jest.fn();
const mockDownload = jest.fn();
let mockGeneration = 0;
let mockVaultId = 'vault-a';
let mockNextPath = 0;
let mockRows: LocalAttachment[] = [];

interface LocalAttachment {
  id: string;
  objectId: string;
  filePath: string;
  mimeType: string;
  localPath: string | null;
  downloaded: boolean;
}

jest.mock('expo-file-system', () => ({
  Directory: class {
    readonly parent: string;
    readonly name: string;
    constructor(parent: string, name: string) {
      this.parent = parent;
      this.name = name;
    }
    get uri() { return `${this.parent}/${this.name}`; }
    create() {}
  },
  File: class {
    readonly parent: string | { uri: string };
    readonly name?: string;
    constructor(parent: string | { uri: string }, name?: string) {
      this.parent = parent;
      this.name = name;
    }
    get uri() { return typeof this.parent === 'string' ? this.parent : `${this.parent.uri}/${this.name}`; }
    delete() { mockFiles.delete(this.uri); }
  },
  Paths: { document: 'file:///phone' },
}));
jest.mock('../db/queries', () => ({ listAttachmentsForObject: () => Promise.resolve([...mockRows]) }));
jest.mock('../lib/pairing-store', () => ({
  getCredentialGeneration: () => mockGeneration,
  isCredentialCurrent: (generation: number) => generation === mockGeneration,
  loadPairing: () => Promise.resolve({ vaultId: mockVaultId }),
}));
jest.mock('../lib/uuid', () => ({ uuidv7: () => `download-${++mockNextPath}` }));
jest.mock('./client', () => ({
  apiForPairing: (generation: number) => ({
    listAttachments: (objectId: string) => mockListRemote(generation, objectId),
    downloadAttachment: (attachmentId: string, dest: { uri: string }) => mockDownload(generation, attachmentId, dest),
  }),
}));

function attachment(filePath: string): LocalAttachment {
  return { id: 'file-id', objectId: 'object-id', filePath, mimeType: 'audio/mp4', localPath: null, downloaded: false };
}

function phone() {
  // The mock matches the asynchronous database interface.
  // eslint-disable-next-line @typescript-eslint/require-await
  const execute = jest.fn(async (sql: string, params: string[] = []) => {
    if (sql.startsWith('SELECT value')) return { rows: [{ value: mockVaultId }] };
    if (sql.startsWith('UPDATE attachments')) {
      const row = mockRows.find((r) => r.id === params[1] && r.objectId === params[2] && r.filePath === params[3]);
      if (!row || row.downloaded) return { rowsAffected: 0 };
      row.localPath = params[0];
      row.downloaded = true;
      return { rowsAffected: 1 };
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  });
  const transaction = async (write: (tx: { execute: typeof execute; commit: () => Promise<void> }) => Promise<void>) =>
    write({ execute, commit: () => Promise.resolve() });
  return { db: { execute, transaction } as unknown as DB, execute };
}

beforeEach(() => {
  mockFiles.clear();
  mockListRemote.mockReset();
  mockDownload.mockReset();
  mockGeneration = 0;
  mockVaultId = 'vault-a';
  mockNextPath = 0;
  mockRows = [];
});

it('v0_37_1 late attachment metadata cannot land on an Object kept for the new Vault', async () => {
  const { db, execute } = phone();
  const requested = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<LocalAttachment[]>();
  mockListRemote.mockImplementationOnce(() => {
    requested.resolve();
    return reply.promise;
  });

  const fromA = ensureAttachmentDownloaded(db, 'object-id');
  await requested.promise;
  mockGeneration += 1;
  mockVaultId = 'vault-b';
  reply.resolve([attachment('vault-a/path')]);

  await expect(fromA).resolves.toBeNull();
  expect(execute.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(false);
  expect(mockDownload).not.toHaveBeenCalled();
});

it('v0_37_1 a late file from a previous Vault cannot overwrite or remove the new Vault’s cached file', async () => {
  const { db } = phone();
  mockRows = [attachment('vault-a/path')];
  const downloading = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  mockDownload.mockImplementation(async (generation: number, _id: string, dest: { uri: string }) => {
    if (generation === 0) {
      downloading.resolve();
      await finish.promise;
    }
    mockFiles.set(dest.uri, generation === 0 ? 'bytes from A' : 'bytes from B');
  });

  const fromA = ensureAttachmentDownloaded(db, 'object-id');
  await downloading.promise;
  mockGeneration += 1;
  mockVaultId = 'vault-b';
  mockRows = [attachment('vault-b/path')];
  const fromB = await ensureAttachmentDownloaded(db, 'object-id');
  finish.resolve();

  await expect(fromA).resolves.toBeNull();
  expect(fromB).toBe('file:///phone/attachments/download-2.mp4');
  expect(mockRows[0].localPath).toBe(fromB);
  expect([...mockFiles]).toEqual([[fromB, 'bytes from B']]);
});

