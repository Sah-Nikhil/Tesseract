import { SYNC_PROTOCOL, SYNC_PROTOCOL_HEADER, VAULT_ID_HEADER } from '@tesseract/shared';

import {
  attachmentDownloadRequest,
  attachmentUploadRequest,
  downloadFailure,
  uploadOutcome,
} from './attachment-transfer';

const BASE = 'http://100.102.140.112:7415';
const stored = {
  id: 'att-1',
  objectId: 'obj-1',
  filePath: 'attachments/att-1.mp4',
  mimeType: 'video/mp4',
  extractedText: null,
  createdAt: 1_759_247_000_000,
};

describe('v0_31_12 an attachment is sent from disk, not from memory', () => {
  it('v0_31_12 the upload goes to the route the desktop serves, with the token and the MIME type', () => {
    // The 2026-09-30 phone: a 150 MB video, read whole to be sent, ended every sync in
    // OutOfMemoryError. The native upload needs only a URL and headers.
    const req = attachmentUploadRequest(BASE, 'tok', { id: 'att-1', objectId: 'obj-1', mimeType: 'video/mp4' });
    expect(req.url).toBe(`${BASE}/attachments/att-1?objectId=obj-1`);
    // v0.37.1 round 10 (ADR-0059): and this phone's sync protocol.
    expect(req.headers).toEqual({
      Authorization: 'Bearer tok',
      [SYNC_PROTOCOL_HEADER]: String(SYNC_PROTOCOL),
      'Content-Type': 'video/mp4',
    });
  });

  it('v0_31_12 a file with no MIME type is sent as plain bytes', () => {
    const none = attachmentUploadRequest(BASE, 'tok', { id: 'a', objectId: 'o', mimeType: null });
    expect(none.headers['Content-Type']).toBe('application/octet-stream');
    const empty = attachmentUploadRequest(BASE, 'tok', { id: 'a', objectId: 'o', mimeType: '' });
    expect(empty.headers['Content-Type']).toBe('application/octet-stream');
  });

  it('v0_31_12 an id cannot add a path segment or a query parameter', () => {
    const req = attachmentUploadRequest(BASE, 'tok', { id: 'a/../b', objectId: 'o&objectId=x', mimeType: null });
    expect(req.url).toBe(`${BASE}/attachments/a%2F..%2Fb?objectId=o%26objectId%3Dx`);
    expect(attachmentDownloadRequest(BASE, 'tok', 'a?b').url).toBe(`${BASE}/attachments/a%3Fb`);
  });

  it('v0_31_12 the download asks for the file with the token and the sync protocol only', () => {
    const req = attachmentDownloadRequest(BASE, 'tok', 'att-1');
    expect(req.url).toBe(`${BASE}/attachments/att-1`);
    expect(req.headers).toEqual({ Authorization: 'Bearer tok', [SYNC_PROTOCOL_HEADER]: String(SYNC_PROTOCOL) });
  });
});

describe('v0_31_12 what the desktop answered to an upload', () => {
  it('v0_31_12 a stored file comes back as the attachment row, with the path the desktop gave it', () => {
    const outcome = uploadOutcome({ status: 200, headers: {}, body: JSON.stringify(stored) }, 'vault-paired');
    expect(outcome).toEqual({ kind: 'ok', attachment: stored });
  });

  it('v0_31_12 a 401 from our own Vault unpairs, as it does for every other request', () => {
    const own = { [VAULT_ID_HEADER]: 'vault-paired' };
    expect(uploadOutcome({ status: 401, headers: own, body: '' }, 'vault-paired')).toEqual({ kind: 'unauthorized' });
    // A desktop too old to name itself: the old reading, a real revocation.
    expect(uploadOutcome({ status: 401, headers: {}, body: '' }, 'vault-paired')).toEqual({ kind: 'unauthorized' });
    expect(uploadOutcome({ status: 401, headers: null }, 'vault-paired')).toEqual({ kind: 'unauthorized' });
  });

  it('v0_31_12 a 401 from another Vault keeps the pairing and drops the route', () => {
    const other = { [VAULT_ID_HEADER]: 'vault-new' };
    expect(uploadOutcome({ status: 401, headers: other, body: '' }, 'vault-paired')).toEqual({
      kind: 'unreachable',
      status: 401,
    });
    // Header names are case-insensitive; the native client is free to change the case.
    const shouting = { [VAULT_ID_HEADER.toUpperCase()]: 'vault-new' };
    expect(uploadOutcome({ status: 401, headers: shouting, body: '' }, 'vault-paired').kind).toBe('unreachable');
  });

  it('v0_31_12 a refusal keeps its status and what the desktop said', () => {
    // 413 is the desktop's 210 MiB body limit; the file stays queued either way.
    expect(uploadOutcome({ status: 413, headers: {}, body: 'length limit exceeded' }, 'v')).toEqual({
      kind: 'error',
      status: 413,
      body: 'length limit exceeded',
    });
    expect(uploadOutcome({ status: 500, headers: {}, body: null }, 'v')).toEqual({ kind: 'error', status: 500, body: '' });
    // The status decides, not the shape of the body.
    expect(uploadOutcome({ status: 404, headers: {}, body: JSON.stringify(stored) }, 'v').kind).toBe('error');
  });

  it('v0_31_12 a 2xx that is not an attachment is not a finished upload', () => {
    // `clearAttachmentNeedsPush` writes `filePath`; without one the row must stay queued.
    expect(uploadOutcome({ status: 200, headers: {}, body: '' }, 'v').kind).toBe('error');
    expect(uploadOutcome({ status: 200, headers: {}, body: '<html>' }, 'v').kind).toBe('error');
    expect(uploadOutcome({ status: 200, headers: {}, body: 'null' }, 'v').kind).toBe('error');
    expect(uploadOutcome({ status: 200, headers: {}, body: '{"id":"att-1"}' }, 'v').kind).toBe('error');
  });
});

describe('v0_31_12 why a download did not finish', () => {
  // The exact text expo-file-system 56.0.8 rejects with on Android.
  const rejected = (reason: string) =>
    new Error(
      `Call to function 'ExpoFileSystem.downloadFileAsync' has been rejected.\n→ Caused by: Unable to download a file: ${reason}`,
    );

  it('v0_31_12 a 401 is told apart from every other refusal', () => {
    expect(downloadFailure(rejected('response has status: 401'))).toEqual({ kind: 'unauthorized' });
    expect(downloadFailure(rejected('response has status: 404'))).toEqual({ kind: 'error', status: 404 });
    expect(downloadFailure(rejected('response has status: 500'))).toEqual({ kind: 'error', status: 500 });
    // iOS words it without the colon (`FileSystemDownload.swift`).
    expect(downloadFailure(rejected('response has status 404'))).toEqual({ kind: 'error', status: 404 });
    expect(downloadFailure(rejected('response has status 401'))).toEqual({ kind: 'unauthorized' });
  });

  it('v0_31_12 a failure with no status is a transfer that got no answer', () => {
    expect(downloadFailure(new Error('Failed to connect to /100.102.140.112:7415'))).toEqual({ kind: 'no-answer' });
    expect(downloadFailure(new Error('unexpected end of stream'))).toEqual({ kind: 'no-answer' });
    expect(downloadFailure('response has status')).toEqual({ kind: 'no-answer' });
    expect(downloadFailure(undefined)).toEqual({ kind: 'no-answer' });
  });
});
