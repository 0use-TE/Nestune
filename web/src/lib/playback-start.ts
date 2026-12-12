// A mobile WebView can start rendering as soon as the first few frames arrive,
// then repeatedly underrun. Wait for a short continuous lead on this load only.
export function waitForAudioLead(audio: HTMLAudioElement, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const events = ['progress', 'canplay', 'seeked'];
    const finish = () => {
      clearTimeout(timer);
      for (const event of events) audio.removeEventListener(event, check);
      signal.removeEventListener('abort', finish);
      audio.removeEventListener('error', finish);
      resolve();
    };
    const check = () => {
      if (audio.seeking || audio.readyState < 2) return;
      const position = audio.currentTime;
      for (let i = 0; i < audio.buffered.length; i++) {
        if (audio.buffered.start(i) <= position + .05 &&
            audio.buffered.end(i) >= Math.min(position + 1.5, audio.duration - .05)) {
          finish();
          return;
        }
      }
    };
    // Some WebViews only buffer metadata before play().
    const timer = setTimeout(finish, 1200);
    if (signal.aborted || audio.error) return finish();
    signal.addEventListener('abort', finish);
    audio.addEventListener('error', finish);
    for (const event of events) audio.addEventListener(event, check);
    check();
  });
}

export function currentAudioState(audio: HTMLAudioElement, loadedId: string | null, songId: string | undefined) {
  if (!loadedId || loadedId !== songId || !audio.getAttribute('src') || audio.readyState < 1) return;
  return { position: audio.currentTime, playing: !audio.paused && !audio.ended && audio.readyState >= 2 };
}

// Browsers only expose stable output groups when the user already granted
// device access. Never request microphone access to infer a route change.
export function lostDefaultOutput(before: MediaDeviceInfo[], after: MediaDeviceInfo[]) {
  const primary = (devices: MediaDeviceInfo[]) =>
    devices.find(d => d.kind === 'audiooutput' && d.deviceId === 'default')?.groupId;
  const previous = primary(before);
  return !!previous && !!primary(after) &&
    !after.some(d => d.kind === 'audiooutput' && d.groupId === previous);
}
