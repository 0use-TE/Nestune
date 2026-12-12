// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { AppProvider, useApp, useClock, type AppCtx } from '@/lib/app';

const song = { id: '1', name: 'Track', artists: [], album: { id: null, name: '' }, duration: 180, cover: null };
const next = { ...song, id: '2' };
class TestAudio extends EventTarget {
  src = '';
  currentTime = 0;
  duration = 180;
  readyState = 0;
  paused = true;
  buffered = { length: 1, start: () => 0, end: () => 4 };
  getAttribute() { return this.src; }
  removeAttribute() { this.src = ''; }
  remove() {}
  load() { this.readyState = 0; }
  pause() { this.paused = true; }
  play = vi.fn(async () => { this.paused = false; this.dispatchEvent(new Event('playing')); });
  ready() {
    this.readyState = 3;
    this.currentTime = 0;
    this.dispatchEvent(new Event('loadedmetadata'));
    this.dispatchEvent(new Event('canplay'));
  }
}
const disconnect = () => window.dispatchEvent(new CustomEvent('nt:media', { detail: { action: 'pause', outputLost: true } }));
afterEach(() => vi.unstubAllGlobals());

it('pauses locally across room sync, stale events and pending loads until explicitly resumed', async () => {
  const a = new TestAudio();
  const messages: { type: string; id: string; position: number; playing: boolean }[] = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => new EventTarget());
  vi.stubGlobal('NestuneNative', { postMessage: (raw: string) => messages.push(JSON.parse(raw)) });
  vi.stubGlobal('Audio', class { constructor() { return a; } });
  vi.stubGlobal('fetch', async (path: string) => path.includes('/stream') ? new Response(null) : Response.json({ user: null, songs: [], playlists: [], ids: [] }));
  let app!: AppCtx, time = 0;
  function Player() { app = useApp(); time = useClock().time; return null; }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(createElement(AppProvider, { children: createElement(Player) })));
    await act(async () => app.play([song, next]));
    await act(async () => a.ready());
    expect(app.playing).toBe(true);
    await act(async () => { a.currentTime = 94; a.dispatchEvent(new Event('timeupdate')); });
    expect(time).toBe(94);
    await act(async () => app.next());
    await act(async () => { a.dispatchEvent(new Event('pause')); a.dispatchEvent(new Event('timeupdate')); });
    expect(time).toBe(0);
    expect(messages.filter(m => m.type === 'media' && m.id === next.id).at(-1)).toMatchObject({ position: 0, playing: false });
    await act(async () => { disconnect(); a.ready(); });
    expect(a.play).toHaveBeenCalledTimes(1);
    expect(a.paused).toBe(true);
    await act(async () => app.toggle());
    expect(a.paused).toBe(false);
    const transport = vi.fn(() => true);
    app.setRoomTransport(transport);
    app.setRoomQueueHandler(() => {});
    await act(async () => { disconnect(); app.followPlayback(next, 60, true); });
    expect(a.paused).toBe(true);
    expect(transport).not.toHaveBeenCalled();
    await act(async () => app.toggle());
    expect(transport).toHaveBeenCalledWith(true);
    await act(async () => app.followPlayback(next, 61, true));
    expect(a.paused).toBe(false);
    expect(a.currentTime).toBe(61);
  } finally { await act(async () => root.unmount()); }
});
