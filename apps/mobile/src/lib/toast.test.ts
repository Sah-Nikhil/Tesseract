import { Platform, ToastAndroid } from 'react-native';

import { currentToast, showToast, subscribeToast } from './toast';

const realOS = Platform.OS;

describe('v0_40 showToast', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    Platform.OS = realOS;
  });

  it('v0_40 iOS shows the newest message and clears it', () => {
    Platform.OS = 'ios';
    const heard = jest.fn();
    const off = subscribeToast(heard);
    showToast('first');
    jest.advanceTimersByTime(2000);
    showToast('second');
    // The first message's timer must not take the second one down early.
    jest.advanceTimersByTime(2000);
    expect(currentToast()).toBe('second');
    jest.advanceTimersByTime(2000);
    expect(currentToast()).toBeNull();
    expect(heard).toHaveBeenCalledTimes(3);
    off();
  });

  it('v0_40 Android keeps its own toast', () => {
    Platform.OS = 'android';
    const show = jest.spyOn(ToastAndroid, 'show').mockImplementation(() => undefined);
    showToast('hello');
    expect(show).toHaveBeenCalledWith('hello', ToastAndroid.LONG);
    expect(currentToast()).toBeNull();
  });
});
