import { expect, it, vi } from 'vitest';
import { currentAudioState, lostDefaultOutput, waitForAudioLead } from '@/lib/playback-start';

function audio() {
  return Object.assign(new EventTarget(), {
    getAttribute: () => 'stream', currentTime: 10, duration: 180, readyState: 3,
    paused: false, ended: false, seeking: false,
    buffered: { length: 2, start: (i: number) => i ? 60 : 0, end: (i: number) => i ? 80 : 10.2 },
  }) as unknown as HTMLAudioElement;
}
it('ignores old-track progress while changing sources and waiting for metadata', () => {
  const a = audio();
  expect(currentAudioState(a, 'old', 'new')).toBeUndefined();
  expect(currentAudioState(a, null, 'new')).toBeUndefined();
  expect(currentAudioState(a, 'new', 'new')).toEqual({ position: 10, playing: true });
  Object.assign(a, { readyState: 0 });
  expect(currentAudioState(a, 'new', 'new')).toBeUndefined();
});
it('waits for a continuous lead at the playhead, not a far ahead buffered range', async () => {
  const a = audio(), done = vi.fn();
  const waiting = waitForAudioLead(a, new AbortController().signal).then(done);
  await Promise.resolve();
  expect(done).not.toHaveBeenCalled();
  Object.assign(a.buffered, { end: () => 12 });
  a.dispatchEvent(new Event('progress'));
  await waiting;
  expect(done).toHaveBeenCalledOnce();
});
it('releases startup listeners on cancellation and bounds the wait for metadata-only WebViews', async () => {
  vi.useFakeTimers();
  try {
    const a = audio(), controller = new AbortController();
    const waiting = waitForAudioLead(a, controller.signal);
    controller.abort();
    await waiting;
    expect(vi.getTimerCount()).toBe(0);
    const fallback = waitForAudioLead(a, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1200);
    await fallback;
  } finally { vi.useRealTimers(); }
});
it('only treats disappearance of the previous default output as a disconnect', () => {
  const device = (groupId: string, deviceId = 'default') => ({ kind: 'audiooutput', groupId, deviceId }) as MediaDeviceInfo;
  const before = [device('buds'), device('buds', 'bt'), device('speaker', 'internal')];
  expect(lostDefaultOutput(before, [device('speaker')])).toBe(true);
  expect(lostDefaultOutput(before, [device('speaker'), device('buds', 'bt')])).toBe(false);
  expect(lostDefaultOutput(before, [device('buds')])).toBe(false);
  expect(lostDefaultOutput(before, [])).toBe(false);
  expect(lostDefaultOutput([device('')], [device('speaker')])).toBe(false);
});
