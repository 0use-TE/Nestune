import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import type { CollectionFavorite } from '@/lib/collection-types';
import { isDeviceSong } from '@/lib/device-music';
import type { Song } from '@/lib/types';
import { Cover } from './Cover';
import { Icon } from './Icon';
import { Loading } from './Loading';

const PAGE_SIZE = 100;
const groups = ['收藏的专辑', '收藏的歌单'] as const;

function collectionPath(item: CollectionFavorite) {
  const id = encodeURIComponent(item.id);
  if (item.kind === 'album') return `/api/albums/${id}`;
  if (item.kind === 'shared') return `/api/shared-playlists/${id}`;
  return `/api/playlists/${id}`;
}

export function CollectedSongPicker({ renderSong }: { renderSong: (song: Song) => ReactNode }) {
  const [items, setItems] = useState<CollectionFavorite[]>();
  const [selected, setSelected] = useState<CollectionFavorite>();
  const [error, setError] = useState('');

  useEffect(() => {
    const request = new AbortController();
    api<{ items: CollectionFavorite[] }>('/api/me/collections', { signal: request.signal }).then(({ items }) => {
      if (!request.signal.aborted) setItems(items);
    }).catch(error => {
      if (!request.signal.aborted) setError(error instanceof Error ? error.message : '读取收藏失败');
    });
    return () => request.abort();
  }, []);

  if (selected) return <CollectionTracks item={selected} renderSong={renderSong} onBack={() => setSelected(undefined)} />;
  if (error) return <p role="alert" className="sub">{error}</p>;
  if (!items) return <Loading inline label="正在读取收藏" />;
  if (!items.length) return <p className="sub">还没有收藏的专辑或歌单</p>;

  return <>{groups.map((group, index) => {
    const groupItems = items.filter(item => (item.kind === 'album') === (index === 0));
    return groupItems.length > 0 && <section key={group} aria-label={group} className="chat-collection-group">
      <h4 className="sub">{group}</h4>
      {groupItems.map(item => <button key={`${item.kind}:${item.id}`} type="button" className="chat-song-row"
        disabled={!item.available} onClick={() => setSelected(item)}>
        <Cover src={item.cover} seed={item.id} />
        <span className="chat-song-text"><b className="t1">{item.name}</b>{item.sub && <small className="t1">{item.sub}</small>}</span>
        <Icon n="forward" s={15} />
      </button>)}
    </section>;
  })}</>;
}

function CollectionTracks({ item, renderSong, onBack }: {
  item: CollectionFavorite; renderSong: (song: Song) => ReactNode; onBack: () => void;
}) {
  const endpoint = collectionPath(item);
  const paginated = item.kind === 'playlist';
  const request = useRef<AbortController | null>(null);
  const [songs, setSongs] = useState<Song[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<{ message: string; offset: number }>();

  const load = useCallback(async (offset: number) => {
    if (request.current) return;
    const next = new AbortController();
    request.current = next;
    setLoading(true);
    setProblem(undefined);
    const path = paginated ? `${endpoint}?limit=${PAGE_SIZE}&offset=${offset}` : endpoint;
    try {
      const result = await api<{ songs: Song[]; playlist?: { trackCount: number } }>(path, { signal: next.signal });
      if (next.signal.aborted) return;
      setSongs(previous => {
        const merged = new Map(previous.map(song => [song.id, song]));
        for (const song of result.songs) if (!isDeviceSong(song.id) && !merged.has(song.id)) merged.set(song.id, song);
        return [...merged.values()];
      });
      setNextOffset(paginated && offset + PAGE_SIZE < (result.playlist?.trackCount ?? 0) ? offset + PAGE_SIZE : null);
    } catch (error) {
      if (!next.signal.aborted) setProblem({ message: error instanceof Error ? error.message : '读取歌曲失败', offset });
    } finally {
      if (request.current === next) {
        request.current = null;
        setLoading(false);
      }
    }
  }, [endpoint, paginated]);

  useEffect(() => {
    void load(0);
    return () => { request.current?.abort(); request.current = null; };
  }, [load]);

  return <>
    <button type="button" className="chat-collection-back" aria-label="返回收藏" onClick={onBack}>
      <Icon n="back" s={17} /><b className="t1">{item.name}</b>
    </button>
    {songs.map(renderSong)}
    {loading && <Loading inline label="正在读取歌曲" />}
    {problem && <p role="status" className="sub">{problem.message} <button type="button" className="link" onClick={() => void load(problem.offset)}>重试</button></p>}
    {!loading && !problem && nextOffset !== null && <button type="button" className="link chat-collection-more" onClick={() => void load(nextOffset)}>加载更多</button>}
    {!songs.length && !loading && !problem && nextOffset === null && <p className="sub">暂无可添加的歌曲</p>}
  </>;
}
