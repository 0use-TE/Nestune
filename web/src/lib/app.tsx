'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { del, get, post, put } from './api';
import { isDeviceSong, useDeviceMusic } from './device-music';
import type { Me, MusicPreference, MusicProvider, PlaylistLite, Song } from './types';
import { isOnlineId, musicSources, providerOf, sourceIds } from './music-ids';
import { isCanvasMusic, type CanvasState, type CanvasTake } from './canvas-types';
import { loadTint, seededTint } from './util';
import { currentAudioState, lostDefaultOutput, waitForAudioLead } from './playback-start';
import { playbackVolume } from './volume';
import { PLAYBACK_MODES, type PlaybackMode, type QueueCommand, type QueueSeed, type SharedQueue } from './shared-queue';
import { createShuffle, emptyShuffle, shuffleNext, shufflePrevious, type ShuffleState } from './shuffle';
import { iosAudioSession, isIosHomeScreen, readIosProgress, saveIosProgress, updateIosMediaState } from './ios-audio';

/* ---------- playback clock (kept out of React context so ticks do not re-render the app) ---------- */
type Clock = { time: number; duration: number };
let clock: Clock = { time: 0, duration: 0 };
const subs = new Set<() => void>();
const setClock = (time: number, duration: number) => { clock = { time, duration }; subs.forEach(f => f()); };
export const useClock = () => useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f); }; }, () => clock, () => clock);

type PersonalQueue = { songs: Song[]; index: number; position: number; mode: PlaybackMode; shuffle?: ShuffleState };
type Theme = 'auto' | 'light' | 'dark';
type ToastKind = 'message' | 'invite';
type Toast = { id: number; text: string; kind?: ToastKind };

export type AppCtx = {
  ready: boolean; me: Me | null; setMe: (m: Me | null) => void; loadSession: () => Promise<void>; logout: () => Promise<void>;
  favIds: Set<string>; toggleFav: (s: Song) => void;
  deviceMusic: ReturnType<typeof useDeviceMusic>;
  saveDialog: Song | null; openSave: (s: Song) => void; closeSave: () => void;
  audioInfo: { quality?: string; source?: string; provider?: MusicProvider; sourceId?: string } | null;
  sourcePreference: MusicPreference; setSourcePreference: (value: MusicPreference) => void;
  playbackSource: MusicPreference; setPlaybackSource: (value: MusicPreference) => void;
  playlists: PlaylistLite[]; reloadPlaylists: () => Promise<void>;
  queue: Song[]; index: number; current: Song | null; playing: boolean; loading: boolean; error: string | null;
  playbackMode: PlaybackMode; cyclePlaybackMode: () => void;
  volume: number; setVolume: (value: number) => void; toggleMute: () => void;
  play: (songs: Song[], start?: number, mode?: PlaybackMode) => void; toggle: () => void; next: () => void; prev: () => void; seek: (t: number) => void;
  playbackPosition: () => number; followPlayback: (song: Song | null, position: number, playing: boolean) => void; setFollowingRoom: (following: boolean) => void;
  suspendForPreview: () => (() => void);
  playbackRunning: () => boolean; setRoomTransport: (handler: ((playing?: boolean) => boolean) | null) => void;
  playNow: (s: Song) => void; enqueue: (s: Song) => void; appendMany: (songs: Song[], canvasId?: string) => Promise<CanvasState | null>; playNext: (s: Song) => void; removeFromQueue: (i: number) => void; jumpTo: (i: number) => void;
  clearQueue: () => void; sharedQueue: boolean;
  queueSeed: () => QueueSeed;
  beginSharedQueue: () => void; endSharedQueue: () => void;
  applyRoomQueue: (queue: SharedQueue, position: number, playing: boolean) => void;
  setRoomQueueHandler: (handler: ((command: QueueCommand) => void | Promise<void>) | null) => void;
  nowOpen: boolean; setNowOpen: (v: boolean) => void;
  menu: { song: Song; x: number; y: number } | null; openMenu: (s: Song, e: { clientX: number; clientY: number }) => void; closeMenu: () => void;
  toast: (t: string, kind?: ToastKind) => void; toasts: Toast[];
  theme: Theme; setTheme: (t: Theme) => void; showTr: boolean; setShowTr: (v: boolean) => void;
  tint: [string, string];
};
const Ctx = createContext<AppCtx>(null as never);
export const useApp = () => useContext(Ctx);

const lsGet = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

