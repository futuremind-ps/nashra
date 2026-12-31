import express, { type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import QRCode from 'qrcode';
import type { Db } from './db.js';
import { SECRET, hashPassword, randomToken, requireAuth, signToken, verifyPassword, type AuthedRequest } from './auth.js';
import {
  canTransitionIssue, checkSubject, churnRate, computeStats, excerpt, extractLinks, growthSeries,
  isDue, isSuppressed, isValidEmail, lifecycleTransition, matchesSegment, normalizeArabic,
  normalizeEmail, parseSubscriberCsv, parseTags, readability, renderMarkdown, slugify, toCsv,
  tokenExpired, topLinks, trackingToken, verifyTrackingToken,
  type IssueStatus, type SegmentRule, type SubscriberStatus,
} from './domain.js';

type Row = Record<string, unknown>;
const now = (): string => new Date().toISOString().slice(0, 19).replace('T', ' ');
const str = (v: unknown, max = 500): string => String(v ?? '').trim().slice(0, max);

// Sending is a log-only abstraction in v0.1: every "send" is recorded in
// notifications + send_log. Wire a real provider (SMTP/SES/Resend) behind
// this function; nothing else in the app needs to change.
function logSend(db: Db, pub: number, recipient: string, message: string): void {
  db.prepare('INSERT INTO notifications (publication_id, channel, recipient, message) VALUES (?,\'log\',?,?)')
    .run(pub, recipient, message);
}
function audit(db: Db, pub: number, action: string, detail = ''): void {
  db.prepare('INSERT INTO audit_log (publication_id, action, detail) VALUES (?,?,?)').run(pub, action, detail);
}
function publicUser(r: Row): Row {
  const { password_hash: _ph, ...rest } = r;
  return { ...rest, double_opt_in: Boolean(r.double_opt_in) };
}
function subscriberOut(r: Row): Row {
  const { confirm_token: _ct, unsubscribe_token: _ut, ...rest } = r;
  return { ...rest, tags: JSON.parse(String(r.tags_json || '[]')) as string[] };
}
function issueStats(db: Db, pub: number, issueId: number) {
  const sent = (db.prepare('SELECT COUNT(*) c FROM send_log WHERE publication_id=? AND issue_id=?').get(pub, issueId) as { c: number }).c;
  const opens = db.prepare("SELECT DISTINCT subscriber_id FROM events WHERE publication_id=? AND issue_id=? AND type='open'").all(pub, issueId) as { subscriber_id: number }[];
  const clicks = db.prepare("SELECT DISTINCT subscriber_id FROM events WHERE publication_id=? AND issue_id=? AND type='click'").all(pub, issueId) as { subscriber_id: number }[];
  const unsubs = (db.prepare("SELECT COUNT(*) c FROM events WHERE publication_id=? AND issue_id=? AND type='unsubscribe'").get(pub, issueId) as { c: number }).c;
  const bounces = (db.prepare("SELECT COUNT(*) c FROM events WHERE publication_id=? AND issue_id=? AND type='bounce'").get(pub, issueId) as { c: number }).c;
  return computeStats(sent, opens.map((o) => o.subscriber_id), clicks.map((c) => c.subscriber_id), unsubs, bounces);
}
function segmentMembers(db: Db, pub: number, rule: SegmentRule): Row[] {
  const subs = db.prepare('SELECT * FROM subscribers WHERE publication_id=?').all(pub) as Row[];
  const engagement = new Map<number, { o: number; c: number }>();
  const evs = db.prepare("SELECT subscriber_id, type, COUNT(*) c FROM events WHERE publication_id=? AND type IN ('open','click') GROUP BY subscriber_id, type").all(pub) as Row[];
  for (const e of evs) {
    const cur = engagement.get(Number(e.subscriber_id)) || { o: 0, c: 0 };
    if (e.type === 'open') cur.o = Number(e.c); else cur.c = Number(e.c);
    engagement.set(Number(e.subscriber_id), cur);
  }
  return subs.filter((s) => matchesSegment({
    status: String(s.status), source: String(s.source),
    tags: JSON.parse(String(s.tags_json || '[]')) as string[],
    created_at: String(s.created_at),
    open_count: engagement.get(Number(s.id))?.o || 0,
    click_count: engagement.get(Number(s.id))?.c || 0,
  }, rule));
}
function uniqueSlug(db: Db, table: string, base: string, pub?: number): string {
  let slug = base; let n = 2;
  for (;;) {
    const row = pub === undefined
      ? db.prepare(`SELECT id FROM ${table} WHERE slug=?`).get(slug)
      : db.prepare(`SELECT id FROM ${table} WHERE publication_id=? AND slug=?`).get(pub, slug);
    if (!row) return slug;
    slug = `${base}-${n++}`;
  }
}

export function createApp(db: Db) {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  const auth = requireAuth(db);
  const pub = (req: AuthedRequest): number => req.publicationId as number;

  // Simple in-memory rate limit for public endpoints.
  const hits = new Map<string, { count: number; reset: number }>();
  const rateLimit = (limit: number) => (req: Request, res: Response, next: () => void): void => {
    const key = `${req.ip}:${req.path.split('/').slice(0, 4).join('/')}`;
    const cur = hits.get(key);
    if (!cur || cur.reset < Date.now()) { hits.set(key, { count: 1, reset: Date.now() + 60000 }); next(); return; }
    if (++cur.count > limit) { res.status(429).json({ error: 'طلبات كثيرة — حاول بعد دقيقة' }); return; }
    next();
  };

  app.get('/api/health', (_req, res) => { res.json({ ok: true, app: 'nashra', version: '0.1.0' }); });

  /* ---------- Auth & publication setup ---------- */
  app.post('/api/auth/register', (req, res) => {
    const name = str(req.body?.name, 80); const email = normalizeEmail(str(req.body?.email, 254));
    const password = String(req.body?.password || '');
    if (!name || !isValidEmail(email) || password.length < 8) {
      res.status(400).json({ error: 'اسم النشرة وبريد صحيح وكلمة مرور ٨ أحرف على الأقل' }); return;
    }
    if (db.prepare('SELECT id FROM users WHERE email=?').get(email)) {
      res.status(409).json({ error: 'هذا البريد مسجّل مسبقًا' }); return;
    }
    const slug = uniqueSlug(db, 'users', slugify(str(req.body?.slug, 60) || name));
    const info = db.prepare(`INSERT INTO users (name, owner_name, email, password_hash, slug, tagline, from_name, from_email)
      VALUES (?,?,?,?,?,?,?,?)`).run(name, str(req.body?.owner_name, 80), email, hashPassword(password), slug,
      str(req.body?.tagline, 160), name, email);
    const id = Number(info.lastInsertRowid);
    audit(db, id, 'register', name);
    const user = db.prepare('SELECT * FROM users WHERE id=?').get(id) as Row;
    res.status(201).json({ token: signToken(id), user: publicUser(user) });
  });
  app.post('/api/auth/login', (req, res) => {
    const email = normalizeEmail(str(req.body?.email, 254));
    const user = db.prepare('SELECT * FROM users WHERE email=?').get(email) as Row | undefined;
    if (!user || !verifyPassword(String(req.body?.password || ''), String(user.password_hash))) {
      res.status(401).json({ error: 'البريد أو كلمة المرور غير صحيحة' }); return;
    }
    res.json({ token: signToken(Number(user.id)), user: publicUser(user) });
  });
  app.get('/api/me', auth, (req: AuthedRequest, res) => {
    const user = db.prepare('SELECT * FROM users WHERE id=?').get(pub(req)) as Row;
    res.json({ user: publicUser(user) });
  });
  app.put('/api/settings', auth, (req: AuthedRequest, res) => {
    const b = req.body || {};
    const slugRaw = str(b.slug, 60);
    if (slugRaw) {
      const clash = db.prepare('SELECT id FROM users WHERE slug=? AND id<>?').get(slugify(slugRaw), pub(req));
      if (clash) { res.status(409).json({ error: 'هذا الرابط مستخدم من نشرة أخرى' }); return; }
    }
    db.prepare(`UPDATE users SET name=?, owner_name=?, slug=?, tagline=?, description=?, from_name=?,
      from_email=?, language=?, double_opt_in=?, welcome_message=? WHERE id=?`).run(
      str(b.name, 80) || 'نشرة', str(b.owner_name, 80), slugRaw ? slugify(slugRaw) : String((db.prepare('SELECT slug FROM users WHERE id=?').get(pub(req)) as Row).slug),
      str(b.tagline, 160), str(b.description, 600), str(b.from_name, 80),
      normalizeEmail(str(b.from_email, 254)), str(b.language, 8) || 'ar',
      b.double_opt_in ? 1 : 0, str(b.welcome_message, 400), pub(req));
    audit(db, pub(req), 'settings.update');
    const user = db.prepare('SELECT * FROM users WHERE id=?').get(pub(req)) as Row;
    res.json({ user: publicUser(user) });
  });
  app.get('/api/qr', auth, async (req: AuthedRequest, res) => {
    const user = db.prepare('SELECT slug FROM users WHERE id=?').get(pub(req)) as Row;
    const base = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
    const url = `${base}/read/${user.slug}`;
    res.json({ url, qr: await QRCode.toDataURL(url, { width: 320, margin: 1 }) });
  });

  /* ---------- Dashboard & analytics ---------- */
  app.get('/api/dashboard', auth, (req: AuthedRequest, res) => {
    const p = pub(req);
    const byStatus = db.prepare('SELECT status, COUNT(*) c FROM subscribers WHERE publication_id=? GROUP BY status').all(p) as Row[];
    const counts: Record<string, number> = { pending: 0, active: 0, unsubscribed: 0, bounced: 0, complained: 0 };
    for (const r of byStatus) counts[String(r.status)] = Number(r.c);
    const joined = (db.prepare('SELECT created_at FROM subscribers WHERE publication_id=?').all(p) as Row[]).map((r) => String(r.created_at));
    const left = (db.prepare("SELECT unsubscribed_at FROM subscribers WHERE publication_id=? AND unsubscribed_at<>''").all(p) as Row[]).map((r) => String(r.unsubscribed_at));
    const recent = db.prepare("SELECT * FROM issues WHERE publication_id=? AND status='sent' ORDER BY sent_at DESC LIMIT 5").all(p) as Row[];
    const clickEvents = db.prepare("SELECT url, subscriber_id FROM events WHERE publication_id=? AND type='click'").all(p) as { url: string; subscriber_id: number }[];
    const upcoming = db.prepare("SELECT * FROM issues WHERE publication_id=? AND status='scheduled' ORDER BY scheduled_at LIMIT 5").all(p);
    res.json({
      counts, total: Object.values(counts).reduce((a, b) => a + b, 0),
      growth: growthSeries(joined, left, 30),
      churn30: churnRate(counts.active + left.length, left.filter((d) => Date.now() - Date.parse(d) < 30 * 86400000).length),
      recentIssues: recent.map((i) => ({ ...i, stats: issueStats(db, p, Number(i.id)) })),
      topLinks: topLinks(clickEvents, 8), upcoming,
    });
  });
  app.get('/api/analytics', auth, (req: AuthedRequest, res) => {
    const p = pub(req);
    const issues = db.prepare("SELECT * FROM issues WHERE publication_id=? AND status IN ('sent','archived') ORDER BY sent_at").all(p) as Row[];
    const joined = (db.prepare('SELECT created_at FROM subscribers WHERE publication_id=?').all(p) as Row[]).map((r) => String(r.created_at));
    const left = (db.prepare("SELECT unsubscribed_at FROM subscribers WHERE publication_id=? AND unsubscribed_at<>''").all(p) as Row[]).map((r) => String(r.unsubscribed_at));
    const sources = db.prepare('SELECT source, COUNT(*) c FROM subscribers WHERE publication_id=? GROUP BY source ORDER BY c DESC').all(p);
    const clickEvents = db.prepare("SELECT url, subscriber_id FROM events WHERE publication_id=? AND type='click'").all(p) as { url: string; subscriber_id: number }[];
    const tagCounts = new Map<string, number>();
    for (const r of db.prepare('SELECT tags_json FROM subscribers WHERE publication_id=?').all(p) as Row[]) {
      for (const t of JSON.parse(String(r.tags_json || '[]')) as string[]) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
    }
    res.json({
      issues: issues.map((i) => ({ id: i.id, title: i.title, sent_at: i.sent_at, stats: issueStats(db, p, Number(i.id)) })),
      growth: growthSeries(joined, left, 60), sources,
      topLinks: topLinks(clickEvents, 12),
      tags: [...tagCounts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count),
    });
  });

  /* ---------- Subscribers ---------- */
  app.get('/api/subscribers', auth, (req: AuthedRequest, res) => {
    const p = pub(req);
    const q = normalizeArabic(str(req.query.q, 100));
    const status = str(req.query.status, 20); const tag = str(req.query.tag, 40);
    let rows = db.prepare('SELECT * FROM subscribers WHERE publication_id=? ORDER BY created_at DESC').all(p) as Row[];
    if (status) rows = rows.filter((r) => r.status === status);
    if (tag) rows = rows.filter((r) => (JSON.parse(String(r.tags_json || '[]')) as string[]).some((t) => normalizeArabic(t) === normalizeArabic(tag)));
    if (q) rows = rows.filter((r) => String(r.name_norm).includes(q) || String(r.email_norm).includes(q));
    res.json({ subscribers: rows.map(subscriberOut) });
  });
  app.post('/api/subscribers', auth, (req: AuthedRequest, res) => {
    const p = pub(req);
    const email = normalizeEmail(str(req.body?.email, 254));
    if (!isValidEmail(email)) { res.status(400).json({ error: 'بريد إلكتروني غير صحيح' }); return; }
    if (db.prepare('SELECT id FROM subscribers WHERE publication_id=? AND email_norm=?').get(p, email)) {
      res.status(409).json({ error: 'هذا المشترك موجود مسبقًا' }); return;
    }
    const user = db.prepare('SELECT double_opt_in FROM users WHERE id=?').get(p) as Row;
    const needsConfirm = Boolean(user.double_opt_in) && req.body?.confirmed !== true;
    const info = db.prepare(`INSERT INTO subscribers (publication_id, email, email_norm, name, name_norm, status, source, tags_json, confirm_token, confirm_issued_at, unsubscribe_token, confirmed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(p, email, email, str(req.body?.name, 80), normalizeArabic(str(req.body?.name, 80)),
      needsConfirm ? 'pending' : 'active', str(req.body?.source, 30) || 'manual',
      JSON.stringify(parseTags(req.body?.tags)), needsConfirm ? randomToken() : '', needsConfirm ? now() : '',
      randomToken(), needsConfirm ? '' : now());
    if (needsConfirm) logSend(db, p, email, 'رسالة تأكيد الاشتراك (سجلّ فقط — لم تُرسل فعليًا)');
    audit(db, p, 'subscriber.add', email);
    const row = db.prepare('SELECT * FROM subscribers WHERE id=?').get(Number(info.lastInsertRowid)) as Row;
    res.status(201).json({ subscriber: subscriberOut(row) });
  });
  app.put('/api/subscribers/:id', auth, (req: AuthedRequest, res) => {
    const row = db.prepare('SELECT * FROM subscribers WHERE id=? AND publication_id=?').get(Number(req.params.id), pub(req)) as Row | undefined;
    if (!row) { res.status(404).json({ error: 'المشترك غير موجود' }); return; }
    db.prepare('UPDATE subscribers SET name=?, name_norm=?, tags_json=? WHERE id=?').run(
      str(req.body?.name, 80), normalizeArabic(str(req.body?.name, 80)),
      JSON.stringify(parseTags(req.body?.tags)), Number(req.params.id));
    const updated = db.prepare('SELECT * FROM subscribers WHERE id=?').get(Number(req.params.id)) as Row;
    res.json({ subscriber: subscriberOut(updated) });
  });
  app.delete('/api/subscribers/:id', auth, (req: AuthedRequest, res) => {
    const info = db.prepare('DELETE FROM subscribers WHERE id=? AND publication_id=?').run(Number(req.params.id), pub(req));
    if (!info.changes) { res.status(404).json({ error: 'المشترك غير موجود' }); return; }
    audit(db, pub(req), 'subscriber.delete', String(req.params.id));
    res.json({ ok: true });
  });
  app.post('/api/subscribers/:id/action', auth, (req: AuthedRequest, res) => {
    const p = pub(req);
    const row = db.prepare('SELECT * FROM subscribers WHERE id=? AND publication_id=?').get(Number(req.params.id), p) as Row | undefined;
    if (!row) { res.status(404).json({ error: 'المشترك غير موجود' }); return; }
    const action = str(req.body?.action, 30);
    const eventMap: Record<string, 'unsubscribe' | 'hard_bounce' | 'soft_bounce' | 'complaint' | 'reactivate' | 'confirm'> = {
      unsubscribe: 'unsubscribe', hard_bounce: 'hard_bounce', soft_bounce: 'soft_bounce',
      complaint: 'complaint', reactivate: 'reactivate', confirm: 'confirm',
    };
    const event = eventMap[action];
    if (!event) { res.status(400).json({ error: 'إجراء غير معروف' }); return; }
    const next = lifecycleTransition(String(row.status) as SubscriberStatus, event, Number(row.bounce_count));
    if (!next) { res.status(409).json({ error: `لا يمكن تنفيذ «${action}» من حالة «${row.status}»` }); return; }
    db.prepare(`UPDATE subscribers SET status=?, bounce_count=bounce_count+?, last_bounced_at=?,
      unsubscribed_at=?, confirmed_at=?, confirm_token=?, confirm_issued_at=? WHERE id=?`).run(
      next, event.includes('bounce') ? 1 : 0,
      event.includes('bounce') ? now() : String(row.last_bounced_at),
      event === 'unsubscribe' ? now() : String(row.unsubscribed_at),
      event === 'confirm' ? now() : String(row.confirmed_at),
      event === 'reactivate' ? randomToken() : String(row.confirm_token),
      event === 'reactivate' ? now() : String(row.confirm_issued_at), Number(req.params.id));
    if (event.includes('bounce') || event === 'complaint') {
      db.prepare("INSERT INTO events (publication_id, subscriber_id, type) VALUES (?,?,?)")
        .run(p, Number(req.params.id), event === 'complaint' ? 'complaint' : 'bounce');
    }
    audit(db, p, `subscriber.${action}`, String(row.email));
    const updated = db.prepare('SELECT * FROM subscribers WHERE id=?').get(Number(req.params.id)) as Row;
    res.json({ subscriber: subscriberOut(updated), suppressed: isSuppressed(next) });
  });
  app.post('/api/subscribers/import', auth, (req: AuthedRequest, res) => {
    const p = pub(req);
    const parsed = parseSubscriberCsv(String(req.body?.csv || ''));
    if (!parsed.rows.length && !parsed.invalid.length) { res.status(400).json({ error: 'لا بيانات للاستيراد' }); return; }
    const user = db.prepare('SELECT double_opt_in FROM users WHERE id=?').get(p) as Row;
    const needsConfirm = Boolean(user.double_opt_in) && req.body?.confirmed !== true;
    let added = 0; let existing = 0;
    const ins = db.prepare(`INSERT OR IGNORE INTO subscribers (publication_id, email, email_norm, name, name_norm, status, source, tags_json, confirm_token, confirm_issued_at, unsubscribe_token, confirmed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    db.exec('BEGIN');
    try {
      for (const r of parsed.rows) {
        const info = ins.run(p, r.email, r.email, r.name, normalizeArabic(r.name),
          needsConfirm ? 'pending' : 'active', 'import', JSON.stringify(r.tags),
          needsConfirm ? randomToken() : '', needsConfirm ? now() : '', randomToken(), needsConfirm ? '' : now());
        if (info.changes) added++; else existing++;
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(db, p, 'subscribers.import', `added=${added}`);
    res.json({ added, existing, duplicates: parsed.duplicates, invalid: parsed.invalid });
  });
  app.get('/api/subscribers/export.csv', auth, (req: AuthedRequest, res) => {
    const rows = db.prepare('SELECT * FROM subscribers WHERE publication_id=? ORDER BY created_at').all(pub(req)) as Row[];
    const csv = toCsv([['email', 'name', 'status', 'source', 'tags', 'joined_at'],
      ...rows.map((r) => [r.email, r.name, r.status, r.source, (JSON.parse(String(r.tags_json || '[]')) as string[]).join('|'), r.created_at])]);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="subscribers.csv"');
    res.send(csv);
  });

  /* ---------- Segments ---------- */
  app.get('/api/segments', auth, (req: AuthedRequest, res) => {
    const p = pub(req);
    const rows = db.prepare('SELECT * FROM segments WHERE publication_id=? ORDER BY id').all(p) as Row[];
    res.json({
      segments: rows.map((r) => {
        const rule = JSON.parse(String(r.rule_json)) as SegmentRule;
        const members = segmentMembers(db, p, rule);
        return { ...r, rule, member_count: members.length, active_count: members.filter((m) => m.status === 'active').length };
      }),
    });
  });
  app.post('/api/segments', auth, (req: AuthedRequest, res) => {
    const name = str(req.body?.name, 80);
    if (!name) { res.status(400).json({ error: 'اسم الشريحة مطلوب' }); return; }
    const rule: SegmentRule = {
      match: req.body?.rule?.match === 'any' ? 'any' : 'all',
      conditions: Array.isArray(req.body?.rule?.conditions)
        ? req.body.rule.conditions.slice(0, 10).map((c: Row) => ({ type: str(c.type, 30), value: str(c.value, 80) }))
        : [],
    };
    const info = db.prepare('INSERT INTO segments (publication_id, name, description, rule_json) VALUES (?,?,?,?)')
      .run(pub(req), name, str(req.body?.description, 300), JSON.stringify(rule));
    audit(db, pub(req), 'segment.create', name);
    res.status(201).json({ id: Number(info.lastInsertRowid), member_count: segmentMembers(db, pub(req), rule).length });
  });
  app.delete('/api/segments/:id', auth, (req: AuthedRequest, res) => {
    const info = db.prepare('DELETE FROM segments WHERE id=? AND publication_id=?').run(Number(req.params.id), pub(req));
    if (!info.changes) { res.status(404).json({ error: 'الشريحة غير موجودة' }); return; }
    res.json({ ok: true });
  });
  app.post('/api/segments/preview', auth, (req: AuthedRequest, res) => {
    const rule: SegmentRule = {
      match: req.body?.rule?.match === 'any' ? 'any' : 'all',
      conditions: Array.isArray(req.body?.rule?.conditions)
        ? req.body.rule.conditions.map((c: Row) => ({ type: str(c.type, 30), value: str(c.value, 80) })) : [],
    };
    const members = segmentMembers(db, pub(req), rule);
    res.json({ member_count: members.length, active_count: members.filter((m) => m.status === 'active').length });
  });

  /* ---------- Issues ---------- */
  app.get('/api/issues', auth, (req: AuthedRequest, res) => {
    const p = pub(req);
    const rows = db.prepare('SELECT * FROM issues WHERE publication_id=? ORDER BY created_at DESC').all(p) as Row[];
    res.json({
      issues: rows.map((i) => ({
        ...i, excerpt: excerpt(String(i.body_md)), readability: readability(String(i.body_md)),
        stats: i.status === 'sent' || i.status === 'archived' ? issueStats(db, p, Number(i.id)) : null,
      })),
    });
  });
  app.post('/api/issues/analyze', auth, (req: AuthedRequest, res) => {
    const body = String(req.body?.body_md || '');
    res.json({
      readability: readability(body), subject: checkSubject(str(req.body?.subject, 200)),
      links: extractLinks(body), html: renderMarkdown(body), excerpt: excerpt(body),
    });
  });
  app.post('/api/issues', auth, (req: AuthedRequest, res) => {
    const p = pub(req);
    const title = str(req.body?.title, 160);
    if (!title) { res.status(400).json({ error: 'عنوان العدد مطلوب' }); return; }
    const slug = uniqueSlug(db, 'issues', slugify(str(req.body?.slug, 60) || title), p);
    const info = db.prepare(`INSERT INTO issues (publication_id, title, subject, preheader, body_md, slug, segment_id)
      VALUES (?,?,?,?,?,?,?)`).run(p, title, str(req.body?.subject, 200) || title, str(req.body?.preheader, 160),
      String(req.body?.body_md || '').slice(0, 60000), slug,
      req.body?.segment_id ? Number(req.body.segment_id) : null);
    audit(db, p, 'issue.create', title);
    const row = db.prepare('SELECT * FROM issues WHERE id=?').get(Number(info.lastInsertRowid)) as Row;
    res.status(201).json({ issue: row });
  });
  app.get('/api/issues/:id', auth, (req: AuthedRequest, res) => {
    const row = db.prepare('SELECT * FROM issues WHERE id=? AND publication_id=?').get(Number(req.params.id), pub(req)) as Row | undefined;
    if (!row) { res.status(404).json({ error: 'العدد غير موجود' }); return; }
    res.json({
      issue: row, html: renderMarkdown(String(row.body_md)),
      readability: readability(String(row.body_md)), subject_check: checkSubject(String(row.subject)),
      links: extractLinks(String(row.body_md)), stats: issueStats(db, pub(req), Number(row.id)),
    });
  });
  app.put('/api/issues/:id', auth, (req: AuthedRequest, res) => {
    const row = db.prepare('SELECT * FROM issues WHERE id=? AND publication_id=?').get(Number(req.params.id), pub(req)) as Row | undefined;
    if (!row) { res.status(404).json({ error: 'العدد غير موجود' }); return; }
    if (row.status === 'sent') { res.status(409).json({ error: 'لا يمكن تعديل عدد أُرسل — انسخه كمسودة جديدة' }); return; }
    db.prepare(`UPDATE issues SET title=?, subject=?, preheader=?, body_md=?, segment_id=?, updated_at=? WHERE id=?`).run(
      str(req.body?.title, 160) || String(row.title), str(req.body?.subject, 200), str(req.body?.preheader, 160),
      String(req.body?.body_md ?? row.body_md).slice(0, 60000),
      req.body?.segment_id ? Number(req.body.segment_id) : null, now(), Number(req.params.id));
    const updated = db.prepare('SELECT * FROM issues WHERE id=?').get(Number(req.params.id)) as Row;
    res.json({ issue: updated });
  });
  app.delete('/api/issues/:id', auth, (req: AuthedRequest, res) => {
    const row = db.prepare('SELECT status FROM issues WHERE id=? AND publication_id=?').get(Number(req.params.id), pub(req)) as Row | undefined;
    if (!row) { res.status(404).json({ error: 'العدد غير موجود' }); return; }
    if (row.status === 'sent') { res.status(409).json({ error: 'الأعداد المرسلة تُحفظ في الأرشيف — أرشفها بدل حذفها' }); return; }
    db.prepare('DELETE FROM issues WHERE id=?').run(Number(req.params.id));
    res.json({ ok: true });
  });
  app.post('/api/issues/:id/test-send', auth, (req: AuthedRequest, res) => {
    const row = db.prepare('SELECT * FROM issues WHERE id=? AND publication_id=?').get(Number(req.params.id), pub(req)) as Row | undefined;
    if (!row) { res.status(404).json({ error: 'العدد غير موجود' }); return; }
    const to = normalizeEmail(str(req.body?.to, 254));
    if (!isValidEmail(to)) { res.status(400).json({ error: 'بريد الاختبار غير صحيح' }); return; }
    logSend(db, pub(req), to, `إرسال تجريبي (سجلّ فقط) للعدد «${row.title}» — الموضوع: ${row.subject}`);
    audit(db, pub(req), 'issue.test_send', to);
    res.json({ ok: true, note: 'سُجّل الإرسال التجريبي في السجلّ — الإرسال الفعلي غير مفعّل في v0.1' });
  });

  function sendIssue(p: number, issue: Row, segmentId: number | null): { campaignId: number; recipients: number } {
    let recipients: Row[];
    if (segmentId) {
      const seg = db.prepare('SELECT * FROM segments WHERE id=? AND publication_id=?').get(segmentId, p) as Row | undefined;
      if (!seg) throw Object.assign(new Error('الشريحة غير موجودة'), { status: 404 });
      recipients = segmentMembers(db, p, JSON.parse(String(seg.rule_json)) as SegmentRule)
        .filter((s) => s.status === 'active');
    } else {
      recipients = db.prepare("SELECT * FROM subscribers WHERE publication_id=? AND status='active'").all(p) as Row[];
    }
    recipients = recipients.filter((s) => !isSuppressed(String(s.status)));
    const campaignId = Number(db.prepare(`INSERT INTO campaigns (publication_id, issue_id, segment_id, status, recipient_count, sent_at)
      VALUES (?,?,?,'sent',?,?)`).run(p, Number(issue.id), segmentId, recipients.length, now()).lastInsertRowid);
    const ins = db.prepare(`INSERT OR IGNORE INTO send_log (publication_id, campaign_id, issue_id, subscriber_id, email)
      VALUES (?,?,?,?,?)`);
    db.exec('BEGIN');
    try {
      for (const s of recipients) ins.run(p, campaignId, Number(issue.id), Number(s.id), String(s.email));
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    logSend(db, p, `${recipients.length} مشترك`,
      `أُرسل (سجلّ فقط) العدد «${issue.title}» إلى ${recipients.length} مشتركًا${segmentId ? ' من الشريحة المحددة' : ''}`);
    db.prepare("UPDATE issues SET status='sent', sent_at=?, scheduled_at='', updated_at=? WHERE id=?").run(now(), now(), Number(issue.id));
    audit(db, p, 'issue.send', `${issue.title} → ${recipients.length}`);
    return { campaignId, recipients: recipients.length };
  }

  app.post('/api/issues/:id/schedule', auth, (req: AuthedRequest, res) => {
    const row = db.prepare('SELECT * FROM issues WHERE id=? AND publication_id=?').get(Number(req.params.id), pub(req)) as Row | undefined;
    if (!row) { res.status(404).json({ error: 'العدد غير موجود' }); return; }
    const at = str(req.body?.scheduled_at, 40);
    if (!at || Number.isNaN(Date.parse(at))) { res.status(400).json({ error: 'وقت الجدولة غير صحيح' }); return; }
    if (!canTransitionIssue(String(row.status) as IssueStatus, 'scheduled')) {
      res.status(409).json({ error: `لا يمكن جدولة عدد بحالة «${row.status}»` }); return;
    }
    db.prepare("UPDATE issues SET status='scheduled', scheduled_at=?, segment_id=?, updated_at=? WHERE id=?")
      .run(at.replace('T', ' '), req.body?.segment_id ? Number(req.body.segment_id) : (row.segment_id ? Number(row.segment_id) : null), now(), Number(req.params.id));
    audit(db, pub(req), 'issue.schedule', at);
    res.json({ ok: true, scheduled_at: at });
  });
  app.post('/api/issues/:id/unschedule', auth, (req: AuthedRequest, res) => {
    const row = db.prepare('SELECT * FROM issues WHERE id=? AND publication_id=?').get(Number(req.params.id), pub(req)) as Row | undefined;
    if (!row) { res.status(404).json({ error: 'العدد غير موجود' }); return; }
    if (!canTransitionIssue(String(row.status) as IssueStatus, 'draft')) {
      res.status(409).json({ error: 'هذا العدد ليس مجدولًا' }); return;
    }
    db.prepare("UPDATE issues SET status='draft', scheduled_at='', updated_at=? WHERE id=?").run(now(), Number(req.params.id));
    res.json({ ok: true });
  });
  app.post('/api/issues/:id/send', auth, (req: AuthedRequest, res) => {
    const p = pub(req);
    const row = db.prepare('SELECT * FROM issues WHERE id=? AND publication_id=?').get(Number(req.params.id), p) as Row | undefined;
    if (!row) { res.status(404).json({ error: 'العدد غير موجود' }); return; }
    if (!canTransitionIssue(String(row.status) as IssueStatus, 'sending')) {
      res.status(409).json({ error: `لا يمكن إرسال عدد بحالة «${row.status}»` }); return;
    }
    const segmentId = req.body?.segment_id ? Number(req.body.segment_id)
      : (row.segment_id ? Number(row.segment_id) : null);
    try {
      const out = sendIssue(p, row, segmentId);
      res.json({ ok: true, ...out, note: 'سُجّل الإرسال في السجلّ — لا بريد فعلي في v0.1' });
    } catch (e) {
      const err = e as Error & { status?: number };
      res.status(err.status || 500).json({ error: err.message });
    }
  });
  app.post('/api/issues/:id/archive', auth, (req: AuthedRequest, res) => {
    const row = db.prepare('SELECT * FROM issues WHERE id=? AND publication_id=?').get(Number(req.params.id), pub(req)) as Row | undefined;
    if (!row) { res.status(404).json({ error: 'العدد غير موجود' }); return; }
    if (!canTransitionIssue(String(row.status) as IssueStatus, 'archived')) {
      res.status(409).json({ error: 'لا يمكن أرشفة هذا العدد الآن' }); return;
    }
    db.prepare("UPDATE issues SET status='archived', updated_at=? WHERE id=?").run(now(), Number(req.params.id));
    res.json({ ok: true });
  });
  // Process due scheduled issues (called by UI poll / cron in real deployments).
  app.post('/api/scheduler/run', auth, (req: AuthedRequest, res) => {
    const p = pub(req);
    const due = (db.prepare("SELECT * FROM issues WHERE publication_id=? AND status='scheduled'").all(p) as Row[])
      .filter((i) => isDue(String(i.scheduled_at)));
    const sent: number[] = [];
    for (const issue of due) {
      sendIssue(p, issue, issue.segment_id ? Number(issue.segment_id) : null);
      sent.push(Number(issue.id));
    }
    res.json({ sent });
  });

  app.get('/api/campaigns', auth, (req: AuthedRequest, res) => {
    const p = pub(req);
    const rows = db.prepare(`SELECT c.*, i.title AS issue_title, s.name AS segment_name FROM campaigns c
      JOIN issues i ON i.id=c.issue_id LEFT JOIN segments s ON s.id=c.segment_id
      WHERE c.publication_id=? ORDER BY c.created_at DESC`).all(p) as Row[];
    res.json({ campaigns: rows.map((c) => ({ ...c, stats: issueStats(db, p, Number(c.issue_id)) })) });
  });
  app.get('/api/notifications', auth, (req: AuthedRequest, res) => {
    res.json({ notifications: db.prepare('SELECT * FROM notifications WHERE publication_id=? ORDER BY id DESC LIMIT 100').all(pub(req)) });
  });
  app.get('/api/audit', auth, (req: AuthedRequest, res) => {
    res.json({ audit: db.prepare('SELECT * FROM audit_log WHERE publication_id=? ORDER BY id DESC LIMIT 100').all(pub(req)) });
  });
  app.get('/api/reports/issues.csv', auth, (req: AuthedRequest, res) => {
    const p = pub(req);
    const rows = db.prepare("SELECT * FROM issues WHERE publication_id=? AND status IN ('sent','archived') ORDER BY sent_at").all(p) as Row[];
    const csv = toCsv([['title', 'subject', 'sent_at', 'recipients', 'unique_opens', 'open_rate_%', 'unique_clicks', 'click_rate_%', 'unsubscribes', 'bounces'],
      ...rows.map((i) => {
        const s = issueStats(db, p, Number(i.id));
        return [i.title, i.subject, i.sent_at, s.sent, s.uniqueOpens, s.openRate, s.uniqueClicks, s.clickRate, s.unsubscribes, s.bounces];
      })]);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="issues-report.csv"');
    res.send(csv);
  });

  /* ---------- Public page, subscribe / confirm / unsubscribe ---------- */
  const findPub = (slug: string): Row | undefined =>
    db.prepare('SELECT * FROM users WHERE slug=?').get(slug) as Row | undefined;

  app.get('/api/public/:slug', rateLimit(120), (req, res) => {
    const user = findPub(req.params.slug);
    if (!user) { res.status(404).json({ error: 'النشرة غير موجودة' }); return; }
    const issues = db.prepare(`SELECT id, title, subject, preheader, body_md, slug, sent_at FROM issues
      WHERE publication_id=? AND status='sent' ORDER BY sent_at DESC`).all(Number(user.id)) as Row[];
    const active = (db.prepare("SELECT COUNT(*) c FROM subscribers WHERE publication_id=? AND status='active'").get(Number(user.id)) as { c: number }).c;
    res.json({
      publication: {
        name: user.name, slug: user.slug, tagline: user.tagline, description: user.description,
        owner_name: user.owner_name, double_opt_in: Boolean(user.double_opt_in), subscribers: active,
      },
      issues: issues.map((i) => ({
        id: i.id, title: i.title, subject: i.subject, slug: i.slug, sent_at: i.sent_at,
        excerpt: excerpt(String(i.body_md)), reading: readability(String(i.body_md)),
      })),
    });
  });
  app.get('/api/public/:slug/issues/:issueSlug', rateLimit(120), (req, res) => {
    const user = findPub(req.params.slug);
    if (!user) { res.status(404).json({ error: 'النشرة غير موجودة' }); return; }
    const issue = db.prepare("SELECT * FROM issues WHERE publication_id=? AND slug=? AND status='sent'")
      .get(Number(user.id), req.params.issueSlug) as Row | undefined;
    if (!issue) { res.status(404).json({ error: 'العدد غير موجود' }); return; }
    res.json({
      publication: { name: user.name, slug: user.slug, tagline: user.tagline },
      issue: {
        title: issue.title, subject: issue.subject, slug: issue.slug, sent_at: issue.sent_at,
        html: renderMarkdown(String(issue.body_md)), reading: readability(String(issue.body_md)),
      },
    });
  });
  app.post('/api/public/:slug/subscribe', rateLimit(20), (req, res) => {
    const user = findPub(req.params.slug);
    if (!user) { res.status(404).json({ error: 'النشرة غير موجودة' }); return; }
    const email = normalizeEmail(str(req.body?.email, 254));
    if (!isValidEmail(email)) { res.status(400).json({ error: 'بريد إلكتروني غير صحيح' }); return; }
    const p = Number(user.id);
    const existing = db.prepare('SELECT * FROM subscribers WHERE publication_id=? AND email_norm=?').get(p, email) as Row | undefined;
    const doubleOptIn = Boolean(user.double_opt_in);
    if (existing) {
      if (existing.status === 'active') { res.json({ ok: true, status: 'active', message: 'أنت مشترك أصلًا — أهلًا بعودتك!' }); return; }
      if (existing.status === 'complained') { res.status(409).json({ error: 'هذا البريد محظور بعد شكوى سابقة' }); return; }
      const next = existing.status === 'pending' ? 'pending'
        : lifecycleTransition(String(existing.status) as SubscriberStatus, 'reactivate');
      if (!next) { res.status(409).json({ error: 'تعذّر إعادة الاشتراك بهذا البريد' }); return; }
      const token = randomToken();
      db.prepare(`UPDATE subscribers SET status=?, confirm_token=?, confirm_issued_at=?, name=?,
        tags_json=? WHERE id=?`).run(doubleOptIn ? 'pending' : 'active', doubleOptIn ? token : '', now(),
        str(req.body?.name, 80) || String(existing.name),
        JSON.stringify(parseTags(req.body?.tags).length ? parseTags(req.body?.tags) : JSON.parse(String(existing.tags_json || '[]'))),
        Number(existing.id));
      if (doubleOptIn) logSend(db, p, email, 'رسالة تأكيد الاشتراك (سجلّ فقط)');
      res.json({
        ok: true, status: doubleOptIn ? 'pending' : 'active',
        message: doubleOptIn ? 'أرسلنا رابط التأكيد (في v0.1 يظهر الرابط هنا لأن الإرسال سجلّ فقط)' : String(user.welcome_message || 'أهلًا بك!'),
        confirm_url: doubleOptIn ? `/confirm/${token}` : undefined,
      });
      return;
    }
    const token = randomToken();
    db.prepare(`INSERT INTO subscribers (publication_id, email, email_norm, name, name_norm, status, source, tags_json, confirm_token, confirm_issued_at, unsubscribe_token, confirmed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(p, email, email, str(req.body?.name, 80), normalizeArabic(str(req.body?.name, 80)),
      doubleOptIn ? 'pending' : 'active', 'public_page', JSON.stringify(parseTags(req.body?.tags)),
      doubleOptIn ? token : '', doubleOptIn ? now() : '', randomToken(), doubleOptIn ? '' : now());
    if (doubleOptIn) logSend(db, p, email, 'رسالة تأكيد الاشتراك (سجلّ فقط)');
    audit(db, p, 'subscriber.public_subscribe', email);
    res.status(201).json({
      ok: true, status: doubleOptIn ? 'pending' : 'active',
      message: doubleOptIn ? 'أرسلنا رابط التأكيد (في v0.1 يظهر الرابط هنا لأن الإرسال سجلّ فقط)' : String(user.welcome_message || 'أهلًا بك!'),
      confirm_url: doubleOptIn ? `/confirm/${token}` : undefined,
    });
  });
  app.post('/api/public/confirm/:token', rateLimit(30), (req, res) => {
    const row = db.prepare("SELECT * FROM subscribers WHERE confirm_token=? AND confirm_token<>''").get(req.params.token) as Row | undefined;
    if (!row || row.status !== 'pending') { res.status(404).json({ error: 'رابط التأكيد غير صالح أو استُخدم' }); return; }
    if (tokenExpired(String(row.confirm_issued_at), 7)) { res.status(410).json({ error: 'انتهت صلاحية رابط التأكيد — اشترك من جديد' }); return; }
    db.prepare("UPDATE subscribers SET status='active', confirmed_at=?, confirm_token='' WHERE id=?").run(now(), Number(row.id));
    const user = db.prepare('SELECT name, slug, welcome_message FROM users WHERE id=?').get(Number(row.publication_id)) as Row;
    audit(db, Number(row.publication_id), 'subscriber.confirm', String(row.email));
    res.json({ ok: true, publication: user.name, slug: user.slug, message: String(user.welcome_message || 'تم تأكيد اشتراكك — أهلًا بك!') });
  });
  app.post('/api/public/unsubscribe/:token', rateLimit(30), (req, res) => {
    const row = db.prepare("SELECT * FROM subscribers WHERE unsubscribe_token=? AND unsubscribe_token<>''").get(req.params.token) as Row | undefined;
    if (!row) { res.status(404).json({ error: 'رابط إلغاء الاشتراك غير صالح' }); return; }
    if (row.status === 'unsubscribed') { res.json({ ok: true, message: 'اشتراكك ملغي أصلًا' }); return; }
    const next = lifecycleTransition(String(row.status) as SubscriberStatus, 'unsubscribe');
    if (!next) { res.status(409).json({ error: 'تعذّر إلغاء الاشتراك' }); return; }
    db.prepare("UPDATE subscribers SET status='unsubscribed', unsubscribed_at=? WHERE id=?").run(now(), Number(row.id));
    db.prepare("INSERT INTO events (publication_id, subscriber_id, type) VALUES (?,?,'unsubscribe')")
      .run(Number(row.publication_id), Number(row.id));
    audit(db, Number(row.publication_id), 'subscriber.unsubscribe', String(row.email));
    res.json({ ok: true, message: 'أُلغي اشتراكك — لن تصلك رسائل أخرى. نأسف لرحيلك!' });
  });

  /* ---------- Tracking (open pixel + click redirect) ---------- */
  const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  app.get('/api/track/open/:sendId/:token', (req, res) => {
    const sendId = Number(req.params.sendId);
    const send = db.prepare('SELECT * FROM send_log WHERE id=?').get(sendId) as Row | undefined;
    if (send && verifyTrackingToken(SECRET, sendId, '', req.params.token)) {
      db.prepare('UPDATE send_log SET open_count=open_count+1, first_opened_at=CASE WHEN first_opened_at=\'\' THEN ? ELSE first_opened_at END WHERE id=?')
        .run(now(), sendId);
      db.prepare("INSERT INTO events (publication_id, issue_id, campaign_id, send_id, subscriber_id, type) VALUES (?,?,?,?,?,'open')")
        .run(Number(send.publication_id), Number(send.issue_id), Number(send.campaign_id), sendId, Number(send.subscriber_id));
    }
    res.setHeader('Content-Type', 'image/gif');
    res.setHeader('Cache-Control', 'no-store');
    res.send(GIF);
  });
  app.get('/api/track/click/:sendId/:token', (req, res) => {
    const sendId = Number(req.params.sendId);
    const url = String(req.query.u || '');
    const send = db.prepare('SELECT * FROM send_log WHERE id=?').get(sendId) as Row | undefined;
    if (!send || !/^https?:\/\//.test(url) || !verifyTrackingToken(SECRET, sendId, url, req.params.token)) {
      res.status(400).json({ error: 'رابط تتبع غير صالح' }); return;
    }
    db.prepare('UPDATE send_log SET click_count=click_count+1, first_clicked_at=CASE WHEN first_clicked_at=\'\' THEN ? ELSE first_clicked_at END WHERE id=?')
      .run(now(), sendId);
    db.prepare("INSERT INTO events (publication_id, issue_id, campaign_id, send_id, subscriber_id, type, url) VALUES (?,?,?,?,?,'click',?)")
      .run(Number(send.publication_id), Number(send.issue_id), Number(send.campaign_id), sendId, Number(send.subscriber_id), url);
    res.redirect(302, url);
  });
  // Helper for UIs/tests to mint tracking links for a send row.
  app.get('/api/sends/:id/tracking', auth, (req: AuthedRequest, res) => {
    const send = db.prepare('SELECT * FROM send_log WHERE id=? AND publication_id=?').get(Number(req.params.id), pub(req)) as Row | undefined;
    if (!send) { res.status(404).json({ error: 'سجل الإرسال غير موجود' }); return; }
    const issue = db.prepare('SELECT body_md FROM issues WHERE id=?').get(Number(send.issue_id)) as Row;
    const base = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
    res.json({
      send_id: send.id, issue_id: send.issue_id, subscriber_id: send.subscriber_id,
      open_pixel: `${base}/api/track/open/${send.id}/${trackingToken(SECRET, Number(send.id))}`,
      links: extractLinks(String(issue.body_md)).map((l) => ({
        ...l,
        tracking_url: `${base}/api/track/click/${send.id}/${trackingToken(SECRET, Number(send.id), l.url)}?u=${encodeURIComponent(l.url)}`,
      })),
      unsubscribe_url: `${base}/unsubscribe/${(db.prepare('SELECT unsubscribe_token FROM subscribers WHERE id=?').get(Number(send.subscriber_id)) as Row).unsubscribe_token}`,
    });
  });

  // SPA fallback for production build.
  const clientDir = join(process.cwd(), 'dist-client');
  if (existsSync(clientDir)) {
    app.use(express.static(clientDir));
    app.get(/^\/(?!api\/).*/, (_req, res) => { res.sendFile(join(clientDir, 'index.html')); });
  }
  return app;
}
