import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { Song } from '@/lib/types';
import { DatabaseSync } from 'node:sqlite';
import { migrateDomainQueues } from '@/server/domain-queue-storage';
import { DOMAIN_SPRAY_COLORS, DOMAIN_SPRAY_LAYERS } from '@/lib/domain-spray';

let directory: string;
let database: typeof import('@/server/db');
let domains: typeof import('@/server/listening-domains');
let rooms: typeof import('@/server/listening-rooms');
let social: typeof import('@/server/social');
const listener = (userId: number) => ({ userId, sessionId: `domain-user-${userId}` });
const song = (id: string): Song => ({ id, name: '歌 ' + id, artists: [], album: { id: null, name: '' }, cover: null, duration: 120 });

beforeAll(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nestune-domains-'));
  vi.stubEnv('DATA_DIR', directory);
  database = await import('@/server/db');
  domains = await import('@/server/listening-domains');
  rooms = await import('@/server/listening-rooms');
  social = await import('@/server/social');
});

beforeEach(() => {
  database.run('DELETE FROM listening_domains');
  database.run('DELETE FROM sessions');
  database.run('DELETE FROM users');
  const now = Date.now();
  for (const id of [1, 2, 3]) {
    database.run("INSERT INTO users(id,username,status,created_at) VALUES(?,?,'active',?)", id, 'member' + id, now);
    database.run("INSERT INTO sessions(id,kind,user_id,created_at,expires_at,last_seen) VALUES(?,'user',?,?,?,?)", listener(id).sessionId, id, now, now + 600000, now);
  }
  for (const peer of [2, 3]) database.run('INSERT INTO friendships(low_id,high_id,requested_by,accepted) VALUES(1,?,1,1)', peer);
});

