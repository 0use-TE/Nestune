import { migrateDomainQueues } from './domain-queue-storage';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, dir } from './config';

const g = globalThis as unknown as { __nt_db?: DatabaseSync };

const listeningInviteColumns = `
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL,
  host_id INTEGER NOT NULL,
  guest_id INTEGER NOT NULL,
  low_id INTEGER NOT NULL,
  high_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','accepted','cancelled','declined','expired','ended')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  group_invite INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (low_id,high_id) REFERENCES friendships(low_id,high_id) ON DELETE CASCADE
`;

function migrateListeningInvites(db: DatabaseSync) {
  const hasLegacyConstraint = () => db.prepare('PRAGMA index_list(listening_invites)').all().some(index => index.origin === 'u');
  if (!hasLegacyConstraint()) return;
  // Preserve invitation IDs referenced by existing private chat messages.
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    if (hasLegacyConstraint()) db.exec(`
      CREATE TABLE listening_invites_next (${listeningInviteColumns});
      INSERT INTO listening_invites_next(id,room_id,host_id,guest_id,low_id,high_id,status,created_at,updated_at,expires_at)
        SELECT id,room_id,host_id,guest_id,low_id,high_id,status,created_at,updated_at,expires_at FROM listening_invites;
      UPDATE sqlite_sequence SET seq=max(seq,COALESCE((SELECT seq FROM sqlite_sequence WHERE name='listening_invites'),0))
        WHERE name='listening_invites_next';
      DROP TABLE listening_invites;
      ALTER TABLE listening_invites_next RENAME TO listening_invites;
    `);
    if (db.prepare('PRAGMA foreign_key_check(friend_messages)').get()) throw new Error('Invalid invitation references after migration');
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

function open() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  for (const d of ['cache', 'library', 'avatars', 'runtime', 'uploads']) fs.mkdirSync(dir(d), { recursive: true });
  const db = new DatabaseSync(dir('app.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      avatar TEXT NOT NULL DEFAULT '',
      pwd_hash TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      act_hash TEXT NOT NULL DEFAULT '',
      act_expires INTEGER NOT NULL DEFAULT 0,
      max_quality TEXT NOT NULL DEFAULT 'exhigh',
      can_save INTEGER NOT NULL DEFAULT 1,
      is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0,1)),
      created_at INTEGER NOT NULL,
      last_login_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS activation_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code_hash TEXT NOT NULL UNIQUE,
      max_quality TEXT NOT NULL DEFAULT 'exhigh',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER NOT NULL DEFAULT 0,
      used_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      revoked_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      user_id INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      last_seen INTEGER NOT NULL,
      ip TEXT NOT NULL DEFAULT '',
      ua TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS favorites (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      song_id TEXT NOT NULL,
      meta TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, song_id)
    );
    CREATE TABLE IF NOT EXISTS library_card_order (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      card_order TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS collection_favorites (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('album','playlist','shared')),
      target_id TEXT NOT NULL,
      meta TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, kind, target_id)
    );
    CREATE TABLE IF NOT EXISTS history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      song_id TEXT NOT NULL,
      meta TEXT NOT NULL,
      played_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS history_user ON history(user_id, played_at DESC);
    CREATE TABLE IF NOT EXISTS library (
      song_id TEXT PRIMARY KEY,
      meta TEXT NOT NULL,
      file TEXT NOT NULL,
      ext TEXT NOT NULL,
      size INTEGER NOT NULL,
      level TEXT NOT NULL,
      saved_by INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cache (
      key TEXT PRIMARY KEY,
      song_id TEXT NOT NULL,
      level TEXT NOT NULL,
      actual_level TEXT NOT NULL,
      ext TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      last_access INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      hits INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS queue (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS uploaded_songs (
      id TEXT PRIMARY KEY,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      artist TEXT NOT NULL,
      album TEXT NOT NULL,
      lyricist TEXT NOT NULL,
      composer TEXT NOT NULL,
      lyrics TEXT NOT NULL,
      visibility TEXT NOT NULL CHECK(visibility IN ('private','shared','public')),
      duration REAL NOT NULL,
      audio_ext TEXT NOT NULL,
      audio_size INTEGER NOT NULL,
      cover_file TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS uploaded_songs_owner ON uploaded_songs(owner_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS upload_recipients (
      song_id TEXT NOT NULL REFERENCES uploaded_songs(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (song_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS playlists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS playlists_user ON playlists(user_id);
    CREATE TABLE IF NOT EXISTS playlist_songs (
      playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
      song_id TEXT NOT NULL,
      meta TEXT NOT NULL,
      added_at INTEGER NOT NULL,
      PRIMARY KEY (playlist_id, song_id)
    );
    CREATE TABLE IF NOT EXISTS playlist_folders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('album','mine','shared','netease','qq')),
      target_id TEXT NOT NULL,
      meta TEXT NOT NULL,
      added_at INTEGER NOT NULL,
      UNIQUE(playlist_id,kind,target_id)
    );
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS canvas_wall_tiles (
      x INTEGER NOT NULL,
      y INTEGER NOT NULL,
      version TEXT NOT NULL,
      pixels INTEGER NOT NULL,
      mime TEXT NOT NULL,
      image BLOB NOT NULL,
      PRIMARY KEY (x, y)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS music_sources (
      source_id TEXT PRIMARY KEY,
      recording_id TEXT NOT NULL,
      meta TEXT NOT NULL,
      match_key TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL,
      checked_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS music_sources_recording ON music_sources(recording_id);
    CREATE INDEX IF NOT EXISTS music_sources_match ON music_sources(match_key);
    CREATE INDEX IF NOT EXISTS music_sources_isrc ON music_sources(json_extract(meta,'$.isrc'));
    CREATE TABLE IF NOT EXISTS social_presence (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      visible INTEGER NOT NULL DEFAULT 1,
      last_seen INTEGER NOT NULL DEFAULT 0,
      track TEXT,
      activity_last_seen INTEGER NOT NULL DEFAULT 0,
      activity_started_at INTEGER NOT NULL DEFAULT 0,
      activity_total_ms INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS friendships (
      low_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      high_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      requested_by INTEGER NOT NULL,
      accepted INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (low_id, high_id)
    );
    CREATE INDEX IF NOT EXISTS friendships_high ON friendships(high_id);
    CREATE TABLE IF NOT EXISTS friend_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      low_id INTEGER NOT NULL,
      high_id INTEGER NOT NULL,
      sender_id INTEGER NOT NULL,
      text TEXT NOT NULL,
      sent_at INTEGER NOT NULL,
      song TEXT,
      FOREIGN KEY (low_id, high_id) REFERENCES friendships(low_id, high_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS friend_messages_pair ON friend_messages(low_id, high_id, id DESC);
    CREATE TABLE IF NOT EXISTS friend_message_reads (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      peer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      message_id INTEGER NOT NULL,
      PRIMARY KEY (user_id, peer_id)
    );
    CREATE TABLE IF NOT EXISTS listening_rooms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      host_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      guest_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      host_session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
      guest_session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE,
      active INTEGER NOT NULL DEFAULT 0,
      song_id TEXT,
      position REAL NOT NULL DEFAULT 0,
      playing INTEGER NOT NULL DEFAULT 0,
      transport_version INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS listening_room_pair ON listening_rooms(min(host_id, guest_id), max(host_id, guest_id));
    CREATE TABLE IF NOT EXISTS listening_domains (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS listening_domain_members (
      domain_id INTEGER NOT NULL REFERENCES listening_domains(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      joined_at INTEGER NOT NULL,
      PRIMARY KEY (domain_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS listening_domain_members_user ON listening_domain_members(user_id, domain_id);
    CREATE TABLE IF NOT EXISTS listening_domain_invites (
      domain_id INTEGER NOT NULL REFERENCES listening_domains(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (domain_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS listening_domain_invites_user ON listening_domain_invites(user_id, domain_id);
    CREATE TABLE IF NOT EXISTS listening_domain_songs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      domain_id INTEGER NOT NULL REFERENCES listening_domains(id) ON DELETE CASCADE,
      song_id TEXT NOT NULL,
      song TEXT NOT NULL,
      added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      UNIQUE (domain_id, song_id)
    );
    CREATE TABLE IF NOT EXISTS listening_domain_spray (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      domain_id INTEGER NOT NULL REFERENCES listening_domains(id) ON DELETE CASCADE,
      stroke TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS listening_domain_spray_order ON listening_domain_spray(domain_id, id DESC);
    CREATE TABLE IF NOT EXISTS listening_domain_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      domain_id INTEGER NOT NULL REFERENCES listening_domains(id) ON DELETE CASCADE,
      sender_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      text TEXT NOT NULL,
      song TEXT,
      sent_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS listening_domain_messages_history ON listening_domain_messages(domain_id, id DESC);
    CREATE TABLE IF NOT EXISTS listening_room_members (
      room_id INTEGER NOT NULL REFERENCES listening_rooms(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL,
      joined_at INTEGER NOT NULL,
      last_seen INTEGER NOT NULL,
      PRIMARY KEY (room_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS listening_room_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL REFERENCES listening_rooms(id) ON DELETE CASCADE,
      sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      sent_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS listening_room_message_history ON listening_room_messages(room_id, id DESC);
    CREATE TABLE IF NOT EXISTS listening_invites (${listeningInviteColumns});
  `);
  try { migrateListeningInvites(db); }
  catch (error) { db.close(); throw error; }
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='heard_songs'").get()) {
      db.exec(`CREATE TABLE heard_songs (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        song_id TEXT NOT NULL, PRIMARY KEY(user_id, song_id)
      ) WITHOUT ROWID;
      INSERT OR IGNORE INTO heard_songs SELECT user_id, song_id FROM history;
      CREATE TRIGGER history_mark_heard AFTER INSERT ON history BEGIN
        INSERT OR IGNORE INTO heard_songs(user_id,song_id) VALUES(NEW.user_id,NEW.song_id);
      END;`);
    }
    const wallColumns = db.prepare('PRAGMA table_info(canvas_wall_tiles)').all();
    if (wallColumns.some(column => column.name === 'png')) {
      db.exec(`ALTER TABLE canvas_wall_tiles RENAME COLUMN png TO image;
        ALTER TABLE canvas_wall_tiles ADD COLUMN pixels INTEGER NOT NULL DEFAULT 1024;
        ALTER TABLE canvas_wall_tiles ADD COLUMN mime TEXT NOT NULL DEFAULT 'image/png';`);
    }
    const userColumns = db.prepare('PRAGMA table_info(users)').all();
    if (!userColumns.some(column => column.name === 'profile_public')) db.exec('ALTER TABLE users ADD COLUMN profile_public INTEGER NOT NULL DEFAULT 1');
    if (!userColumns.some(column => column.name === 'is_admin')) db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0,1))');
    const presenceColumns = db.prepare('PRAGMA table_info(social_presence)').all();
    for (const field of ['activity_last_seen', 'activity_started_at', 'activity_total_ms']) {
      if (!presenceColumns.some(column => column.name === field)) db.exec(`ALTER TABLE social_presence ADD COLUMN ${field} INTEGER NOT NULL DEFAULT 0`);
    }
    if (!db.prepare('PRAGMA table_info(playlists)').all().some(column => column.name === 'is_public')) db.exec('ALTER TABLE playlists ADD COLUMN is_public INTEGER NOT NULL DEFAULT 0');
    const columns = db.prepare('PRAGMA table_info(listening_rooms)').all();
    if (!columns.some(column => column.name === 'queue_data')) db.exec('ALTER TABLE listening_rooms ADD COLUMN queue_data TEXT');
    if (!columns.some(column => column.name === 'group_room')) db.exec('ALTER TABLE listening_rooms ADD COLUMN group_room INTEGER NOT NULL DEFAULT 0');
    if (!columns.some(column => column.name === 'playback_version')) db.exec('ALTER TABLE listening_rooms ADD COLUMN playback_version INTEGER NOT NULL DEFAULT 0');
    if (!columns.some(column => column.name === 'domain_id')) db.exec('ALTER TABLE listening_rooms ADD COLUMN domain_id INTEGER REFERENCES listening_domains(id) ON DELETE CASCADE');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS listening_live_domain ON listening_rooms(domain_id) WHERE domain_id IS NOT NULL');
    if (!columns.some(column => column.name === 'transport_version')) {
      db.exec('ALTER TABLE listening_rooms ADD COLUMN transport_version INTEGER NOT NULL DEFAULT 0');
    }
    migrateDomainQueues(db);
    if (!columns.some(column => column.name === 'host_session_id')) {
      db.exec('ALTER TABLE listening_rooms ADD COLUMN host_session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE');
      db.exec('ALTER TABLE listening_rooms ADD COLUMN guest_session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE');
      // Rooms from older versions have no record of the inviting or accepting session.
      db.exec('DELETE FROM listening_rooms');
    }
    if (!db.prepare('PRAGMA table_info(friend_messages)').all().some(column => column.name === 'song')) {
      db.exec('ALTER TABLE friend_messages ADD COLUMN song TEXT');
    }
    if (!db.prepare('PRAGMA table_info(friend_messages)').all().some(column => column.name === 'invite_id')) {
      db.exec('ALTER TABLE friend_messages ADD COLUMN invite_id INTEGER REFERENCES listening_invites(id) ON DELETE SET NULL');
    }
    // Preserve existing live invitations when upgrading, without creating duplicate chat cards.
    if (!db.prepare('PRAGMA table_info(listening_invites)').all().some(column => column.name === 'group_invite')) {
      db.exec('ALTER TABLE listening_invites ADD COLUMN group_invite INTEGER NOT NULL DEFAULT 0');
      db.exec('UPDATE listening_invites SET group_invite=1 WHERE room_id IN (SELECT id FROM listening_rooms WHERE group_room=1)');
    }
    db.exec(`CREATE INDEX IF NOT EXISTS listening_invites_room ON listening_invites(room_id);
      CREATE UNIQUE INDEX IF NOT EXISTS listening_invites_legacy_room ON listening_invites(room_id) WHERE group_invite=0;
      CREATE INDEX IF NOT EXISTS listening_invites_guest ON listening_invites(guest_id,status);
      CREATE UNIQUE INDEX IF NOT EXISTS listening_invites_pending ON listening_invites(room_id,guest_id) WHERE status='pending';
      INSERT INTO listening_invites(room_id,host_id,guest_id,low_id,high_id,status,created_at,updated_at,expires_at)
      SELECT r.id,r.host_id,r.guest_id,min(r.host_id,r.guest_id),max(r.host_id,r.guest_id),
        CASE WHEN r.active=1 THEN 'accepted' ELSE 'pending' END,r.updated_at,r.updated_at,r.updated_at+600000
      FROM listening_rooms r WHERE r.group_room=0 AND NOT EXISTS(SELECT 1 FROM listening_invites i WHERE i.room_id=r.id) AND EXISTS(SELECT 1 FROM friendships f
        WHERE f.low_id=min(r.host_id,r.guest_id) AND f.high_id=max(r.host_id,r.guest_id) AND f.accepted=1);
      INSERT INTO friend_messages(low_id,high_id,sender_id,text,sent_at,invite_id)
      SELECT i.low_id,i.high_id,i.host_id,'一起听邀请',i.created_at,i.id FROM listening_invites i
      WHERE NOT EXISTS(SELECT 1 FROM friend_messages m WHERE m.invite_id=i.id);
      CREATE INDEX IF NOT EXISTS friend_messages_invite ON friend_messages(invite_id);`);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  return db;
}

export const db = (): DatabaseSync => (g.__nt_db ??= open());

export const now = () => Date.now();
export const one = <T = Record<string, any>>(sql: string, ...args: any[]) => db().prepare(sql).get(...args) as T | undefined;
export const all = <T = Record<string, any>>(sql: string, ...args: any[]) => db().prepare(sql).all(...args) as T[];
export const run = (sql: string, ...args: any[]) => db().prepare(sql).run(...args);

export const kvGet = (k: string): string | undefined => one<{ value: string }>('SELECT value FROM kv WHERE key=?', k)?.value;
export const kvSet = (k: string, v: string) => { run('INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, v); };

export const SETTING_DEFAULTS = { rateLimitPerMin: 120, maxStreams: 3, cacheLimitGb: 20 };
export type Settings = typeof SETTING_DEFAULTS;
export function settings(): Settings {
  try { return { ...SETTING_DEFAULTS, ...JSON.parse(kvGet('settings') || '{}') }; } catch { return { ...SETTING_DEFAULTS }; }
}
export function saveSettings(patch: Partial<Settings>) {
  const next = { ...settings() };
  for (const k of Object.keys(SETTING_DEFAULTS) as (keyof Settings)[]) {
    const v = patch[k];
    if (v !== undefined) {
      if (!Number.isFinite(Number(v)) || Number(v) < 1 || Number(v) > 100000) throw new Error('设置值无效');
      next[k] = Number(v);
    }
  }
  kvSet('settings', JSON.stringify(next));
  return next;
}
