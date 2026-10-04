import { downloadFailureMessage } from './downloadError';

describe('v0_31_1 downloadFailureMessage', () => {
  it('says the connection dropped for the error a Wi-Fi to data switch gave', () => {
    const raw =
      "Call to function 'FileSystemDownloadTask.start' has been rejected.\n→ Caused by: Unable to download a file: Software caused connection abort";
    const msg = downloadFailureMessage(raw);
    expect(msg).toBe('The download stopped because the connection dropped or changed. Tap Download to try again.');
    expect(msg).not.toContain('FileSystemDownloadTask');
  });

  it('names an HTTP refusal by its status', () => {
    expect(downloadFailureMessage('Response has status code 404')).toBe(
      'The download server refused the file (HTTP 404). Try again later.',
    );
  });

  it("keeps an unknown reason but drops Expo's wrapper", () => {
    expect(
      downloadFailureMessage("Call to function 'X.start' has been rejected.\n→ Caused by: No space left on device"),
    ).toBe('The download failed: No space left on device');
  });
});
