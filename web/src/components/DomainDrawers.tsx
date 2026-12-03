'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { CanvasSource } from '@/lib/canvas-types';
import { Cover } from './Cover';
import { Icon } from './Icon';
import { Vinyl } from './MusicArtwork';

export function DomainDrawerHandle({ open, direction, controls, onChange, children }: {
  open: boolean; direction: 'right' | 'up'; controls: string; onChange: (open: boolean) => void; children: ReactNode;
}) {
  const start = useRef<{ coordinate: number; pointer: number } | null>(null);
  const handled = useRef(false);
  const left = direction === 'right';
  function clearHandle(dock: HTMLElement | null) {
    start.current = null;
    dock?.style.removeProperty('--domain-pull');
    dock?.removeAttribute('data-pulling');
  }

  return <button type="button" className={left ? 'domain-queue-handle' : 'domain-chat-handle'}
    aria-expanded={open} aria-controls={controls} aria-label={open ? (left ? '收起域播放列表' : '收起域群聊') : (left ? '展开域播放列表' : '展开域群聊')}
    data-domain-song-target={left ? '' : undefined}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      handled.current = false;
      start.current = { coordinate: left ? event.clientX : -event.clientY, pointer: event.pointerId };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      if (start.current?.pointer !== event.pointerId) return;
      const distance = (left ? event.clientX : -event.clientY) - start.current.coordinate;
      if (Math.abs(distance) < 4) return;
      const dock = event.currentTarget.parentElement;
      dock?.setAttribute('data-pulling', '');
      dock?.style.setProperty('--domain-pull', (left ? distance : -distance) + 'px');
    }}
    onPointerUp={event => {
      if (start.current?.pointer !== event.pointerId) return;
      const distance = (left ? event.clientX : -event.clientY) - start.current.coordinate;
      clearHandle(event.currentTarget.parentElement);
      if (Math.abs(distance) > 25) {
        handled.current = true;
        onChange(distance > 0);
      }
    }}
    onLostPointerCapture={event => clearHandle(event.currentTarget.parentElement)}
    onClick={event => { if (event.detail === 0 || !handled.current) onChange(!open); handled.current = false; }}>
    {children}
  </button>;
}

type SongDrag = { source: CanvasSource; domainEntryKey?: string; pointer: number; x: number; y: number };

export function DomainSongDrop({ onDrop, onPlay, onLift }: {
  onDrop: (songId: string) => void; onPlay: (entryKey: string) => void; onLift: (lifting: boolean) => void;
}) {
  const [ghost, setGhost] = useState<SongDrag | null>(null);
  const [over, setOver] = useState(false);
  const active = useRef<SongDrag | null>(null);
  const handlers = useRef({ onDrop, onPlay });
  handlers.current = { onDrop, onPlay };

  useEffect(() => {
    const target = (x: number, y: number) => {
      const node = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-domain-song-target]');
      const playback = node?.dataset.domainSongTarget === 'play';
      return playback === !!active.current?.domainEntryKey ? node : undefined;
    };
    let highlighted: HTMLElement | null = null;
    function highlight(node?: HTMLElement | null) {
      if ((node ?? null) === highlighted) return;
      highlighted?.removeAttribute('data-domain-drop-over');
      highlighted = node ?? null;
      if (node) node.dataset.domainDropOver = '';
      setOver(!!node);
    }
    function clear() {
      active.current = null;
      setGhost(null);
      onLift(false);
      highlight();
    }
    function begin(event: Event) {
      const drag = (event as CustomEvent<SongDrag>).detail;
      if (!drag?.source.songId || drag.source.kind !== 'song') return;
      active.current = drag;
      onLift(!!drag.domainEntryKey);
      setGhost(drag);
      highlight(target(drag.x, drag.y));
    }
    function move(event: PointerEvent) {
      if (active.current?.pointer !== event.pointerId) return;
      if (event.cancelable) event.preventDefault();
      setGhost({ ...active.current, x: event.clientX, y: event.clientY });
      highlight(target(event.clientX, event.clientY));
    }
    function end(event: PointerEvent) {
      if (active.current?.pointer !== event.pointerId) return;
      const { source, domainEntryKey } = active.current;
      const accepted = event.type === 'pointerup' && target(event.clientX, event.clientY);
      clear();
      if (source.songId && accepted) {
        const { onDrop, onPlay } = handlers.current;
        if (domainEntryKey) onPlay(domainEntryKey);
        else onDrop(source.songId);
      }
    }
    function key(event: KeyboardEvent) { if (event.key === 'Escape' && active.current) clear(); }
    function touch(event: TouchEvent) { if (active.current && event.cancelable) event.preventDefault(); }
    window.addEventListener('nt:friend-song-source', begin);
    window.addEventListener('blur', clear);
    document.addEventListener('keydown', key, true);
    document.addEventListener('pointermove', move, { passive: false });
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
    document.addEventListener('touchmove', touch, { passive: false });
    return () => {
      clear();
      window.removeEventListener('nt:friend-song-source', begin);
      window.removeEventListener('blur', clear);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', end);
      document.removeEventListener('pointercancel', end);
      document.removeEventListener('touchmove', touch);
    };
  }, [onLift]);

  if (!ghost) return null;
  return createPortal(<div className="friend-song-drag" aria-hidden="true">
    <div className="friend-song-ghost" style={{ left: ghost.x, top: ghost.y }}>
      {ghost.domainEntryKey ? <div className="domain-lift-disc"><Vinyl song={{ id: ghost.source.songId ?? '', name: ghost.source.name, cover: ghost.source.cover ?? null }} /></div> :
        <Cover src={ghost.source.cover} seed={ghost.source.songId ?? ghost.source.name} />}
      <span><b className="t1">{ghost.source.name}</b><small>{ghost.domainEntryKey
        ? (over ? '松开，播放这张唱片' : '拖到唱盘上播放')
        : (over ? '松开，加入域播放列表' : '拖到左侧域播放列表')}</small></span>
    </div>
  </div>, document.body);
}

export function DomainDrawerCue({ open, type }: { open: boolean; type: 'playlist' | 'chat' }) {
  return <Icon n={type === 'chat' ? (open ? 'down' : 'up') : (open ? 'back' : 'forward')} s={15} />;
}
