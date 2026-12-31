import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { seedDemo } from '../src/seed.js';

let server: Server; let base = ''; let token = ''; let token2 = '';
async function call(path: string, opts: { method?: string; body?: unknown; token?: string } = {}) {
  const res = await fetch(`${base}${path}`, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    redirect: 'manual',
  });
  const text = await res.text();
  let data: Record<string, any> = {};
  try { data = JSON.parse(text); } catch { /* csv / gif */ }
  return { status: res.status, data, text, headers: res.headers };
}

before(async () => {
  const db = openDb(':memory:');
  seedDemo(db);
  server = createApp(db).listen(0);
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});
after(() => server.close());

test('health and demo login', async () => {
  const h = await call('/api/health');
  assert.equal(h.data.app, 'nashra');
  const login = await call('/api/auth/login', { method: 'POST', body: { email: 'demo@nashra.app', password: 'demo1234' } });
  assert.equal(login.status, 200);
  token = login.data.token;
  assert.equal(login.data.user.slug, 'qahwa');
  assert.equal(login.data.user.password_hash, undefined);
  const bad = await call('/api/auth/login', { method: 'POST', body: { email: 'demo@nashra.app', password: 'wrong' } });
  assert.equal(bad.status, 401);
});
test('protected routes require auth', async () => {
  assert.equal((await call('/api/dashboard')).status, 401);
  assert.equal((await call('/api/subscribers')).status, 401);
});
test('dashboard reflects seeded subscribers and issues', async () => {
  const d = await call('/api/dashboard', { token });
  assert.equal(d.data.counts.active, 56);
  assert.equal(d.data.counts.pending, 3);
  assert.equal(d.data.counts.unsubscribed, 3);
  assert.equal(d.data.counts.bounced, 2);
  assert.equal(d.data.recentIssues.length, 4);
  assert.ok(d.data.recentIssues[0].stats.openRate > 0);
  assert.ok(d.data.topLinks.length >= 1);
  assert.equal(d.data.growth.length, 30);
});
test('public page lists archive without private data', async () => {
  const d = await call('/api/public/qahwa');
  assert.equal(d.status, 200);
  assert.equal(d.data.publication.name, 'قهوة الصباح');
  assert.equal(d.data.issues.length, 4);
  assert.ok(!JSON.stringify(d.data).includes('@example.com'));
  assert.ok(!JSON.stringify(d.data).includes('unsubscribe_token'));
  const issue = await call(`/api/public/qahwa/issues/${d.data.issues[0].slug}`);
  assert.ok(issue.data.issue.html.includes('<'));
  assert.equal((await call('/api/public/nope')).status, 404);
  assert.equal((await call('/api/public/qahwa/issues/issue-16')).status, 404); // draft stays private
});
test('double opt-in subscribe → confirm → active', async () => {
  const sub = await call('/api/public/qahwa/subscribe', { method: 'POST', body: { email: 'New@Example.com', name: 'قارئ جديد' } });
  assert.equal(sub.status, 201);
  assert.equal(sub.data.status, 'pending');
  assert.ok(sub.data.confirm_url.startsWith('/confirm/'));
  const confirmToken = sub.data.confirm_url.split('/confirm/')[1];
  const conf = await call(`/api/public/confirm/${confirmToken}`, { method: 'POST', body: {} });
  assert.equal(conf.status, 200);
  assert.equal(conf.data.slug, 'qahwa');
  // Token is single-use.
  assert.equal((await call(`/api/public/confirm/${confirmToken}`, { method: 'POST', body: {} })).status, 404);
  const again = await call('/api/public/qahwa/subscribe', { method: 'POST', body: { email: 'new@example.com' } });
  assert.equal(again.data.status, 'active');
  assert.equal((await call('/api/public/qahwa/subscribe', { method: 'POST', body: { email: 'bad' } })).status, 400);
});
test('subscriber CRUD, search and duplicate guard', async () => {
  const add = await call('/api/subscribers', { method: 'POST', token, body: { email: 'manual@example.com', name: 'يدوي', tags: 'تقنية' } });
  assert.equal(add.status, 201);
  assert.equal(add.data.subscriber.status, 'pending'); // double opt-in on
  assert.equal(add.data.subscriber.confirm_token, undefined);
  const dup = await call('/api/subscribers', { method: 'POST', token, body: { email: 'manual@example.com' } });
  assert.equal(dup.status, 409);
  const search = await call('/api/subscribers?q=يدوي', { token });
  assert.equal(search.data.subscribers.length, 1);
  const byTag = await call('/api/subscribers?tag=تقنيه', { token });
  assert.ok(byTag.data.subscribers.length >= 5);
});
test('CSV import dedupes and reports invalid; export has BOM', async () => {
  const imp = await call('/api/subscribers/import', {
    method: 'POST', token,
    body: { csv: 'email,name,tags\nimp1@example.com,مستورد,كتب\nimp1@example.com,مكرر,\nreader1@example.com,موجود,\nbad-row,,\n', confirmed: true },
  });
  assert.equal(imp.data.added, 1);
  assert.equal(imp.data.duplicates, 1);
  assert.equal(imp.data.existing, 1);
  assert.equal(imp.data.invalid.length, 1);
  const exp = await call('/api/subscribers/export.csv', { token });
  const expBytes = new Uint8Array(await (await fetch(`${base}/api/subscribers/export.csv`, { headers: { Authorization: `Bearer ${token}` } })).arrayBuffer());
  assert.deepEqual([...expBytes.slice(0, 3)], [0xEF, 0xBB, 0xBF]);
  assert.ok(exp.text.includes('imp1@example.com'));
});
test('bounce suppression: three soft bounces block the subscriber', async () => {
  const add = await call('/api/subscribers', { method: 'POST', token, body: { email: 'bouncy@example.com', confirmed: true } });
  const id = add.data.subscriber.id;
  assert.equal(add.data.subscriber.status, 'active');
  let r = await call(`/api/subscribers/${id}/action`, { method: 'POST', token, body: { action: 'soft_bounce' } });
  assert.equal(r.data.subscriber.status, 'active');
  r = await call(`/api/subscribers/${id}/action`, { method: 'POST', token, body: { action: 'soft_bounce' } });
  assert.equal(r.data.subscriber.status, 'active');
  r = await call(`/api/subscribers/${id}/action`, { method: 'POST', token, body: { action: 'soft_bounce' } });
  assert.equal(r.data.subscriber.status, 'bounced');
  assert.equal(r.data.suppressed, true);
  // Invalid transition from bounced.
  assert.equal((await call(`/api/subscribers/${id}/action`, { method: 'POST', token, body: { action: 'unsubscribe' } })).status, 409);
});
test('segments preview and membership counts', async () => {
  const list = await call('/api/segments', { token });
  assert.equal(list.data.segments.length, 3);
  assert.ok(list.data.segments[0].active_count > 0);
  const preview = await call('/api/segments/preview', {
    method: 'POST', token, body: { rule: { match: 'all', conditions: [{ type: 'tag', value: 'مؤسس' }] } },
  });
  assert.ok(preview.data.active_count >= 10);
  const created = await call('/api/segments', {
    method: 'POST', token,
    body: { name: 'لم يفتحوا', rule: { match: 'all', conditions: [{ type: 'never_opened', value: '' }, { type: 'status', value: 'active' }] } },
  });
  assert.equal(created.status, 201);
});
test('issue analyze returns readability, subject check and preview', async () => {
  const d = await call('/api/issues/analyze', {
    method: 'POST', token,
    body: { subject: 'اربح الآن!!!', body_md: '## مرحبا\n\nنص قصير سهل. جملة ثانية هنا. [رابط](https://example.com)' },
  });
  assert.ok(d.data.subject.warnings.length >= 1);
  assert.ok(d.data.readability.words > 0);
  assert.ok(d.data.html.includes('<h3>مرحبا</h3>'));
  assert.equal(d.data.links.length, 1);
});
test('issue lifecycle: create, test-send log, schedule, unschedule, send to segment', async () => {
  const created = await call('/api/issues', {
    method: 'POST', token,
    body: { title: 'عدد اختبار', subject: 'موضوع الاختبار', body_md: '## أهلًا\n\nمحتوى [رابط](https://example.com/x)' },
  });
  assert.equal(created.status, 201);
  const id = created.data.issue.id;
  const testSend = await call(`/api/issues/${id}/test-send`, { method: 'POST', token, body: { to: 'me@example.com' } });
  assert.equal(testSend.status, 200);
  const future = new Date(Date.now() + 86400000).toISOString();
  assert.equal((await call(`/api/issues/${id}/schedule`, { method: 'POST', token, body: { scheduled_at: future } })).status, 200);
  assert.equal((await call(`/api/issues/${id}/unschedule`, { method: 'POST', token, body: {} })).status, 200);
  const segs = await call('/api/segments', { token });
  const send = await call(`/api/issues/${id}/send`, { method: 'POST', token, body: { segment_id: segs.data.segments[0].id } });
  assert.equal(send.status, 200);
  assert.ok(send.data.recipients > 0);
  assert.ok(send.data.recipients < 56); // segment, not everyone; suppressed excluded
  // Sent issues cannot be re-sent or edited.
  assert.equal((await call(`/api/issues/${id}/send`, { method: 'POST', token, body: {} })).status, 409);
  assert.equal((await call(`/api/issues/${id}`, { method: 'PUT', token, body: { title: 'x' } })).status, 409);
  const notifs = await call('/api/notifications', { token });
  assert.ok(notifs.data.notifications.some((n: any) => n.message.includes('عدد اختبار')));
});
test('scheduler sends due issues only', async () => {
  const created = await call('/api/issues', { method: 'POST', token, body: { title: 'عدد مستحق', subject: 'مستحق', body_md: 'نص' } });
  const id = created.data.issue.id;
  const past = new Date(Date.now() - 60000).toISOString();
  await call(`/api/issues/${id}/schedule`, { method: 'POST', token, body: { scheduled_at: past } });
  const run = await call('/api/scheduler/run', { method: 'POST', token, body: {} });
  assert.ok(run.data.sent.includes(id));
  const run2 = await call('/api/scheduler/run', { method: 'POST', token, body: {} });
  assert.equal(run2.data.sent.length, 0);
});
test('tracking pixel and click redirect record unique engagement', async () => {
  const campaigns = await call('/api/campaigns', { token });
  assert.ok(campaigns.data.campaigns.length >= 5);
  // Mint tracking links for a send of the test issue via a fresh send.
  const created = await call('/api/issues', { method: 'POST', token, body: { title: 'عدد تتبع', subject: 'تتبع', body_md: '[اضغط](https://example.com/landing)' } });
  const id = created.data.issue.id;
  await call(`/api/issues/${id}/send`, { method: 'POST', token, body: {} });
  const detail = await call(`/api/issues/${id}`, { token });
  assert.equal(detail.data.stats.uniqueOpens, 0);
  // Find a send id through analytics-independent path: sends are sequential; probe tracking endpoint.
  let tracking: any = null;
  for (let sendId = 1; sendId < 2000 && !tracking; sendId++) {
    const r = await call(`/api/sends/${sendId}/tracking`, { token });
    if (r.status === 200 && r.data.issue_id === id && r.data.links.length) tracking = { sendId, ...r.data };
  }
  assert.ok(tracking);
  const openPath = new URL(tracking.open_pixel).pathname;
  const pixel = await call(openPath);
  assert.equal(pixel.status, 200);
  assert.match(pixel.headers.get('content-type') || '', /image\/gif/);
  const clickUrl = new URL(tracking.links[0].tracking_url);
  const click = await call(`${clickUrl.pathname}${clickUrl.search}`);
  assert.equal(click.status, 302);
  assert.equal(click.headers.get('location'), 'https://example.com/landing');
  // Tampered token rejected.
  const bad = await call(`/api/track/click/${tracking.sendId}/tampered?u=${encodeURIComponent('https://example.com/landing')}`);
  assert.equal(bad.status, 400);
  const after = await call(`/api/issues/${id}`, { token });
  assert.ok(after.data.stats.uniqueOpens >= 1);
  assert.ok(after.data.stats.uniqueClicks >= 1);
});
test('unsubscribe token flow suppresses the subscriber', async () => {
  const created = await call('/api/issues', { method: 'POST', token, body: { title: 'عدد إلغاء', subject: 'إلغاء', body_md: 'نص' } });
  await call(`/api/issues/${created.data.issue.id}/send`, { method: 'POST', token, body: {} });
  let unsubUrl = '';
  for (let sendId = 1; sendId < 3000 && !unsubUrl; sendId++) {
    const r = await call(`/api/sends/${sendId}/tracking`, { token });
    if (r.status === 200) unsubUrl = r.data.unsubscribe_url;
  }
  const unsubToken = unsubUrl.split('/unsubscribe/')[1];
  const res = await call(`/api/public/unsubscribe/${unsubToken}`, { method: 'POST', body: {} });
  assert.equal(res.status, 200);
  const again = await call(`/api/public/unsubscribe/${unsubToken}`, { method: 'POST', body: {} });
  assert.equal(again.status, 200);
  assert.equal((await call('/api/public/unsubscribe/nope', { method: 'POST', body: {} })).status, 404);
});
test('analytics and issues CSV report', async () => {
  const a = await call('/api/analytics', { token });
  assert.ok(a.data.issues.length >= 4);
  assert.equal(a.data.growth.length, 60);
  assert.ok(a.data.tags.length >= 3);
  const csv = await call('/api/reports/issues.csv', { token });
  const csvBytes = new Uint8Array(await (await fetch(`${base}/api/reports/issues.csv`, { headers: { Authorization: `Bearer ${token}` } })).arrayBuffer());
  assert.deepEqual([...csvBytes.slice(0, 3)], [0xEF, 0xBB, 0xBF]);
  assert.ok(csv.text.includes('open_rate_%'));
});
test('settings update and slug clash guard', async () => {
  const upd = await call('/api/settings', {
    method: 'PUT', token,
    body: { name: 'قهوة الصباح', slug: 'qahwa', tagline: 'شعار جديد', double_opt_in: true },
  });
  assert.equal(upd.data.user.tagline, 'شعار جديد');
  const reg = await call('/api/auth/register', {
    method: 'POST', body: { name: 'نشرة ثانية', email: 'two@example.com', password: 'password123' },
  });
  assert.equal(reg.status, 201);
  token2 = reg.data.token;
  const clash = await call('/api/settings', { method: 'PUT', token: token2, body: { name: 'نشرة ثانية', slug: 'qahwa' } });
  assert.equal(clash.status, 409);
});
test('publication isolation: second account sees none of the first data', async () => {
  const subs = await call('/api/subscribers', { token: token2 });
  assert.equal(subs.data.subscribers.length, 0);
  const issues = await call('/api/issues', { token: token2 });
  assert.equal(issues.data.issues.length, 0);
  const dash = await call('/api/dashboard', { token: token2 });
  assert.equal(dash.data.total, 0);
  const first = await call('/api/issues', { token });
  const cross = await call(`/api/issues/${first.data.issues[0].id}`, { token: token2 });
  assert.equal(cross.status, 404);
});
test('single opt-in publication activates subscribers immediately', async () => {
  await call('/api/settings', { method: 'PUT', token: token2, body: { name: 'نشرة ثانية', slug: 'second', double_opt_in: false, welcome_message: 'أهلًا!' } });
  const sub = await call('/api/public/second/subscribe', { method: 'POST', body: { email: 'instant@example.com' } });
  assert.equal(sub.data.status, 'active');
  assert.equal(sub.data.message, 'أهلًا!');
});
test('seed is idempotent and fictional-labeled', async () => {
  const db = openDb(':memory:');
  assert.equal(seedDemo(db), true);
  assert.equal(seedDemo(db), false);
  const row = db.prepare('SELECT description FROM users').get() as { description: string };
  assert.ok(row.description.includes('تجريبية'));
});
