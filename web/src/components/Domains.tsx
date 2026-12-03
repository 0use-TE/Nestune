'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { ApiError, api, post } from '@/lib/api';
import { useApp } from '@/lib/app';
import { useSocial } from '@/lib/social';
import { inviteFriends, type DomainDetail, type DomainMessage, type DomainSummary } from '@/lib/social-types';
import { DEFAULT_DOMAIN_SPRAY_BRUSH, DOMAIN_SPRAY_BRUSHES, DOMAIN_SPRAY_COLORS, type DomainSprayBrush, type DomainSprayColor, type DomainSprayPaths, type DomainSprayStroke } from '@/lib/domain-spray';
import { isTopOverlay, registerOverlay } from '@/lib/overlays';
import type { Song } from '@/lib/types';
import { Avatar, Cover } from './Cover';
import { CanvasSource } from './CanvasSource';
import { DomainDrawerCue, DomainDrawerHandle, DomainSongDrop } from './DomainDrawers';
import { DomainSurface } from './DomainSurface';
import { Vinyl } from './MusicArtwork';
import { ChatSongPicker } from './ChatSongPicker';
import { Icon } from './Icon';
import { ListeningRoomChat, ListeningRoomControls } from './ListeningRoom';
import { Loading } from './Loading';
import { PlayerTogether } from './PlayerTogether';
import { Sheet } from './Sheet';

export const domainListHref = '/social?tab=domains';
export const domainHref = (id: number) => domainListHref + '&domain=' + id;

const blankLabel = { id: 'domain-idle', name: '', cover: null };

function DomainRecord({ track, className }: { track: DomainSummary['nowPlaying']; className: string }) {
  return <div className={className} data-playing={!!track?.playing || undefined} data-idle={!track || undefined} aria-hidden="true">
    <Vinyl song={track ?? blankLabel} spinning={track?.playing} />
    {!track && <Icon n="note" s={17} />}
  </div>;
}

function DomainStrip({ domain, color, brush, onPaint }: {
  domain: DomainSummary; color?: DomainSprayColor; brush?: DomainSprayBrush;
  onPaint?: (path: DomainSprayPaths) => Promise<DomainSprayStroke>;
}) {
  const content = <>
    {(color || !!domain.spray?.length) && <DomainSurface strokes={domain.spray} color={color} brush={brush} onPaint={onPaint} />}
    <DomainRecord track={domain.nowPlaying} className="domain-row-record" />
    <div className="domain-row-info"><b className="t1">{domain.name}</b>
      <small className="sub t1">{domain.members} 位成员{domain.track ? ` · 正在听 ${domain.track}` : domain.listeners ? ` · ${domain.listeners} 人在听` : ''}</small>
    </div>
    <Icon n={color ? 'spray' : 'forward'} s={17} />
  </>;
  return color ? <div className="domain-row domain-row-surface domain-strip-editor">{content}</div> :
    <Link className="domain-row domain-row-surface" href={domainHref(domain.id)}>{content}</Link>;
}

