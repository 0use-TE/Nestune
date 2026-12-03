import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { SharedQueue } from '@/lib/shared-queue';
import type { Song } from '@/lib/types';

export const DOMAIN_QUEUE_LIMIT = 500;

export function migrateDomainQueues(db: DatabaseSync) {
  if (!db.prepare('PRAGMA table_info(listening_domains)').all().some(column => column.name === 'queue_data')) {
    db.exec('ALTER TABLE listening_domains ADD COLUMN queue_data TEXT');
    const legacySongs = db.prepare('SELECT song_id,song,added_by FROM listening_domain_songs WHERE domain_id=? ORDER BY id');
    const readLive = db.prepare('SELECT id,queue_data FROM listening_rooms WHERE domain_id=? AND active=1');
    const updateDomain = db.prepare('UPDATE listening_domains SET queue_data=? WHERE id=?');
    const updateLive = db.prepare('UPDATE listening_rooms SET queue_data=?,transport_version=transport_version+1 WHERE id=?');
    for (const { id } of db.prepare('SELECT id FROM listening_domains').all()) {
      const legacy = legacySongs.all(id) as { song_id: string; song: string; added_by: number | null }[];
      const live = readLive.get(id);
      const queue: SharedQueue = live?.queue_data ? JSON.parse(String(live.queue_data)) : { entries: [], index: -1, mode: 'off' };
      const authors = new Map(legacy.map(row => [row.song_id, row.added_by]));
      const existing = new Set(queue.entries.map(entry => entry.song.id));
      queue.entries = queue.entries.map(entry => ({ ...entry, addedBy: authors.get(entry.song.id) ?? null }));
      for (const row of legacy) {
        if (!existing.has(row.song_id)) queue.entries.push({ key: randomUUID(), song: JSON.parse(row.song) as Song, addedBy: row.added_by });
      }
      const snapshot = JSON.stringify(queue);
      updateDomain.run(snapshot, id);
      if (live) updateLive.run(snapshot, live.id);
    }
  }
  db.exec(`CREATE TRIGGER IF NOT EXISTS listening_domain_queue_update AFTER UPDATE OF queue_data ON listening_rooms
    WHEN NEW.domain_id IS NOT NULL AND NEW.queue_data IS NOT NULL BEGIN
      UPDATE listening_domains SET queue_data=NEW.queue_data WHERE id=NEW.domain_id;
    END;`);
}
