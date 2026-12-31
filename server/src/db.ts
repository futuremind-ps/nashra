import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Db = DatabaseSync;

// users = publications (one publication per account in v0.1).
// Every tenant table carries publication_id and every query is scoped by it.
const MIGRATIONS: string[] = [`
CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, owner_name TEXT DEFAULT '',
 email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, slug TEXT UNIQUE NOT NULL,
 tagline TEXT DEFAULT '', description TEXT DEFAULT '', from_name TEXT DEFAULT '',
 from_email TEXT DEFAULT '', language TEXT DEFAULT 'ar', double_opt_in INTEGER DEFAULT 1,
 welcome_message TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE subscribers (id INTEGER PRIMARY KEY, publication_id INTEGER NOT NULL REFERENCES users(id),
 email TEXT NOT NULL, email_norm TEXT NOT NULL, name TEXT DEFAULT '', name_norm TEXT DEFAULT '',
 status TEXT DEFAULT 'pending', source TEXT DEFAULT 'manual', tags_json TEXT DEFAULT '[]',
 confirm_token TEXT DEFAULT '', confirm_issued_at TEXT DEFAULT '', unsubscribe_token TEXT DEFAULT '',
 confirmed_at TEXT DEFAULT '', unsubscribed_at TEXT DEFAULT '', bounce_count INTEGER DEFAULT 0,
 last_bounced_at TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(publication_id, email_norm));
CREATE TABLE segments (id INTEGER PRIMARY KEY, publication_id INTEGER NOT NULL REFERENCES users(id),
 name TEXT NOT NULL, description TEXT DEFAULT '', rule_json TEXT DEFAULT '{"match":"all","conditions":[]}',
 created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE issues (id INTEGER PRIMARY KEY, publication_id INTEGER NOT NULL REFERENCES users(id),
 title TEXT NOT NULL, subject TEXT DEFAULT '', preheader TEXT DEFAULT '', body_md TEXT DEFAULT '',
 slug TEXT NOT NULL, status TEXT DEFAULT 'draft', segment_id INTEGER,
 scheduled_at TEXT DEFAULT '', sent_at TEXT DEFAULT '',
 created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(publication_id, slug));
CREATE TABLE campaigns (id INTEGER PRIMARY KEY, publication_id INTEGER NOT NULL REFERENCES users(id),
 issue_id INTEGER NOT NULL REFERENCES issues(id), segment_id INTEGER,
 status TEXT DEFAULT 'queued', recipient_count INTEGER DEFAULT 0,
 scheduled_at TEXT DEFAULT '', sent_at TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE send_log (id INTEGER PRIMARY KEY, publication_id INTEGER NOT NULL,
 campaign_id INTEGER NOT NULL REFERENCES campaigns(id), issue_id INTEGER NOT NULL,
 subscriber_id INTEGER NOT NULL, email TEXT NOT NULL, status TEXT DEFAULT 'logged',
 open_count INTEGER DEFAULT 0, click_count INTEGER DEFAULT 0,
 first_opened_at TEXT DEFAULT '', first_clicked_at TEXT DEFAULT '',
 created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(campaign_id, subscriber_id));
CREATE TABLE events (id INTEGER PRIMARY KEY, publication_id INTEGER NOT NULL,
 issue_id INTEGER DEFAULT 0, campaign_id INTEGER DEFAULT 0, send_id INTEGER DEFAULT 0,
 subscriber_id INTEGER DEFAULT 0, type TEXT NOT NULL, url TEXT DEFAULT '',
 created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE notifications (id INTEGER PRIMARY KEY, publication_id INTEGER NOT NULL,
 channel TEXT DEFAULT 'log', recipient TEXT DEFAULT '', message TEXT NOT NULL,
 created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE audit_log (id INTEGER PRIMARY KEY, publication_id INTEGER NOT NULL,
 action TEXT NOT NULL, detail TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX idx_subs_pub ON subscribers(publication_id, status);
CREATE INDEX idx_subs_email ON subscribers(publication_id, email_norm);
CREATE INDEX idx_segments_pub ON segments(publication_id);
CREATE INDEX idx_issues_pub ON issues(publication_id, status);
CREATE INDEX idx_campaigns_pub ON campaigns(publication_id);
CREATE INDEX idx_send_issue ON send_log(publication_id, issue_id);
CREATE INDEX idx_events_issue ON events(publication_id, issue_id, type);
`];

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  let v = row.user_version;
  while (v < MIGRATIONS.length) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      v++;
      db.exec(`PRAGMA user_version=${v}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return db;
}