function persistIosQueue(userId: number, queue: readonly Song[], index: number, position: number) {
  const ids = queue.filter(song => !isDeviceSong(song.id)).slice(0, 500).map(song => song.id);
  const at = queue.slice(0, index).filter(song => !isDeviceSong(song.id)).length;
  saveIosProgress(userId, ids, at, position);
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [favIds, setFavIds] = useState<Set<string>>(new Set());
  const deviceMusic = useDeviceMusic();
  const { getFile } = deviceMusic;
  const [playlists, setPlaylists] = useState<PlaylistLite[]>([]);
  const [queue, setQueue] = useState<Song[]>([]);
  const [index, setIndex] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>('off');
  const [nowOpen, setNowOpen] = useState(false);
  const [menu, setMenu] = useState<AppCtx['menu']>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [theme, setThemeState] = useState<Theme>('auto');
  const [showTr, setShowTrState] = useState(true);
  const [volume, setVolumeState] = useState(1);
  const volumeRef = useRef(1);
  const audibleVolume = useRef(1);
  const [tint, setTint] = useState<[string, string]>(seededTint('0'));
  const [loadKey, setLoadKey] = useState(0);
  const [saveDialog, setSaveDialog] = useState<Song | null>(null);
  const [audioInfo, setAudioInfo] = useState<AppCtx['audioInfo']>(null);

  const [sourcePreference, setSourcePreferenceState] = useState<MusicPreference>('auto');
  const sourcePreferenceRef = useRef<MusicPreference>('auto');
  const [sourceOverride, setSourceOverride] = useState<{ id: string; provider: MusicPreference } | null>(null);
  const sourceOverrideRef = useRef<typeof sourceOverride>(null);
  const [sharedQueue, setSharedQueue] = useState(false);
  const roomQueueHandler = useRef<((command: QueueCommand) => void | Promise<void>) | null>(null);
  const personalQueue = useRef<PersonalQueue | null>(null);
  const roomKeys = useRef<string[]>([]);
  const roomSignature = useRef('');
  const audio = useRef<HTMLAudioElement | null>(null);
  const ios = useRef(false);
  const audioSong = useRef<string | null>(null);
  const currentUser = useRef<number | undefined>(undefined);
  currentUser.current = me?.id;
  const iosHandoff = useRef<{ id: string; url: string } | null>(null);
  const iosPendingResume = useRef<string | null>(null);
  const iosPoint = useRef<{ id: string; position: number } | null>(null);
  const live = useRef({ queue, index, playbackMode, playing });
  live.current = { queue, index, playbackMode, playing };
  const autoplay = useRef(false);
  const outputLost = useRef(false);
  const recorded = useRef(false);
  const preloaded = useRef(false);
  const pendingSeek = useRef(0);
  const followingRoom = useRef(false);
  const roomTransport = useRef<((playing?: boolean) => boolean) | null>(null);
  const failures = useRef(0);
  const restored = useRef(false);
  const shuffle = useRef<ShuffleState>(emptyShuffle());

  const current = index >= 0 ? queue[index] ?? null : null;

  const playbackSource = sourceOverride && sourceOverride.id === current?.id ? sourceOverride.provider : 'auto';
  const streamFor = useCallback((id: string) => {
    const params = new URLSearchParams({ prefer: sourcePreferenceRef.current });
    const forced = sourceOverrideRef.current?.id === id ? sourceOverrideRef.current.provider : 'auto';
    if (forced !== 'auto') params.set('source', forced);
    return { params, url: `/api/songs/${id}/stream?${params}` };
  }, []);
  const reloadAtPosition = useCallback(() => {
    const point = iosPoint.current;
    pendingSeek.current = audio.current?.currentTime || (point && point.id === audioSong.current ? point.position : 0);
    autoplay.current = !!audio.current && !audio.current.paused;
    setLoadKey(k => k + 1);
  }, []);
  const setSourcePreference = useCallback((value: MusicPreference) => {
    sourcePreferenceRef.current = value; setSourcePreferenceState(value); lsSet('nt-music-source', value);
    reloadAtPosition();
  }, [reloadAtPosition]);
  const setPlaybackSource = useCallback((value: MusicPreference) => {
    const id = live.current.queue[live.current.index]?.id; if (!id) return;
    const next = { id, provider: value }; sourceOverrideRef.current = next; setSourceOverride(next); reloadAtPosition();
  }, [reloadAtPosition]);

  /* ----- toast ----- */
  const toast = useCallback((text: string, kind?: ToastKind) => {
    const id = Date.now() + Math.random();
    setToasts(t => [...t, { id, text, kind }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), kind ? 3800 : 2200);
  }, []);

  /* ----- preferences ----- */
  useEffect(() => {
    const preferred = lsGet('nt-music-source', 'auto');
    if (preferred === 'auto' || preferred === 'qq' || preferred === 'netease') { sourcePreferenceRef.current = preferred; setSourcePreferenceState(preferred); }
    setThemeState(lsGet('nt-theme', 'auto') as Theme);
    setShowTrState(lsGet('nt-tr', '1') === '1');
    const savedVolume = playbackVolume(lsGet('nt-volume', '1'));
    volumeRef.current = savedVolume;
    audibleVolume.current = playbackVolume(lsGet('nt-audible-volume', '1')) || 1;
    setVolumeState(savedVolume);
    if (audio.current) audio.current.volume = savedVolume;
  }, []);
  useEffect(() => {
    const r = document.documentElement;
    if (theme === 'auto') r.removeAttribute('data-theme'); else r.dataset.theme = theme;
    const bridge = (window as Window & { NestuneNative?: { postMessage: (data: string) => void } }).NestuneNative;
    if (!bridge) return;
    const colorScheme = window.matchMedia('(prefers-color-scheme: dark)');
    const syncStatusBar = () => bridge.postMessage(JSON.stringify({
      type: 'statusBarTheme', theme: theme === 'auto' ? colorScheme.matches ? 'dark' : 'light' : theme,
    }));
    syncStatusBar();
    if (theme !== 'auto') return;
    colorScheme.addEventListener('change', syncStatusBar);
    return () => colorScheme.removeEventListener('change', syncStatusBar);
  }, [theme]);
  const setTheme = (t: Theme) => { setThemeState(t); lsSet('nt-theme', t); };
  const setShowTr = (v: boolean) => { setShowTrState(v); lsSet('nt-tr', v ? '1' : '0'); };
  const setVolume = useCallback((value: number) => {
    const nextVolume = playbackVolume(value, volumeRef.current);
    volumeRef.current = nextVolume;
    if (nextVolume > 0) { audibleVolume.current = nextVolume; lsSet('nt-audible-volume', String(nextVolume)); }
    if (audio.current) audio.current.volume = nextVolume;
    setVolumeState(nextVolume); lsSet('nt-volume', String(nextVolume));
  }, []);
  const toggleMute = useCallback(() => setVolume(volumeRef.current > 0 ? 0 : audibleVolume.current || 1), [setVolume]);

  /* ----- session ----- */
  const resetUserState = useCallback(() => {
    iosPendingResume.current = null; iosHandoff.current = null; iosPoint.current = null; audioSong.current = null;
    audio.current?.pause();
    if (audio.current) audio.current.removeAttribute('src');
    setQueue([]); setIndex(-1); setPlaying(false); setFavIds(new Set()); setPlaylists([]); setNowOpen(false);
    restored.current = false; setClock(0, 0); personalQueue.current = null; roomQueueHandler.current = null; followingRoom.current = false; setSharedQueue(false);
    shuffle.current = emptyShuffle();
  }, []);

  const loadUserData = useCallback(async (userId: number) => {
    const [f, p, q] = await Promise.allSettled([get('/api/me/favorites'), get('/api/me/playlists'), get('/api/me/queue')]);
    if (f.status === 'fulfilled') setFavIds(new Set(f.value.ids));
    if (p.status === 'fulfilled') setPlaylists(p.value.playlists);
    if (q.status === 'fulfilled' && q.value.songs.length) {
      autoplay.current = false;
      const local = isIosHomeScreen() ? readIosProgress(userId, (q.value.songs as Song[]).map(song => song.id)) : null;
      pendingSeek.current = local?.position ?? (q.value.position || 0);
      const at = local?.index ?? Math.max(0, Math.min(q.value.index, q.value.songs.length - 1));
      const mode = PLAYBACK_MODES.includes(q.value.mode) ? q.value.mode : 'off';
      shuffle.current = createShuffle(q.value.songs, at, q.value.shuffle);
      live.current = { ...live.current, queue: q.value.songs, index: at, playbackMode: mode };
      setQueue(q.value.songs); setIndex(at); setPlaybackMode(mode); setLoadKey(k => k + 1);
    }
    restored.current = true;
  }, []);

  const loadSession = useCallback(async () => {
    try {
      const r = await get('/api/me');
      setMe(r.user);
      await loadUserData(r.user.id);
    } catch { setMe(null); }
    setReady(true);
  }, [loadUserData]);

  useEffect(() => { loadSession(); }, [loadSession]);
  useEffect(() => {
    const h = () => { resetUserState(); setMe(null); };
    window.addEventListener('nt:unauthorized', h);
    return () => window.removeEventListener('nt:unauthorized', h);
  }, [resetUserState]);

  const logout = useCallback(async () => {
    try { await post('/api/auth/logout'); } catch { /* ignore */ }
    resetUserState(); setMe(null);
  }, [resetUserState]);

  // Output loss is local. A room sync or a pending stream must not restart the
  // speaker, and a single listener disconnecting must not pause the whole room.
  const pauseForOutputLoss = useCallback(() => {
    window.dispatchEvent(new Event('nt:stop-preview'));
    if (!autoplay.current && audio.current?.paused && !personalQueue.current) return;
    outputLost.current = true;
    autoplay.current = false;
    iosPendingResume.current = null;
    audio.current?.pause();
    setPlaying(false);
    setLoading(false);
  }, []);
  useEffect(() => {
    const devices = navigator.mediaDevices;
    if (!devices?.enumerateDevices || 'NestuneNative' in window) return;
    let previous: MediaDeviceInfo[] = [], revision = 0;
    const update = async () => {
      const token = ++revision;
      const list = await devices.enumerateDevices().catch(() => null);
      if (!list || token !== revision) return;
      if (lostDefaultOutput(previous, list)) pauseForOutputLoss();
      previous = list;
    };
    void update();
    devices.addEventListener('devicechange', update);
    return () => { revision++; devices.removeEventListener('devicechange', update); };
  }, [pauseForOutputLoss]);

  /* ----- audio element ----- */
  const go = useCallback((n: number, state?: ShuffleState, fromEnded = false) => {
    if (!fromEnded) outputLost.current = false;
    const song = live.current.queue[n];
    if (!song) return;
    shuffle.current = state ?? createShuffle(live.current.queue, n, shuffle.current);
    live.current = { ...live.current, index: n };
    autoplay.current = true; pendingSeek.current = 0;
    const a = audio.current;
    if (a && ios.current && (fromEnded || document.hidden) && !isDeviceSong(song.id)) {
      // Safari can suspend the standalone page as soon as its current track ends.
      // Start the next URL from the same audio element before yielding to React or fetch.
      const { url } = streamFor(song.id);
      iosHandoff.current = { id: song.id, url };
      iosPendingResume.current = song.id;
      iosPoint.current = { id: song.id, position: 0 };
      if (currentUser.current !== undefined) persistIosQueue(currentUser.current, live.current.queue, n, 0);
      audioSong.current = song.id;
      recorded.current = false; preloaded.current = false;
      setPlaying(false); setLoading(true);
      a.src = url;
      updateIosMediaState(a, false);
      a.play().catch(() => {
        if (a.getAttribute('src') === url && audioSong.current === song.id) {
          setLoading(false); setPlaying(false); updateIosMediaState(a, false);
        }
      });
    }
    setIndex(n); setLoadKey(k => k + 1);
  }, [streamFor]);

  const next = useCallback((fromEnded = false) => {
    if (fromEnded && outputLost.current) return;
    if (roomQueueHandler.current) { roomQueueHandler.current({ type: 'next', automatic: fromEnded }); return; }
    const { queue: q, index: i, playbackMode: mode } = live.current;
    if (!q.length) return;
    let n: number;
    if (mode === 'shuffle') {
      const pick = shuffleNext(q, i, shuffle.current);
      go(pick.index, pick.state, fromEnded); return;
    }
    else {
      n = i + 1;
      if (n >= q.length) {
        if (mode === 'all' || !fromEnded) n = 0;
        else { const a = audio.current; if (a) { a.pause(); a.currentTime = 0; } setPlaying(false); setClock(0, clock.duration); return; }
      }
    }
    go(n, undefined, fromEnded);
  }, [go]);

  useEffect(() => {
    const a = new Audio();
    a.preload = 'auto';
    a.volume = volumeRef.current;
    audio.current = a;
    ios.current = isIosHomeScreen();
    const session = ios.current ? iosAudioSession() : undefined;
    if (ios.current) {
      a.hidden = true;
      document.body.append(a);
      if (session) {
        try { session.type = 'playback'; } catch { /* Optional WebKit API. */ }
      }
    }
    const active = () => currentAudioState(a, audioSong.current, live.current.queue[live.current.index]?.id);
    const dur = () => (Number.isFinite(a.duration) && a.duration > 0 ? a.duration : (live.current.queue[live.current.index]?.duration ?? 0));
    const audible = () => !a.paused && !a.ended && !a.error && a.readyState >= 2 && session?.state !== 'interrupted';
    let lastSaved = 0;
    function saveProgress(force = false, allowZero = false) {
      if (!ios.current || a.readyState < 1 || a.seeking || personalQueue.current || followingRoom.current) return;
      const { queue: songs, index } = live.current;
      const id = songs[index]?.id;
      if (!id || id !== audioSong.current || isDeviceSong(id) || !Number.isFinite(a.currentTime)) return;
      if (!allowZero && a.currentTime <= .1 && iosPoint.current?.id === id && iosPoint.current.position > .1) return;
      iosPoint.current = { id, position: a.currentTime };
      if (currentUser.current !== undefined && (force || Date.now() - lastSaved >= 5000)) {
        lastSaved = Date.now();
        persistIosQueue(currentUser.current, songs, index, a.currentTime);
        updateIosMediaState(a, audible() && iosPendingResume.current !== id, dur());
      }
    }
    function wakeAudio() {
      if (document.hidden) { saveProgress(true); return; }
      const id = audioSong.current;
      if (!id || !a.getAttribute('src')) return;
      const restore = iosPoint.current;
      if (!a.ended && !a.seeking && a.readyState >= 1 && a.currentTime <= .1 && restore?.id === id && restore.position > .1 && restore.position < dur()) {
        a.currentTime = restore.position;
      }
      const confirmed = audible() && iosPendingResume.current !== id;
      setPlaying(confirmed);
      setLoading(!a.error && !a.paused && a.readyState < 2);
      updateIosMediaState(a, confirmed, dur());
      if (iosPendingResume.current === id && !a.ended && !a.error) {
        a.play().catch(() => { if (audioSong.current === id) { setPlaying(false); setLoading(false); updateIosMediaState(a, false, dur()); } });
      }
    }
    const beforeHide = () => saveProgress(true);
    const sessionChanged = () => {
      const playing = audible() && iosPendingResume.current !== audioSong.current;
      setPlaying(playing);
      if (!playing) setLoading(false);
      updateIosMediaState(a, playing, dur());
      if (!playing) saveProgress(true);
    };
    const onTime = () => {
      if (!active()) return;
      setClock(a.currentTime, dur());
      if (ios.current) {
        if (iosPendingResume.current && iosPendingResume.current === audioSong.current && a.currentTime > .1 && audible() && !a.seeking) {
          iosPendingResume.current = null;
          onPlaying();
          saveProgress(true);
        } else saveProgress();
      }
      const left = dur() - a.currentTime;
      if (!preloaded.current && left > 0 && left < 25) {
        preloaded.current = true;
        if (live.current.playbackMode === 'shuffle') return;
        const { queue: q, index: i } = live.current;
        const nx = q[(i + 1) % q.length];
        if (nx && !isDeviceSong(nx.id) && nx.id !== q[i]?.id) fetch(`/api/songs/${nx.id}/stream?prefer=${sourcePreferenceRef.current}`,  { headers: { Range: 'bytes=0-1' } }).catch(() => {});
      }
    };
    const onPlaying = () => {
      if (outputLost.current) { a.pause(); return; }
      if (!active()?.playing) return;
      setClock(a.currentTime, dur());
      if (ios.current) {
        if (iosPendingResume.current && iosPendingResume.current === audioSong.current) return;
        updateIosMediaState(a, audible(), dur());
        if (!audible()) return;
      }
      setPlaying(true); setLoading(false); failures.current = 0;
      if (!recorded.current) {
        recorded.current = true;
        const s = live.current.queue[live.current.index];
        if (s && !isDeviceSong(s.id)) post('/api/me/history', { songId: s.id }).catch(() => {});
      }
    };
    const onMeta = () => {
      if (!active()) return;
      const duration = dur();
      const point = iosPoint.current;
      const recovered = ios.current && point && point.id === audioSong.current && a.currentTime <= .1 ? point.position : 0;
      const position = pendingSeek.current || recovered;
      if (position > 0 && position < duration && Math.abs(position - a.currentTime) > .1) a.currentTime = position;
      pendingSeek.current = 0;
      setClock(a.currentTime, duration);
      if (ios.current) updateIosMediaState(a, audible() && !iosPendingResume.current, duration);
    };
    const onErr = () => {
      if (!a.getAttribute('src') || !a.error || outputLost.current) return;
      setLoading(false); setPlaying(false);
      if (ios.current) updateIosMediaState(a, false, dur());
      failures.current++;
      setError(e => e || '这首歌暂时无法播放');
      if (ios.current && iosPendingResume.current === audioSong.current && (a.error?.code === 1 || a.error?.code === 2)) return;
      const { queue: q } = live.current;
      const failed = a.error;
      if (failures.current < Math.min(3, q.length) && q.length > 1) setTimeout(() => {
        if (a.error === failed && audioSong.current && !outputLost.current) next(true);
      }, 800);
    };
    a.addEventListener('timeupdate', onTime);
    a.addEventListener('playing', onPlaying);
    a.addEventListener('pause', () => {
      if (!a.paused || !active()) return;
      setClock(a.currentTime, dur());
      if (!a.ended) setPlaying(false);
      if (ios.current) { saveProgress(true); updateIosMediaState(a, false, dur()); }
    });
    a.addEventListener('waiting', () => {
      if (a.paused || !active() || outputLost.current) return;
      setClock(a.currentTime, dur()); setLoading(true);
      if (ios.current) updateIosMediaState(a, false, dur());
    });
    a.addEventListener('canplay', () => setLoading(false));
    a.addEventListener('loadedmetadata', onMeta);
    a.addEventListener('ended', () => {
      if (!a.ended || !active() || outputLost.current) return;
      if (ios.current) { iosPendingResume.current = null; updateIosMediaState(a, false, dur()); }
      if (roomQueueHandler.current) { next(true); return; }
      if (followingRoom.current) { setPlaying(false); return; }
      if (live.current.playbackMode === 'one') { iosPoint.current = null; a.currentTime = 0; a.play().catch(() => { setPlaying(false); }); } else next(true);
    });
    a.addEventListener('error', onErr);
    const onSeeked = () => saveProgress(true, true);
    if (ios.current) {
      a.addEventListener('seeked', onSeeked);
      document.addEventListener('visibilitychange', wakeAudio);
      window.addEventListener('pagehide', beforeHide);
      window.addEventListener('pageshow', wakeAudio);
      session?.addEventListener('statechange', sessionChanged);
    }
    return () => {
      document.removeEventListener('visibilitychange', wakeAudio);
      window.removeEventListener('pagehide', beforeHide);
      window.removeEventListener('pageshow', wakeAudio);
      session?.removeEventListener('statechange', sessionChanged);
      a.removeEventListener('seeked', onSeeked);
      a.pause(); a.removeAttribute('src'); a.remove();
    };
  }, [next]);

  // load the current song whenever the track (or an explicit reload) changes
  useEffect(() => {
    const a = audio.current;
    if (!a) return;
    if (!current) { audioSong.current = null; iosPendingResume.current = null; return; }
    const handoff = iosHandoff.current;
    const alreadyStarted = handoff?.id === current.id && a.getAttribute('src') === handoff.url;
    iosHandoff.current = null;
    setError(null);
    if (!alreadyStarted) {
      iosPendingResume.current = null; audioSong.current = null;
      if (ios.current) iosPoint.current = { id: current.id, position: pendingSeek.current };
      recorded.current = false; preloaded.current = false;
      setPlaying(false); setLoading(autoplay.current && !outputLost.current);
      // Detach the old resource before its queued pause/timeupdate can publish
      // the previous track's position under the new title.
      a.pause(); a.removeAttribute('src'); a.load();
      setClock(pendingSeek.current, current.duration);
    }
    setAudioInfo(null);
    if (isDeviceSong(current.id)) {
      let live = true;
      let source: string | undefined;
      getFile(current.id).then(file => {
        if (!live) return;
        if (!file.size) throw Error('此音乐文件为空');
        source = URL.createObjectURL(file);
        audioSong.current = current.id;
        a.src = source;
        setAudioInfo({ source: 'device' });
        if (autoplay.current && !outputLost.current) return a.play();
      }).catch(error => {
        if (live) {
          setLoading(false);
          setPlaying(false);
          setError(error instanceof Error ? error.message : '无法播放此设备上的歌曲');
        }
      });
      return () => { live = false; if (source) URL.revokeObjectURL(source); };
    }
    const sid = current.id;
    const { params, url } = streamFor(sid);
    const streamUrl = alreadyStarted ? handoff.url : url;
    const controller = new AbortController();
    fetch(streamUrl, { headers: { Range: 'bytes=0-0' }, signal: controller.signal }).then(async r => {
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw Error(j.error || '无法加载歌曲'); }
      await r.body?.cancel();
      if (controller.signal.aborted) return;
      const rawProvider = r.headers.get('x-music-provider');
      const provider = rawProvider === 'qq' || rawProvider === 'netease' ? rawProvider : undefined;
      const sourceId = r.headers.get('x-music-source-id') || undefined;
      setAudioInfo({ quality: r.headers.get('x-audio-quality') || undefined, source: r.headers.get('x-audio-source') || undefined, provider, sourceId });
      if (provider) {
        params.set('source', provider);
        try {
          const ids = JSON.parse(r.headers.get('x-music-sources') || '[]');
          const sources = Array.isArray(ids) ? ids.filter(x => isOnlineId(x?.id) && providerOf(x.id) === x.provider) : [];
          const canonicalId = r.headers.get('x-recording-id') || sid;
          setQueue(q => q.map(s => s.id === sid ? { ...s, sources, canonicalId } : s));
          setFavIds(old => sourceIds({ ...current, sources, canonicalId }).some(id => old.has(id)) ? new Set([...old, ...sources.map(x => x.id), canonicalId]) : old);
        } catch { /* Metadata headers are optional for older servers. */ }
      }
      if (alreadyStarted) return;
      audioSong.current = sid;
      a.src = `/api/songs/${sid}/stream?${params}`;
      if (autoplay.current && 'NestuneNative' in window && !personalQueue.current) {
        await waitForAudioLead(a, controller.signal);
      }
      if (controller.signal.aborted || a.error || !autoplay.current || outputLost.current) return;
      if (a.paused) a.play().catch(() => {
        if (!controller.signal.aborted) { setLoading(false); setPlaying(false); }
      });
    }).catch(e => { if (!controller.signal.aborted && !alreadyStarted) { setError(e.message || '无法加载歌曲'); setLoading(false); setPlaying(false); } });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadKey, current?.id, getFile]);

  // tint follows the cover
  useEffect(() => {
    let live = true;
    loadTint(current?.cover, current?.id ?? '0').then(t => { if (live) { setTint(t); const r = document.documentElement.style; r.setProperty('--c1', t[0]); r.setProperty('--c2', t[1]); } });
    return () => { live = false; };
  }, [current?.id, current?.cover]);

  const resumePlayback = useCallback(() => {
    outputLost.current = false;
    if (roomTransport.current?.(true)) return;
    autoplay.current = true;
    if (audio.current?.getAttribute('src')) audio.current.play().catch(() => {});
  }, []);
  const pausePlayback = useCallback(() => {
    iosPendingResume.current = null;
    if (roomTransport.current?.(false)) return;
    autoplay.current = false;
    audio.current?.pause();
    setLoading(false);
  }, []);

  // lock-screen / media-key integration
  useEffect(() => {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    navigator.mediaSession.metadata = current ? new MediaMetadata({
      title: current.name, artist: current.artists.map(a => a.name).join(' / '), album: current.album.name,
      artwork: current.cover ? [{ src: current.cover, sizes: '400x400' }] : [],
    }) : null;
  }, [current]);
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const actions: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', resumePlayback],
      ['pause', pausePlayback],
      ['previoustrack', () => prevRef.current()],
      ['nexttrack', () => next()],
      ['seekto', d => { if (d.seekTime != null) { if (roomQueueHandler.current) roomQueueHandler.current({ type: 'seek', position: d.seekTime }); else if (audio.current) audio.current.currentTime = d.seekTime; } }],
    ];
    for (const [action, handler] of actions) {
      try { ms.setActionHandler(action, handler); } catch { /* Older WebKit supports a subset. */ }
    }
    return () => {
      for (const [action] of actions) {
        try { ms.setActionHandler(action, null); } catch { /* Unsupported action. */ }
      }
    };
  }, [next, resumePlayback, pausePlayback]);
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    if (!current) navigator.mediaSession.playbackState = 'none';
    else if (!ios.current) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  }, [current, playing]);

  // Keep Android's lock screen on the same track and clock as the WebView.
  useEffect(() => {
    const bridge = (window as Window & { NestuneNative?: { postMessage: (data: string) => void } }).NestuneNative;
    if (!bridge) return;
    const sync = () => {
      const a = audio.current;
      const state = a && currentAudioState(a, audioSong.current, current?.id);
      bridge.postMessage(JSON.stringify({ type: 'media', id: current?.id || '', title: current?.name || '',
        artist: current?.artists.map(a => a.name).join(' / ') || '', album: current?.album.name || '',
        playing: playing && !!state?.playing && !outputLost.current, position: state?.position ?? pendingSeek.current,
        duration: state && a && Number.isFinite(a.duration) ? a.duration : current?.duration || 0 }));
    };
    const control = (event: Event) => {
      const { action, position, outputLost } = (event as CustomEvent).detail || {};
      if (action === 'pause' && outputLost) pauseForOutputLoss();
      else if (action === 'play') resumePlayback();
      else if (action === 'pause') pausePlayback();
      else if (action === 'next') next();
      else if (action === 'previous') prevRef.current();
      else if (action === 'seek' && typeof position === 'number' && Number.isFinite(position)) {
        const value = Math.max(0, Math.min(position, current?.duration || 86400));
        if (roomQueueHandler.current) roomQueueHandler.current({ type: 'seek', position: value });
        else if (audio.current) audio.current.currentTime = value;
      }
    };
    sync();
    const timer = window.setInterval(sync, 5000);
    const element = audio.current;
    element?.addEventListener('seeked', sync);
    window.addEventListener('nt:media', control);
    return () => { clearInterval(timer); element?.removeEventListener('seeked', sync); window.removeEventListener('nt:media', control); };
  }, [current, playing, next, pauseForOutputLoss, resumePlayback, pausePlayback]);

  useEffect(() => {
    if (!me || !restored.current || followingRoom.current || personalQueue.current) return;
    if (queue[index] && isDeviceSong(queue[index].id)) return;
    const online = queue.filter(song => !isDeviceSong(song.id)).slice(0, 500);
    const onlineIds = online.map(song => song.id);
    const onlineIndex = queue.slice(0, Math.max(0, index)).filter(song => !isDeviceSong(song.id)).length;
    const t = setTimeout(() => {
      if (followingRoom.current || personalQueue.current) return;
      const point = iosPoint.current;
      const position = ios.current && point?.id === queue[index]?.id ? point?.position ?? 0 :
        ios.current && audioSong.current !== queue[index]?.id ? pendingSeek.current : audio.current?.currentTime || 0;
      put('/api/me/queue', { ids: onlineIds, index: onlineIndex, position: Math.floor(position), mode: playbackMode, shuffle: createShuffle(online, onlineIndex, shuffle.current) }).catch(() => {});
    }, 1500);
    return () => clearTimeout(t);
  }, [queue, index, me, playbackMode]);

  /* ----- controls ----- */
  const play = useCallback((all: Song[], start = 0, mode?: PlaybackMode) => {
    if (roomQueueHandler.current) {
      const songs = all.filter(song => !isDeviceSong(song.id) && song.access?.playable !== false).slice(0, 500);
      if (!songs.length) { toast('一起听需要使用双方都能访问的歌曲'); return; }
      outputLost.current = false;
      roomQueueHandler.current({ type: 'replace', songIds: songs.map(song => song.id), index: Math.max(0, songs.findIndex(song => song.id === all[start]?.id)), mode }); return;
    }
    const songs = all.filter(s => s.access?.playable !== false);
    if (!songs.length) { toast(all[0]?.access?.reason || '这些歌曲暂时都无法播放'); return; }
    outputLost.current = false;
    const target = all[Math.max(0, Math.min(start, all.length - 1))];
    const initial = mode === 'shuffle' ? shuffleNext(songs, -1) : undefined;
    const at = initial?.index ?? Math.max(0, songs.findIndex(s => s.id === target?.id));
    shuffle.current = initial?.state ?? createShuffle(songs, at);
    live.current = { ...live.current, queue: songs, index: at, playbackMode: mode ?? live.current.playbackMode };
    if (mode) setPlaybackMode(mode);
    autoplay.current = true; pendingSeek.current = 0;
    setQueue(songs); setIndex(at); setLoadKey(k => k + 1);
  }, [toast]);
  const toggle = useCallback(() => {
    if (outputLost.current && roomQueueHandler.current) { resumePlayback(); return; }
    outputLost.current = false;
    if (roomTransport.current?.()) return;
    const a = audio.current;
    if (!a || !live.current.queue.length) return;
    if (!a.getAttribute('src') || a.error) {
      const point = iosPoint.current;
      if (point?.id === live.current.queue[live.current.index]?.id) pendingSeek.current = point?.position ?? 0;
      autoplay.current = true; setLoadKey(k => k + 1); return;
    }
    if (a.paused || iosPendingResume.current) { autoplay.current = true; setError(null); a.play().catch(() => {}); }
    else { autoplay.current = false; iosPendingResume.current = null; a.pause(); }
  }, [resumePlayback]);
  const prev = useCallback(() => {
    if (roomQueueHandler.current) { roomQueueHandler.current({ type: 'prev' }); return; }
    const a = audio.current, { queue: q, index: i } = live.current;
    if (!a || !q.length) return;
    if (a.currentTime > 3) { a.currentTime = 0; return; }
    if (live.current.playbackMode === 'shuffle') { const pick = shufflePrevious(q, i, shuffle.current); go(pick.index, pick.state); return; }
    go(i > 0 ? i - 1 : q.length - 1);
  }, [go]);
  const prevRef = useRef(prev); prevRef.current = prev;

  const seek = useCallback((t: number) => { if (roomQueueHandler.current) { roomQueueHandler.current({ type: 'seek', position: t }); return; } const a = audio.current; if (a) { a.currentTime = Math.max(0, t); setClock(a.currentTime, clock.duration); } }, []);
  const playbackPosition = useCallback(() => audio.current?.currentTime || 0, []);
  const suspendForPreview = useCallback(() => {
    const element = audio.current;
    if (!element) return () => {};
    const wasPlaying = !element.paused, src = element.src, index = live.current.index;
    let interrupted = false;
    const manualPlay = () => { interrupted = true; };
    element.pause(); element.addEventListener('play', manualPlay);
    const position = element.currentTime;
    return () => {
      element.removeEventListener('play', manualPlay);
      if (!outputLost.current && wasPlaying && !interrupted && element === audio.current && element.src === src && live.current.index === index && element.paused && Math.abs(element.currentTime - position) < .5) {
        element.play().catch(() => {});
      }
    };
  }, []);
  const playbackRunning = useCallback(() => !!audio.current && !audio.current.paused && !audio.current.ended &&
    audio.current.readyState >= 2 && (!ios.current || !iosPendingResume.current && iosAudioSession()?.state !== 'interrupted'), []);
  const setRoomTransport = useCallback((handler: ((playing?: boolean) => boolean) | null) => { roomTransport.current = handler; }, []);
  const setFollowingRoom = useCallback((following: boolean) => { followingRoom.current = following; }, []);
  const followPlayback = useCallback((song: Song | null, position: number, shouldPlay: boolean) => {
    const a = audio.current;
    if (!a) return;
    if (!song || outputLost.current) { a.pause(); return; }
    const target = song.duration ? Math.min(position, Math.max(0, song.duration - 0.1)) : position;
    const { queue: currentQueue, index: currentIndex } = live.current;
    if (currentQueue[currentIndex]?.id !== song.id) {
      autoplay.current = shouldPlay;
      pendingSeek.current = target;
      setQueue([song]); setIndex(0); setLoadKey(key => key + 1);
      return;
    }
    if (a.error) return;
    autoplay.current = shouldPlay;
    if (audioSong.current !== song.id || a.readyState < 1) {
      pendingSeek.current = target;
      if (!shouldPlay) a.pause();
      else if (audioSong.current === song.id && a.getAttribute('src') && a.paused) a.play().catch(() => {});
      return;
    }
    if (!a.seeking && Math.abs(a.currentTime - target) > (shouldPlay ? 1.2 : 0.3)) {
      a.currentTime = target;
      setClock(a.currentTime, clock.duration);
    }
    if (shouldPlay && a.paused && !a.ended) a.play().catch(() => {});
    if (!shouldPlay && !a.paused) a.pause();
  }, []);
  const queueSong = (type: 'append' | 'insertNext', song: Song) => {
    if (!roomQueueHandler.current) return false;
    if (isDeviceSong(song.id)) toast('设备本地文件需要先上传并分享，才能加入一起听');
    else roomQueueHandler.current({ type, songId: song.id });
    return true;
  };
  const playNow = useCallback((song: Song) => {
    if (song.access?.playable === false) { toast(song.access.reason || '这首歌暂时无法播放'); return; }
    if (roomQueueHandler.current) {
      if (isDeviceSong(song.id)) { toast('设备本地文件需要先上传并分享，才能加入一起听'); return; }
      outputLost.current = false;
      roomQueueHandler.current({ type: 'playNow', songId: song.id }); return;
    }
    outputLost.current = false;
    const { queue: existing, index: currentIndex } = live.current;
    let at = existing.findIndex(item => item.id === song.id);
    const songs = [...existing];
    if (at < 0) { at = Math.max(0, currentIndex + 1); songs.splice(at, 0, song); }
    autoplay.current = true; pendingSeek.current = 0;
    shuffle.current = createShuffle(songs, at, shuffle.current);
    live.current = { ...live.current, queue: songs, index: at };
    setQueue(songs); setIndex(at); setLoadKey(key => key + 1);
  }, [toast]);
  const enqueue = useCallback((s: Song) => {
    if (queueSong('append', s)) return;
    if (s.access?.playable === false) { toast(s.access.reason || '这首歌暂时无法播放'); return; }
    if (!live.current.queue.length) { shuffle.current = createShuffle([s], 0); autoplay.current = false; setQueue([s]); setIndex(0); setLoadKey(k => k + 1); }
    else setQueue(q => [...q, s]);
    toast('已加入播放队列');
  }, [toast]);
  const appendMany = useCallback(async (all: Song[], canvasId?: string): Promise<CanvasState | null> => {
    const songs = all.filter(song => song.access?.playable !== false);
    if (!songs.length) throw new Error('这些歌曲暂时无法播放');
    if (roomQueueHandler.current) {
      if (songs.some(song => isDeviceSong(song.id))) throw new Error('本地歌曲需要先上传并分享');
      await roomQueueHandler.current(canvasId ? { type: 'appendCanvas', id: canvasId } : { type: 'appendMany', songIds: songs.map(song => song.id) });
      toast(`已接到播放列表末尾`);
      return null;
    }
    if (live.current.queue.length + songs.length > 500) throw new Error('播放列表最多 500 首，请先移除一些歌曲');
    let state: CanvasState | null = null, additions = songs;
    if (canvasId) {
      const result = await post<CanvasTake>('/api/canvas', { action: 'take', id: canvasId, capacity: 500 - live.current.queue.length });
      if (!isCanvasMusic(result.item)) throw new Error('这个物件不能播放');
      additions = (result.item.tracks ?? [result.item.song]).filter(song => song.access?.playable !== false);
      state = result.state;
    }
    const existing = live.current.queue;
    const combined = [...existing, ...additions];
    live.current = { ...live.current, queue: combined, index: existing.length ? live.current.index : 0 };
    if (!existing.length) shuffle.current = createShuffle(combined, 0);
    setQueue(combined);
    if (!existing.length) { outputLost.current = false; autoplay.current = true; pendingSeek.current = 0; setIndex(0); setLoadKey(key => key + 1); }
    toast('已接到播放列表末尾');
    return state;
  }, [toast]);
  const playNext = useCallback((s: Song) => {
    if (queueSong('insertNext', s)) return;
    if (s.access?.playable === false) { toast(s.access.reason || '这首歌暂时无法播放'); return; }
    if (!live.current.queue.length) { play([s]); return; }
    setQueue(q => { const i = live.current.index; const c = q.slice(); c.splice(i + 1, 0, s); return c; });
    toast('将在下一首播放');
  }, [play, toast]);
  const removeFromQueue = useCallback((i: number) => {
    if (roomQueueHandler.current) { if (roomKeys.current[i]) roomQueueHandler.current({ type: 'remove', key: roomKeys.current[i] }); return; }
    const { queue: q, index: cur } = live.current;
    if (i === cur) {
      const rest = q.filter((_, k) => k !== i);
      if (!rest.length) { resetUserStatePlayer(); return; }
      const pick = live.current.playbackMode === 'shuffle' ? shuffleNext(rest, -1, shuffle.current) : undefined;
      const at = pick?.index ?? Math.min(i, rest.length - 1);
      shuffle.current = pick?.state ?? createShuffle(rest, at, shuffle.current);
      live.current = { ...live.current, queue: rest, index: at };
      setQueue(rest); pendingSeek.current = 0; autoplay.current = live.current.playing; setIndex(at); setLoadKey(k => k + 1);
    } else { setQueue(q.filter((_, k) => k !== i)); if (i < cur) setIndex(cur - 1); }
    function resetUserStatePlayer() { shuffle.current = emptyShuffle(); live.current = { ...live.current, queue: [], index: -1 }; audio.current?.pause(); audio.current?.removeAttribute('src'); setQueue([]); setIndex(-1); setPlaying(false); setClock(0, 0); }
  }, []);

  const clearQueue = useCallback(() => {
    if (roomQueueHandler.current) { roomQueueHandler.current({ type: 'clear' }); return; }
    audio.current?.pause(); audio.current?.removeAttribute('src');
    autoplay.current = false; pendingSeek.current = 0;
    shuffle.current = emptyShuffle(); live.current = { ...live.current, queue: [], index: -1 };
    setQueue([]); setIndex(-1); setPlaying(false); setLoading(false); setError(null); setAudioInfo(null); setNowOpen(false); setClock(0, 0);
    toast('播放列表已清空');
  }, [toast]);
  const queueSeed = useCallback((): QueueSeed => {
    const { queue: songs, index, playbackMode } = live.current;
    const online = songs.filter(song => !isDeviceSong(song.id)).slice(0, 500);
    return { ids: online.map(song => song.id), index: Math.max(0, songs.slice(0, index).filter(song => !isDeviceSong(song.id)).length),
      position: isDeviceSong(songs[index]?.id ?? '') ? 0 : audio.current?.currentTime || 0,
      playing: !!audio.current && !audio.current.paused, mode: playbackMode,
      shuffle: createShuffle(online, Math.max(0, songs.slice(0, index).filter(song => !isDeviceSong(song.id)).length), shuffle.current) };
  }, []);
  const beginSharedQueue = useCallback(() => {
    if (personalQueue.current) return;
    const snapshot: PersonalQueue = { songs: [...live.current.queue], index: live.current.index, position: audio.current?.currentTime || 0, mode: live.current.playbackMode, shuffle: createShuffle(live.current.queue, live.current.index, shuffle.current) };
    let saved = snapshot;
    try {
      const existing = sessionStorage.getItem('nt-personal-queue-' + me?.id);
      if (existing) { const parsed = JSON.parse(existing); if (Array.isArray(parsed.songs) && Number.isInteger(parsed.index) && Number.isFinite(parsed.position) && PLAYBACK_MODES.includes(parsed.mode)) saved = parsed; }
      sessionStorage.setItem('nt-personal-queue-' + me?.id, JSON.stringify(saved));
    } catch { /* The in-memory copy still preserves this session. */ }
    personalQueue.current = saved; roomSignature.current = ''; setSharedQueue(true);
    const seed = queueSeed();
    put('/api/me/queue', { ids: seed.ids, index: seed.index, position: seed.position, mode: seed.mode, shuffle: seed.shuffle }).catch(() => {});
  }, [me?.id, queueSeed]);
  const applyRoomQueue = useCallback((snapshot: SharedQueue, position: number, shouldPlay: boolean) => {
    const songs = snapshot.entries.map(entry => entry.song);
    shuffle.current = createShuffle(songs, snapshot.index, snapshot.shuffle);
    const song = songs[snapshot.index];
    const signature = snapshot.entries.map(entry => entry.key).join(',') + ':' + snapshot.index + ':' + snapshot.mode;
    const previousKey = roomKeys.current[live.current.index];
    const changedSong = live.current.queue[live.current.index]?.id !== song?.id || previousKey !== snapshot.entries[snapshot.index]?.key;
    roomKeys.current = snapshot.entries.map(entry => entry.key);
    if (roomSignature.current !== signature) {
      setQueue(songs); setIndex(snapshot.index); setPlaybackMode(snapshot.mode);
      live.current = { ...live.current, queue: songs, index: snapshot.index, playbackMode: snapshot.mode };
      roomSignature.current = signature;
    }
    if (!song) { audio.current?.pause(); audio.current?.removeAttribute('src'); setPlaying(false); setLoading(false); setError(null); setAudioInfo(null); setNowOpen(false); setClock(0, 0); return; }
    if (changedSong) { autoplay.current = shouldPlay; pendingSeek.current = position; setLoadKey(key => key + 1); }
    else followPlayback(song, position, shouldPlay);
  }, [followPlayback]);
  const endSharedQueue = useCallback(() => {
    let saved = personalQueue.current;
    if (!saved) {
      try { const stored = JSON.parse(sessionStorage.getItem('nt-personal-queue-' + me?.id) || 'null');
        if (stored && Array.isArray(stored.songs) && Number.isInteger(stored.index) && Number.isFinite(stored.position) && PLAYBACK_MODES.includes(stored.mode)) saved = stored;
      } catch { /* ignore */ }
    }
    if (!saved) return;
    personalQueue.current = null; roomQueueHandler.current = null; roomKeys.current = []; roomSignature.current = ''; followingRoom.current = false; setSharedQueue(false);
    try { sessionStorage.removeItem('nt-personal-queue-' + me?.id); } catch { /* ignore */ }
    audio.current?.pause(); autoplay.current = false; pendingSeek.current = saved.position;
    shuffle.current = createShuffle(saved.songs, saved.index, saved.shuffle);
    live.current = { ...live.current, queue: saved.songs, index: saved.index, playbackMode: saved.mode };
    setQueue(saved.songs); setIndex(saved.index); setPlaybackMode(saved.mode); setPlaying(false); setError(null); setLoadKey(key => key + 1);
    if (!saved.songs.length) { audio.current?.removeAttribute('src'); setNowOpen(false); setClock(0, 0); }
    toast('已恢复你的个人列表，播放已暂停');
  }, [me?.id, toast]);
  const setRoomQueueHandler = useCallback((handler: ((command: QueueCommand) => void | Promise<void>) | null) => { roomQueueHandler.current = handler; }, []);
  const jumpTo = useCallback((index: number) => {
    outputLost.current = false;
    if (roomQueueHandler.current) { if (roomKeys.current[index]) roomQueueHandler.current({ type: 'jump', key: roomKeys.current[index] }); return; }
    go(index);
  }, [go]);
  const cyclePlaybackMode = useCallback(() => {
    if (roomQueueHandler.current) { roomQueueHandler.current({ type: 'mode' }); return; }
    const mode = PLAYBACK_MODES[(PLAYBACK_MODES.indexOf(live.current.playbackMode) + 1) % PLAYBACK_MODES.length];
    live.current = { ...live.current, playbackMode: mode }; setPlaybackMode(mode);
  }, []);
  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      const command = event.type === 'nt:lyrics-control' ? detail?.action : detail;
      if (command === 'toggle') toggle();
      else if (command === 'previous') prev();
      else if (command === 'next') next();
      else if (command === 'mode') cyclePlaybackMode();
    };
    window.addEventListener('nt:desktop-control', receive);
    window.addEventListener('nt:lyrics-control', receive);
    return () => {
      window.removeEventListener('nt:desktop-control', receive);
      window.removeEventListener('nt:lyrics-control', receive);
    };
  }, [toggle, prev, next, cyclePlaybackMode]);

  /* ----- favourites ----- */
  const toggleFav = useCallback((s: Song) => {
    if (isDeviceSong(s.id)) return;
    const aliases = sourceIds(s);
    const had = aliases.some(id => favIds.has(id));
    setFavIds(prevSet => { const n = new Set(prevSet); for (const id of aliases) { if (had) n.delete(id); else n.add(id); } return n; });
    (had ? del(`/api/me/favorites/${s.id}`) : put(`/api/me/favorites/${s.id}`)).catch(e => {
      setFavIds(prevSet => { const n = new Set(prevSet); for (const id of aliases) { if (had) n.add(id); else n.delete(id); } return n; });
      toast(e.message);
    });
  }, [favIds, toast]);
  const reloadPlaylists = useCallback(async () => { try { setPlaylists((await get('/api/me/playlists')).playlists); } catch { /* ignore */ } }, []);

  const value: AppCtx = useMemo(() => ({
    ready, me, setMe, loadSession, logout, favIds, toggleFav, deviceMusic, playlists, reloadPlaylists,
    saveDialog, openSave: (s: Song) => setSaveDialog(s), closeSave: () => setSaveDialog(null), audioInfo,
    sourcePreference, setSourcePreference, playbackSource, setPlaybackSource,
    queue, index, current, playing, loading, error, playbackMode, volume, setVolume, toggleMute,
    play, toggle, next: () => next(), prev, seek, playbackPosition, playbackRunning, suspendForPreview, followPlayback, setFollowingRoom, setRoomTransport,
    cyclePlaybackMode, clearQueue, sharedQueue, queueSeed, beginSharedQueue, endSharedQueue, applyRoomQueue, setRoomQueueHandler,
    playNow, enqueue, appendMany, playNext, removeFromQueue, jumpTo,
    nowOpen, setNowOpen, menu, openMenu: (song, e) => setMenu({ song, x: e.clientX, y: e.clientY }), closeMenu: () => setMenu(null),
    toast, toasts, theme, setTheme, showTr, setShowTr, tint,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [sourcePreference, setSourcePreference, playbackSource, setPlaybackSource, volume, setVolume, toggleMute, clearQueue, sharedQueue, queueSeed, beginSharedQueue, endSharedQueue, applyRoomQueue, setRoomQueueHandler, cyclePlaybackMode, jumpTo, ready, me, favIds, deviceMusic, playlists, saveDialog, audioInfo, queue, index, current, playing, loading, error, playbackMode, nowOpen, menu, toasts, theme, showTr, tint, toggleFav, play, toggle, prev, seek, playbackPosition, playbackRunning, suspendForPreview, followPlayback, setFollowingRoom, setRoomTransport, playNow, enqueue, appendMany, playNext, removeFromQueue, go, toast, next, logout, loadSession, reloadPlaylists]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
