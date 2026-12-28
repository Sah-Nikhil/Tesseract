// v0.45.1: a Play waiting for its seek when a recording starts must not come on through the speaker.
const mockPlayer = {
  currentTime: 0,
  play: jest.fn(),
  pause: jest.fn(),
  replace: jest.fn(),
  addListener: jest.fn(),
  seekTo: jest.fn(),
};
jest.mock('expo-audio', () => ({ createAudioPlayer: () => mockPlayer }));

import { pauseMemoPlayback, playMemoFrom } from './memo-player';

describe('v0_45_1 a recording starting while a memo seeks', () => {
  beforeEach(() => jest.clearAllMocks());

  test('v0_45_1 the memo does not start', async () => {
    let landed: () => void = () => {};
    mockPlayer.seekTo.mockReturnValueOnce(new Promise<void>((resolve) => (landed = resolve)));
    const playing = playMemoFrom('m1', 'file:///m1.m4a', 60, 12);
    pauseMemoPlayback();
    landed();
    await playing;
    expect(mockPlayer.pause).toHaveBeenCalled();
    expect(mockPlayer.play).not.toHaveBeenCalled();
  });

  test('v0_45_1 without a recording it does', async () => {
    mockPlayer.seekTo.mockResolvedValueOnce(undefined);
    await playMemoFrom('m1', 'file:///m1.m4a', 60, 12);
    expect(mockPlayer.play).toHaveBeenCalledTimes(1);
  });
});