afterAll(() => {
  database?.db().close();
  if (directory) fs.rmSync(directory, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

it('isolates two durable domains and keeps membership, conversation and songs after everybody stops listening', () => {
  const first = domains.createDomain(1, '午后');
  const second = domains.createDomain(1, '夜间');
  domains.inviteDomainMember(first, 1, 2);
  expect(domains.listDomains(2)).toMatchObject([{ id: first, invited: true }]);
  expect(() => domains.readDomain(first, 2)).toThrow(/找不到/);
  domains.answerDomainInvite(first, 2, true);
  expect(() => domains.readDomain(second, 2)).toThrow(/找不到/);
  expect(() => domains.joinDomainPlayback(listener(3), first)).toThrow(/找不到/);
  domains.sendDomainMessage(first, 2, '来听这一首', song('101'));
  expect(domains.addDomainSong(first, 2, song('101'))).toBe(true);
  expect(domains.addDomainSong(first, 1, song('101'))).toBe(false);
  expect(domains.readDomain(second, 1).songs).toEqual([]);
  const live = domains.joinDomainPlayback(listener(1), first);
  expect(social.socialState(listener(1)).rooms[0]).toMatchObject({ domain: { id:first, name:'午后' }, playback: {songId:'101',playing:false} });
  expect(domains.readDomain(first, 2).nowPlaying).toMatchObject({ id: '101', playing: false });
  social.controlListening(listener(1), live, '101', true);
  expect(domains.listDomains(2).find(domain => domain.id === first)?.nowPlaying).toMatchObject({ id: '101', playing: true });
  expect(() => rooms.inviteGroupGuest(listener(1), live, 3)).toThrow(/域/);
  expect(domains.joinDomainPlayback(listener(2), first)).toBe(live);
  expect(() => domains.joinDomainPlayback(listener(1), second)).toThrow(/退出/);
  expect(domains.addDomainSong(first, 2, song('102'))).toBe(true);
  expect(social.socialState(listener(1)).rooms[0].queue?.entries.map(entry => entry.song.id)).toEqual(['101','102']);
  social.leaveListening(listener(1), live);
  expect(social.socialState(listener(2)).rooms[0].hostId).toBe(2);
  social.leaveListening(listener(2), live);
  expect(rooms.groupRoom(live)).toBeUndefined();
  expect(domains.readDomain(first, 2)).toMatchObject({ memberIds:[1,2], listeners:0, songs:[{song:{id:'101'}},{song:{id:'102'}}], messages:[{song:{id:'101'}}] });
  expect(domains.joinDomainPlayback(listener(2), first)).not.toBe(live);
  domains.leaveDomain(listener(2), first);
  expect(() => domains.readDomain(first, 2)).toThrow(/找不到/);
  expect(domains.readDomain(first, 1).songs).toHaveLength(2);
});

it('keeps private uploads out of domain queues and lets members remove songs while nobody is listening', () => {
  const domain = domains.createDomain(1, '私密测试域');
  domains.inviteDomainMember(domain, 1, 2);
  domains.answerDomainInvite(domain, 2, true);
  const privateSong = song('upload-' + '1'.repeat(32));
  database.run(`INSERT INTO uploaded_songs(id,owner_id,name,artist,album,lyricist,composer,lyrics,visibility,duration,audio_ext,audio_size,created_at)
    VALUES(?,1,'私人录音','','','','','','private',20,'mp3',20,?)`, privateSong.id, Date.now());
  expect(() => domains.addDomainSong(domain, 1, privateSong)).toThrow(/公开/);
  expect(() => domains.sendDomainMessage(domain, 1, '', privateSong)).toThrow(/公开/);
  domains.addDomainSong(domain, 1, song('101'));
  expect(() => domains.removeDomainSong(domain, 3, '101')).toThrow(/找不到/);
  domains.removeDomainSong(domain, 2, '101');
  expect(domains.readDomain(domain, 2).songs).toHaveLength(0);
});


it('keeps each domain surface private to members and retains the newest valid strokes', () => {
  const domain = domains.createDomain(1, '蓝墙');
  const other = domains.createDomain(1, '空墙');
  const color = DOMAIN_SPRAY_COLORS[0];
  const point = [[200, 300]];
  domains.inviteDomainMember(domain, 1, 2);
  domains.inviteDomainMember(domain, 1, 3);
  expect(domains.sprayDomain(domain, 1, color, point).brush).toBe('wide');
  expect(domains.listDomains(3)[0].spray).toEqual([]);
  expect(() => domains.sprayDomain(domain, 2, color, point)).toThrow(/找不到/);
  domains.answerDomainInvite(domain, 2, true);
  expect(() => domains.sprayDomain(domain, 2, '#ffffff', point)).toThrow(/无效/);
  expect(() => domains.sprayDomain(domain, 2, color, [[-1, 300]])).toThrow(/无效/);
  expect(() => domains.sprayDomain(domain, 2, color, point, 'unknown')).toThrow(/无效/);
  const strokes = Array.from({ length: DOMAIN_SPRAY_LAYERS + 1 }, (_, index) =>
    domains.sprayDomain(domain, 2, color, point, index % 2 ? 'fine' : 'solid'));
  expect(strokes[0].brush).toBe('solid');
  expect(strokes[1].brush).toBe('fine');
  expect(domains.readDomain(domain, 2).spray).toEqual(strokes.slice(1));
  expect(domains.readDomain(other, 1).spray).toEqual([]);
});


it('lets a joined member switch and remove songs and keeps queue edits when the room ends', async () => {
  const { editListeningQueue } = await import('@/server/listening-queue');
  const domain = domains.createDomain(1, '共同播放列表');
  domains.inviteDomainMember(domain, 1, 2);
  domains.answerDomainInvite(domain, 2, true);
  domains.addDomainSong(domain, 1, song('101'));
  domains.addDomainSong(domain, 2, song('102'));
  const room = domains.joinDomainPlayback(listener(1), domain);
  domains.joinDomainPlayback(listener(2), domain);
  const [first, second] = domains.readDomain(domain, 2).songs;
  await expect(editListeningQueue(listener(3), room, { type: 'jump', key: second.key })).rejects.toThrow(/设备/);
  await editListeningQueue(listener(2), room, { type: 'jump', key: second.key });
  expect(social.socialState(listener(1)).rooms[0].playback).toMatchObject({ songId: '102', playing: true });
  await editListeningQueue(listener(2), room, { type: 'prev' });
  expect(domains.readDomain(domain, 1).currentQueueKey).toBe(first.key);
  await expect(editListeningQueue(listener(3), room, { type: 'remove', key: first.key })).rejects.toThrow(/设备/);
  await editListeningQueue(listener(2), room, { type: 'remove', key: first.key });
  expect(domains.readDomain(domain, 2).songs.map(({ key }) => key)).toEqual([second.key]);
  expect(social.socialState(listener(1)).rooms[0].playback).toMatchObject({ songId: '102', playing: true });
  social.leaveListening(listener(1), room);
  social.leaveListening(listener(2), room);
  const reopened = domains.joinDomainPlayback(listener(2), domain);
  expect(reopened).not.toBe(room);
  expect(social.socialState(listener(2)).rooms[0].queue?.entries.map(({ key }) => key)).toEqual([second.key]);
  domains.removeDomainSong(domain, 2, undefined, second.key);
  expect(social.socialState(listener(2)).rooms[0].queue?.entries).toEqual([]);
});

it('gives every domain member the same playback and invitation controls and reserves domain deletion to its owner', async () => {
  const { editListeningQueue } = await import('@/server/listening-queue');
  const domain = domains.createDomain(1, '一起管理');
  domains.inviteDomainMember(domain, 1, 2);
  domains.answerDomainInvite(domain, 2, true);
  database.run('INSERT INTO friendships(low_id,high_id,requested_by,accepted) VALUES(2,3,2,1)');
  domains.inviteDomainMember(domain, 2, 3);
  expect(domains.readDomain(domain, 2).pendingIds).toEqual([3]);
  expect(() => domains.deleteDomain(domain, 2)).toThrow(/域主/);
  expect(() => domains.deleteDomain(domain, 3)).toThrow(/找不到/);

  domains.addDomainSong(domain, 1, song('101'));
  const room = domains.joinDomainPlayback(listener(1), domain);
  domains.joinDomainPlayback(listener(2), domain);
  expect(() => social.controlListening(listener(3), room, '101', true)).toThrow(/设备/);
  social.controlListening(listener(2), room, '101', true);
  await editListeningQueue(listener(2), room, { type: 'seek', position: 10 });
  await editListeningQueue(listener(2), room, { type: 'mode' });
  expect(social.socialState(listener(1)).rooms[0].queue?.mode).toBe('all');
  expect(social.socialState(listener(1)).rooms[0].playback?.position).toBeGreaterThanOrEqual(10);
  social.controlListening(listener(2), room, '101', false);
  expect(social.socialState(listener(1)).rooms[0].playback?.playing).toBe(false);
  await editListeningQueue(listener(2), room, { type: 'clear' });
  expect(domains.readDomain(domain, 1).songs).toEqual([]);

  domains.leaveDomain(listener(1), domain);
  expect(domains.readDomain(domain, 2).ownerId).toBe(2);
  expect(domains.deleteDomain(domain, 2).sort()).toEqual([2, 3]);
  expect(social.socialState(listener(2)).rooms).toHaveLength(0);
  expect(domains.listDomains(3)).toEqual([]);
});

it('migrates the original domain songs and preserves an active room queue order and selection', () => {
  const legacy = new DatabaseSync(':memory:');
  try {
    legacy.exec(`CREATE TABLE listening_domains(id INTEGER PRIMARY KEY);
      CREATE TABLE listening_domain_songs(id INTEGER PRIMARY KEY, domain_id INTEGER, song_id TEXT, song TEXT, added_by INTEGER);
      CREATE TABLE listening_rooms(id INTEGER PRIMARY KEY, domain_id INTEGER, active INTEGER, queue_data TEXT, transport_version INTEGER);
      INSERT INTO listening_domains VALUES(1), (2);`);
    const insert = legacy.prepare('INSERT INTO listening_domain_songs(domain_id,song_id,song,added_by) VALUES(?,?,?,?)');
    insert.run(1, '101', JSON.stringify(song('101')), 7);
    insert.run(1, '102', JSON.stringify(song('102')), 8);
    insert.run(2, '901', JSON.stringify(song('901')), 9);
    const live = { entries: [{ key: '103-live', song: song('103') }, { key: '102-live', song: song('102') }], index: 1, mode: 'all' };
    legacy.prepare('INSERT INTO listening_rooms VALUES(1,1,1,?,7)').run(JSON.stringify(live));
    migrateDomainQueues(legacy);
    const before = legacy.prepare('SELECT queue_data FROM listening_domains WHERE id=1').get()!.queue_data;
    expect(JSON.parse(String(before))).toMatchObject({
      entries: [{ key: '103-live' }, { key: '102-live', addedBy: 8 }, { song: { id: '101' }, addedBy: 7 }],
      index: 1,
      mode: 'all',
    });
    expect(JSON.parse(String(legacy.prepare('SELECT queue_data FROM listening_domains WHERE id=2').get()!.queue_data)).entries[0]).toMatchObject({ song: { id: '901' }, addedBy: 9 });
    expect(legacy.prepare('SELECT queue_data FROM listening_rooms WHERE id=1').get()!.queue_data).toBe(before);
    migrateDomainQueues(legacy);
    expect(legacy.prepare('SELECT queue_data FROM listening_domains WHERE id=1').get()!.queue_data).toBe(before);
  } finally { legacy.close(); }
});