function DomainPaintSheet({ domain, frame, onPaint, onClose }: {
  domain: DomainSummary; frame: RefObject<HTMLElement | null>;
  onPaint: (path: DomainSprayPaths) => Promise<DomainSprayStroke>; onClose: () => void;
}) {
  const [color, setColor] = useState<DomainSprayColor>(DOMAIN_SPRAY_COLORS[0]);
  const [brush, setBrush] = useState<DomainSprayBrush>(DEFAULT_DOMAIN_SPRAY_BRUSH);
  const [width, setWidth] = useState<number>();
  useLayoutEffect(() => {
    const node = frame.current;
    if (!node) return;
    const measure = () => setWidth(node.getBoundingClientRect().width);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [frame]);
  return <Sheet title="给域横条喷漆" hideHeading onClose={onClose} className="domain-spray-sheet">
    <div className="domain-spray-preview" style={{ width }}>
      <DomainStrip domain={domain} color={color} brush={brush} onPaint={onPaint} />
    </div>
    <div className="domain-paint-tools">
      <div className="domain-colors" role="group" aria-label="喷漆颜色">
        {DOMAIN_SPRAY_COLORS.map((swatch, index) => <button type="button" key={swatch}
          aria-label={['蓝色', '黄色', '粉色', '绿色', '紫色', '米白色'][index]}
          aria-pressed={color === swatch} style={{ backgroundColor: swatch }} onClick={() => setColor(swatch)} />)}
      </div>
      <div className="domain-brushes" role="group" aria-label="笔刷">
        {DOMAIN_SPRAY_BRUSHES.map(option => <button key={option.id} type="button" className="chip"
          aria-pressed={brush === option.id} onClick={() => setBrush(option.id)}>{option.label}</button>)}
      </div>
      <button type="button" className="btn sm ghost" onClick={onClose}>完成</button>
    </div>
  </Sheet>;
}

function DomainTurntable({ track, transport }: { track: DomainSummary['nowPlaying']; transport?: ReactNode }) {
  return <div className="domain-deck" data-playing={!!track?.playing || undefined} data-cued={!!track || undefined}>
    <div className="domain-platter" data-domain-song-target="play"><DomainRecord track={track} className="domain-stage-record" /></div>
    <div className="domain-arm-base" aria-hidden="true" />
    <div className="domain-tonearm" aria-hidden="true"><i /><b /></div>
    <div className="domain-deck-transport">
      <i className="domain-deck-light" aria-hidden="true" />
      {transport}
    </div>
  </div>;
}

function refreshDomains() { window.dispatchEvent(new Event('nt:domain-refresh')); }

async function writeDomain<T = { ok: boolean; added?: boolean }>(data: Record<string, unknown>) {
  const result = await post<T>('/api/domains', data);
  refreshDomains();
  return result;
}

function useDomains<T>(path: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  useEffect(() => {
    let request: AbortController | undefined;
    function refresh() {
      request?.abort();
      const next = new AbortController();
      request = next;
      api<T>(path, { signal: next.signal }).then(value => {
        if (!next.signal.aborted) { setData(value); setError(''); }
      }).catch(error => {
        if (next.signal.aborted) return;
        if (error instanceof ApiError && error.status === 404) setData(undefined);
        setError(error instanceof Error ? error.message : '域暂时无法加载');
      });
    }
    function onVisible() { if (!document.hidden) refresh(); }
    refresh();
    window.addEventListener('nt:domain-refresh', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      request?.abort();
      window.removeEventListener('nt:domain-refresh', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [path]);
  return { data, error };
}

export function Domains({ domainId }: { domainId: number | null }) {
  return domainId ? <DomainPage key={domainId} id={domainId} /> : <DomainList />;
}

function DomainList() {
  const { me, toast } = useApp();
  const router = useRouter();
  const { state } = useSocial();
  const { data, error } = useDomains<{ domains: DomainSummary[] }>('/api/domains');
  const [name, setName] = useState('');
  const [domainQuery, setDomainQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const previous = state?.rooms.find(room => !room.domain && room.active);
  const pending = state?.rooms.some(room => !room.active && room.inviteId);

  const domains = (data?.domains ?? []).filter(domain => domain.name.toLocaleLowerCase().includes(domainQuery.trim().toLocaleLowerCase()))
    .sort((a, b) => Number(b.invited) - Number(a.invited));

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      const { id } = await writeDomain<{ id: number }>({ action: 'create', name: name.trim() });
      setCreating(false); router.push(domainHref(id));
    } catch (error) { toast(error instanceof Error ? error.message : '创建域失败'); }
    finally { setBusy(false); }
  }

  async function answer(domainId: number, accept: boolean) {
    setBusy(true);
    try {
      await writeDomain({ action: accept ? 'accept' : 'decline', domainId });
      if (accept) router.push(domainHref(domainId));
    } catch (error) { toast(error instanceof Error ? error.message : '无法处理邀请'); }
    finally { setBusy(false); }
  }

  return <section className="domains" aria-label="域列表">
    <div className="domain-list-toolbar">
      {(domainQuery || (data?.domains.length ?? 0) > 6) && <label className="chat-song-search"><Icon n="search" s={16} />
        <input type="search" aria-label="搜索域" placeholder="搜索域" value={domainQuery} onChange={event => setDomainQuery(event.target.value)} />
      </label>}
      <button type="button" className="btn sm" onClick={() => setCreating(true)}><Icon n="plus" s={16} />创建域</button></div>
    {error && <p role="alert" className="err">{error}</p>}
    {!data && !error && <Loading />}
    {data?.domains.length === 0 && <p className="sub domain-empty">还没有加入域</p>}
    {!!data?.domains.length && !domains.length && <p className="sub domain-empty">没有找到域</p>}
    <ul className="domain-list">
      {domains.map(domain => <li key={domain.id}>
        {domain.invited ? <div className="domain-row">
          <div className="domain-row-icon"><Icon n="users" s={20} /></div>
          <div className="domain-row-info"><b className="t1">{domain.name}</b><small className="sub">邀请你加入</small></div>
          <button type="button" className="btn sm" disabled={busy} onClick={() => void answer(domain.id, true)}>接受</button>
          <button type="button" className="link" disabled={busy} onClick={() => void answer(domain.id, false)}>拒绝</button>
        </div> : <DomainStrip domain={domain} />}
      </li>)}
    </ul>
    {previous?.group && <details className="domain-temporary">
      <summary className="domain-row"><Icon n="users" s={18} /><b className="domain-row-info">临时一起听</b><Icon n="down" s={17} /></summary>
      <div className="domain-legacy">
        <ListeningRoomControls key={previous.id} room={previous} />
        <ListeningRoomChat key={previous.id} room={previous} />
      </div>
    </details>}
    {me && !previous?.group && (pending || previous && !previous.onThisDevice) && <PlayerTogether inviting={false} onClose={() => {}} active={null} />}
    {creating && <Sheet title="创建域" onClose={() => setCreating(false)}>
      <form className="domain-create" onSubmit={create}>
        <label>域名<input autoFocus maxLength={32} value={name} onChange={event => setName(event.target.value)} /></label>
        <button className="btn sm" disabled={busy || !name.trim()}>创建</button>
      </form>
    </Sheet>}
  </section>;
}

function DomainPage({ id }: { id: number }) {
  const app = useApp();
  const { state, action: socialAction, playbackError } = useSocial();
  const router = useRouter();
  const { data, error } = useDomains<{ domain: DomainDetail }>('/api/domains?id=' + id);
  const domain = data?.domain;
  const [panel, setPanel] = useState<'members' | 'invite' | 'spray' | 'delete' | null>(null);
  const [drawer, setDrawer] = useState<'playlist' | 'chat' | null>(null);
  const domainPage = useRef<HTMLElement>(null);
  const drawerId = useId();
  const [liftingRecord, setLiftingRecord] = useState(false);
  const [picker, setPicker] = useState<'domain-share' | 'domain-add' | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState('');
  const [songQuery, setSongQuery] = useState('');
  const [friendQuery, setFriendQuery] = useState('');
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const [older, setOlder] = useState<{ messages: DomainMessage[]; hasEarlier: boolean }>();
  const list = useRef<HTMLDivElement>(null);
  const followBottom = useRef(true);
  const live = state?.rooms.find(room => room.active && room.domain?.id === id);
  const here = live?.onThisDevice ? live : null;
  const owner = domain?.ownerId === app.me?.id;

  const recent = domain?.messages;
  const latestMsg = recent?.at(-1)?.id;
  const queueOpen = drawer === 'playlist';
  const chatOpen = drawer === 'chat';
  const track = domain?.nowPlaying;

  function changeDrawer(open: 'playlist' | 'chat' | null) {
    setDrawer(open);
    setPicker(null);
  }

  useEffect(() => {
    if (list.current && followBottom.current) list.current.scrollTop = list.current.scrollHeight;
  }, [chatOpen, latestMsg]);

  useEffect(() => {
    if (!drawer || panel || picker === 'domain-share') return;
    const close = () => { setDrawer(null); setPicker(null); };
    const unregister = registerOverlay(close);
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && isTopOverlay(close)) {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener('keydown', key);
    return () => { unregister(); document.removeEventListener('keydown', key); };
  }, [drawer, panel, picker]);

  async function doAction<T>(work: () => Promise<T>) {
    setBusy(true);
    try { return await work(); }
    catch (error) { app.toast(error instanceof Error ? error.message : '域操作失败'); }
    finally { setBusy(false); }
  }
  const write = (data: Record<string, unknown>) => writeDomain({ ...data, domainId: id });
  async function send(event: FormEvent) {
    event.preventDefault();
    if (!draft.trim() || busy) return;
    await doAction(async () => {
      followBottom.current = true;
      await write({ action:'message', text: draft.trim() });
      setDraft(current => current === draft ? '' : current);
    });
  }
  function addSong(songId: string) {
    if (busy || savedIds.has(songId)) return;
    void doAction(async () => {
      const result = await write({ action: 'add', songId });
      app.toast(result.added ? '已添加到域播放列表' : '域播放列表里已经有这首歌了');
    });
  }

  function chooseSong(songId: string) {
    if (!picker || busy) return;
    if (picker === 'domain-add') { addSong(songId); return; }
    void doAction(async () => {
      followBottom.current = true;
      await write({ action: 'share', songId });
      setPicker(null);
    });
  }
  async function loadEarlier() {
    const before = older?.messages[0]?.id ?? recent?.[0]?.id;
    const node = list.current;
    if (!before || !node) return;
    const offset = node.scrollHeight - node.scrollTop;
    await doAction(async () => {
      const previous = await api<{ messages: DomainMessage[]; hasEarlier: boolean }>(`/api/domains?id=${id}&before=${before}`);
      followBottom.current = false;
      setOlder({ ...previous, messages: [...previous.messages, ...(older?.messages ?? [])] });
      requestAnimationFrame(() => { node.scrollTop = node.scrollHeight - offset; });
    });
  }

  const messages = [...(older?.messages ?? []), ...(recent ?? [])];
  const friends = inviteFriends(state?.people, domain?.memberIds);
  const query = friendQuery.trim().toLocaleLowerCase();
  const visibleFriends = friends.filter(friend => [friend.name, friend.username].some(value => value.toLocaleLowerCase().includes(query)));
  const songFilter = songQuery.trim().toLocaleLowerCase();
  const playlist = domain?.songs.filter(({ song }) => !songFilter || [song.name, ...song.artists.map(artist => artist.name)].some(value => value.toLocaleLowerCase().includes(songFilter))) ?? [];
  const savedIds = new Set(domain?.songs.map(({ song }) => song.id));
  const nameOf = (userId: number | null) => userId === app.me?.id ? app.me.displayName : state?.people.find(person => person.id === userId)?.name || '成员';
  const activeRoom = state?.rooms.find(room => room.active);
  const canPlay = !!state && (!activeRoom || !!here);
  const playback = here?.playback;

  async function playInDomain(command: { type: 'playNow'; songId: string } | { type: 'jump'; key: string }, closeDrawer = false) {
    if (busy) return;
    if (!canPlay) {
      app.toast(live && !here ? '请在参加同步的设备上切歌' : '请先退出当前的一起听');
      return;
    }
    await doAction(async () => {
      const started = here ? null : await socialAction({ action: 'joinDomain', domainId: id });
      const room = here ?? started?.rooms.find(room => room.active && room.onThisDevice && room.domain?.id === id);
      if (!room) throw new Error('未能加入域播放');
      await socialAction({ action: 'roomQueue', roomId: room.id, command });
      if (closeDrawer) changeDrawer(null);
    });
  }

  return <article ref={domainPage} className="domain-page" data-domain-stage={domain ? "" : undefined}>
    <header className="domain-heading">
      <Link className="ib" href={domainListHref} aria-label="返回域列表" title="返回域列表"><Icon n="back" /></Link>
      <h2 className="t1">{domain?.name ?? '域'}</h2>
      {domain && <div className="domain-tools">
        <button type="button" className="domain-tool" title="给域横条喷漆" aria-label="给域横条喷漆" onClick={() => setPanel('spray')}>
          <Icon n="spray" s={17} /><span>喷漆</span>
        </button>
        <button type="button" className="domain-tool" aria-label="域成员" title="域成员" onClick={() => setPanel('members')}>
          <Icon n="users" s={17} /><span>成员</span>
        </button>
      </div>}
    </header>
    {error && <p role="alert" className="err">{error}</p>}
    {!domain && !error && <Loading />}
    {domain && <div className="domain-studio" data-lifting-record={liftingRecord || undefined}>
      <DomainSongDrop onDrop={addSong} onPlay={key => void playInDomain({ type: 'jump', key }, true)} onLift={setLiftingRecord} />
      <div className="domain-turntable">
        <div className="domain-deck-space">
          <DomainTurntable track={track} transport={here && playback && <button type="button" className="ib"
            aria-label={playback.playing ? '暂停域播放' : '开始域播放'} title={playback.playing ? '暂停域播放' : '开始域播放'}
            disabled={busy} onClick={() => void doAction(() => socialAction({
              action: 'roomPlayback', roomId: here.id, songId: playback.songId, playing: !playback.playing,
            }))}><Icon n={playback.playing ? 'pause' : 'play'} s={18} /></button>} />
        </div>
        <div className="domain-deck-caption">
          <div className="domain-track">
            <h3 className="t1">{track?.name ?? '唱片还没放上'}</h3>
            <div className="domain-track-details">
              {track?.artist && <small className="t1 sub">{track.artist}</small>}
              <small className="sub domain-listeners">{domain.listeners ? `${domain.listeners} 人在听` : '暂无人在听'}</small>
            </div>
          </div>
          <div className="domain-stage-controls">
            <button type="button" className={`btn sm ${here ? 'ghost' : ''}`} disabled={busy || !!live && !here}
              onClick={() => void doAction(() => here ? socialAction({ action:'leave', roomId:here.id }) : socialAction({ action:'joinDomain', domainId:id }))}>
              {here ? '退出同步' : live ? '另一台设备在听' : '加入一起听'}
            </button>
          </div>
          {here && playbackError && <p className="err domain-playback-error" role="alert">{playbackError}</p>}
        </div>
      </div>
      <div className="domain-chat-dock" data-open={chatOpen || undefined}>
        <DomainDrawerHandle open={chatOpen} direction="up" controls={drawerId + '-chat'} onChange={open => {
          if (open) { followBottom.current = true; setAwayFromLatest(false); }
          changeDrawer(open ? 'chat' : null);
        }}>
          <i aria-hidden="true" /><Icon n="lyrics" s={16} /><span>群聊</span>
          <DomainDrawerCue open={chatOpen} type="chat" />
        </DomainDrawerHandle>
        <section id={drawerId + '-chat'} inert={!chatOpen} aria-hidden={!chatOpen} className="social-chat domain-chat" aria-label="域群聊">
          <div className="social-messages" ref={list} role="log" onScroll={event => {
            const node = event.currentTarget;
            followBottom.current = node.scrollHeight - node.clientHeight - node.scrollTop < 70;
            setAwayFromLatest(!followBottom.current);
          }}>
            {(older?.hasEarlier ?? domain.hasEarlier) && <button className="link social-earlier" disabled={busy} onClick={() => void loadEarlier()}>更早的消息</button>}
            {!messages.length && <p className="center sub">暂无消息</p>}
            {messages.map(message => {
              const mine = message.senderId === app.me?.id;
              const song = message.song;
              const saved = !!song && savedIds.has(song.id);
              return <div className={`message-entry ${mine ? 'mine' : ''}`} key={message.id}>
                <small className="message-meta">
                  {!mine && message.senderId && <Link href={`/people/${message.senderId}`}>{nameOf(message.senderId)} · </Link>}
                  <time dateTime={new Date(message.sentAt).toISOString()} title={new Date(message.sentAt).toLocaleString()}>{new Date(message.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                </small>
                {song ? <CanvasSource source={{ kind: 'song', songId: song.id, name: song.name, cover: song.cover }}>
                  <div className="chat-song-card domain-song-card">
                  <button type="button" className="chat-song-row" aria-label={`播放 ${song.name}`} disabled={busy || !canPlay}
                    title={canPlay ? '一起播放' : '请先退出当前的一起听'} onClick={() => void playInDomain({ type: 'playNow', songId: song.id })}>
                    <Cover src={song.cover} seed={song.id} />
                    <span className="chat-song-text"><b className="t1">{song.name}</b><small className="t1">{song.artist}</small></span>
                    <Icon n="play" s={15} />
                  </button>
                  <button className="ib" data-no-music-drag aria-label={saved ? '已添加到域播放列表' : '添加到域播放列表'} title={saved ? '已添加到域播放列表' : '添加到域播放列表'} disabled={busy || saved} onClick={() => addSong(song.id)}><Icon n={saved ? 'check' : 'plus'} s={17} /></button>
                </div></CanvasSource> : <p className={`social-message ${mine ? 'mine' : ''}`}>{message.text}</p>}
              </div>;
            })}
          </div>
          <div className="chat-composer">
            {awayFromLatest && <button type="button" className="domain-latest btn sm" onClick={() => {
              if (list.current) list.current.scrollTop = list.current.scrollHeight;
            }}><Icon n="down" s={14} />回到最新消息</button>}
            <form onSubmit={send}>
              <button type="button" className="ib" aria-label="分享歌曲" title="分享歌曲" disabled={busy} onClick={() => setPicker('domain-share')}><Icon n="note" s={18} /></button>
              <input aria-label="域消息" enterKeyHint="send" placeholder="输入消息" maxLength={1000} value={draft} onChange={event => setDraft(event.target.value)} />
              <button className="ib" aria-label="发送消息" disabled={busy || !draft.trim()} onPointerDown={event => { if (event.currentTarget.form?.contains(document.activeElement)) event.preventDefault(); }}><Icon n="send" s={17} /></button>
            </form>
          </div>
        </section>
      </div>
      <div className="domain-queue-dock" data-open={queueOpen || undefined}>
        <DomainDrawerHandle open={queueOpen} direction="right" controls={drawerId + '-queue'}
          onChange={open => changeDrawer(open ? 'playlist' : null)}>
          <div className="domain-queue-peek" aria-hidden="true">
            {(domain.songs.length ? domain.songs.slice(0, 3).map(({ song }) => song) : [blankLabel]).map(song =>
              <Vinyl key={song.id} song={song} />)}
          </div>
          <DomainDrawerCue open={queueOpen} type="playlist" />
        </DomainDrawerHandle>
        <section id={drawerId + '-queue'} className="domain-queue-panel" inert={!queueOpen} aria-hidden={!queueOpen} aria-label="域播放列表">
          <header className="domain-queue-heading" data-domain-song-target>
            <div><h3>域播放列表</h3><small className="sub">{domain.songs.length} 首</small></div>
            <button type="button" className="ib" title="添加歌曲" aria-label={picker === 'domain-add' ? '收起添加歌曲' : '添加歌曲'}
              aria-expanded={picker === 'domain-add'} onClick={() => setPicker(picker === 'domain-add' ? null : 'domain-add')}><Icon n={picker === 'domain-add' ? 'x' : 'plus'} s={19} /></button>
          </header>
          {picker === 'domain-add' ? <ChatSongPicker embedded savedIds={savedIds} current={app.current} busy={busy} purpose={picker} onShare={chooseSong} onClose={() => setPicker(null)} /> :
            <div className="domain-queue-tracklist" data-domain-song-target>
              {(songQuery || domain.songs.length > 6) && <label className="chat-song-search"><Icon n="search" s={16} />
                <input type="search" aria-label="搜索域播放列表" placeholder="搜索歌名或歌手" value={songQuery} onChange={event => setSongQuery(event.target.value)} />
              </label>}
              {!!domain.songs.length && !playlist.length && <p className="sub domain-empty">没有找到歌曲</p>}
              {!domain.songs.length && <p className="sub domain-empty">域播放列表还没有歌曲</p>}
              <ul className="domain-song-list domain-scroll">{playlist.map(({ key, song, addedBy }) => <li key={key} data-current={domain.currentQueueKey === key || undefined}>
                <CanvasSource domainEntryKey={key} className="domain-track-source" source={{ kind: 'song', songId: song.id, name: song.name, cover: song.cover }}>
                  <div className="domain-queue-disc"><Vinyl song={song} spinning={domain.currentQueueKey === key && track?.playing} /></div>
                  <span className="domain-row-info"><b className="t1">{song.name}</b><small className="sub t1">{song.artists.map(artist => artist.name).join(' / ')} · {nameOf(addedBy)} 添加</small></span>
                </CanvasSource>
                <button type="button" className="ib" aria-label={`播放 ${song.name}`} aria-current={domain.currentQueueKey === key || undefined} title="播放" disabled={busy || !canPlay}
                  onClick={() => void playInDomain({ type: 'jump', key })}><Icon n="play" s={17} /></button>
                <button type="button" className="ib" aria-label={`分享到域群聊 ${song.name}`} title="分享到域群聊" disabled={busy} onClick={() => void doAction(async () => {
                  followBottom.current = true;
                  await write({ action: 'share', songId: song.id });
                  changeDrawer('chat');
                })}><Icon n="send" s={17} /></button>
                <button type="button" className="ib" disabled={busy} aria-label={`从域播放列表移除 ${song.name}`} title="从域播放列表移除"
                  onClick={() => void doAction(() => write({ action:'remove', entryKey:key }))}><Icon n="x" s={16} /></button>
              </li>)}</ul>
            </div>}
        </section>
      </div>
      {panel === 'spray' && <DomainPaintSheet domain={domain} frame={domainPage} onClose={() => setPanel(null)} onPaint={async path => {
        try {
          const result = await writeDomain<{ stroke: DomainSprayStroke }>({ action: 'spray', domainId: id, ...path });
          return result.stroke;
        } catch (error) {
          app.toast(error instanceof Error ? error.message : '保存喷漆失败');
          throw error;
        }
      }} />}
      {panel === 'members' && <Sheet title="域成员" onClose={() => setPanel(null)}>
        <div className="domain-sheet-actions"><button type="button" className="btn sm" onClick={() => {
          setFriendQuery(''); setPanel('invite');
        }}><Icon n="plus" s={16} />邀请好友</button>
          {!!domain.pendingIds.length && <small className="sub">{domain.pendingIds.length} 个待接受</small>}
        </div>
        <ul className="domain-people domain-scroll">{domain.memberIds.map(userId => {
          const person = state?.people.find(person => person.id === userId);
          return <li key={userId}><Link className="share-recipient" href={`/people/${userId}`}>
            <Avatar name={nameOf(userId)} src={userId === app.me?.id ? app.me.avatar : person?.avatar} />
            <b className="t1">{nameOf(userId)}</b>
            {person?.online && <small className="social-online">在线</small>}
            {userId === domain.ownerId && <small className="sub">域主</small>}
            <Icon n="forward" s={16} />
          </Link></li>;
        })}</ul>
        <div className="domain-member-actions">
          {domain.memberIds.length > 1 && <button type="button" className="link" disabled={busy} onClick={() => void doAction(async () => {
            await write({ action:'leave' }); dispatchEvent(new Event('nt:social-refresh')); router.replace(domainListHref);
          })}>退出域</button>}
          {owner && <button type="button" className="link domain-delete-link" disabled={busy} onClick={() => setPanel('delete')}>删除域</button>}
        </div>
      </Sheet>}
      {panel === 'delete' && owner && <Sheet title="删除域？" onClose={() => { if (!busy) setPanel('members'); }}>
        <p>删除「{domain.name}」会一并删除共同播放列表、聊天记录和横条上的喷漆。</p>
        <div className="domain-member-actions">
          <button type="button" className="btn ghost sm" disabled={busy} onClick={() => setPanel('members')}>取消</button>
          <button type="button" className="btn sm" disabled={busy} onClick={() => void doAction(async () => {
            await write({ action: 'delete' });
            dispatchEvent(new Event('nt:social-refresh'));
            router.replace(domainListHref);
          })}>删除域</button>
        </div>
      </Sheet>}
      {panel === 'invite' && <Sheet title="邀请好友" onClose={() => setPanel('members')}>
        <label className="chat-song-search"><Icon n="search" s={16} />
          <input type="search" aria-label="搜索好友" placeholder="搜索昵称或用户名" value={friendQuery} onChange={event => setFriendQuery(event.target.value)} />
        </label>
        <ul className="domain-people domain-scroll">{visibleFriends.map(friend => {
          const pending = domain.pendingIds.includes(friend.id);
          return <li key={friend.id} className="domain-invite-row">
            <Avatar name={friend.name} src={friend.avatar} />
            <span className="domain-row-info"><b className="t1">{friend.name}</b>
              <small className="sub t1">@{friend.username}{friend.online !== null && <span className={friend.online ? 'social-online' : ''}> · {friend.online ? '在线' : '离线'}</span>}</small>
            </span>
            <button type="button" className="btn ghost sm" disabled={pending || busy} aria-label={`${pending ? '已邀请' : '邀请'} ${friend.name}`}
              onClick={() => void doAction(async () => {
                await write({ action: 'invite', peerId: friend.id }); app.toast('已邀请 ' + friend.name);
              })}>{pending ? '已邀请' : '邀请'}</button>
          </li>;
        })}</ul>
        {!visibleFriends.length && <p className="sub domain-empty">{query ? '没有找到好友' : '暂无可邀请好友'}</p>}
      </Sheet>}
      {picker === 'domain-share' && <ChatSongPicker savedIds={savedIds} current={app.current} busy={busy} purpose={picker} onShare={chooseSong} onClose={() => setPicker(null)} />}
    </div>}
  </article>;
}

export function AddToDomain({ song, onClose }: { song: Song; onClose: () => void }) {
  const app = useApp();
  const { data, error } = useDomains<{ domains: DomainSummary[] }>('/api/domains');
  const [busy, setBusy] = useState(false);
  const list = data?.domains.filter(domain => !domain.invited);
  async function add(id: number) {
    setBusy(true);
    try {
      const result = await writeDomain({ action:'add', domainId:id, songId:song.id });
      app.toast(result.added ? '已添加到域播放列表' : '域播放列表里已经有这首歌了');
      onClose();
    } catch (error) { app.toast(error instanceof Error ? error.message : '添加失败'); }
    finally { setBusy(false); }
  }
  return <Sheet title="添加到域播放列表" onClose={onClose}>
    {error && <p role="alert" className="err">{error}</p>}
    {!data && !error && <Loading />}
    {list?.length === 0 && <Link href={domainListHref} className="link" onClick={() => { app.setNowOpen(false); onClose(); }}>先创建或加入一个域</Link>}
    <ul className="domain-list">{list?.map(domain => <li key={domain.id}><button type="button" className="domain-row" disabled={busy} onClick={() => void add(domain.id)}>
      <Icon n="users" s={18} /><b className="t1">{domain.name}</b><Icon n="plus" s={18} />
    </button></li>)}</ul>
  </Sheet>;
}
