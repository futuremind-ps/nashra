import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canTransitionIssue, checkSubject, churnRate, computeStats, excerpt, extractLinks, growthSeries,
  isDue, isSuppressed, isValidEmail, lifecycleTransition, matchesSegment, normalizeArabic,
  normalizeEmail, parseSubscriberCsv, parseTags, readability, renderMarkdown, shouldSuppress,
  slugify, stripMarkdown, toCsv, tokenExpired, topLinks, trackingToken, verifyTrackingToken,
} from '../src/domain.js';

test('normalizeArabic folds hamza, ta marbuta, diacritics and Arabic digits', () => {
  assert.equal(normalizeArabic('الإشْتِراكُ في النَّشْرَة ٣'), 'الاشتراك في النشره 3');
  assert.equal(normalizeArabic('موسى'), 'موسي');
});
test('email validation and normalization', () => {
  assert.equal(normalizeEmail('  Sara@Example.COM '), 'sara@example.com');
  assert.ok(isValidEmail('a@b.co'));
  assert.ok(!isValidEmail('a@b'));
  assert.ok(!isValidEmail('a b@c.com'));
  assert.ok(!isValidEmail(''));
});
test('slugify keeps Arabic and latin', () => {
  assert.equal(slugify('قهوة الصباح!'), 'قهوه-الصباح');
  assert.equal(slugify('My Newsletter 2026'), 'my-newsletter-2026');
  assert.equal(slugify('!!!'), 'nashra');
});
test('double opt-in lifecycle: pending confirms to active', () => {
  assert.equal(lifecycleTransition('pending', 'confirm'), 'active');
  assert.equal(lifecycleTransition('active', 'confirm'), null);
});
test('unsubscribe allowed from active and pending only', () => {
  assert.equal(lifecycleTransition('active', 'unsubscribe'), 'unsubscribed');
  assert.equal(lifecycleTransition('pending', 'unsubscribe'), 'unsubscribed');
  assert.equal(lifecycleTransition('bounced', 'unsubscribe'), null);
});
test('hard bounce and complaint suppress immediately', () => {
  assert.equal(lifecycleTransition('active', 'hard_bounce'), 'bounced');
  assert.equal(lifecycleTransition('active', 'complaint'), 'complained');
  assert.ok(shouldSuppress('hard'));
  assert.ok(shouldSuppress('complaint'));
});
test('soft bounces suppress only at three', () => {
  assert.equal(lifecycleTransition('active', 'soft_bounce', 0), 'active');
  assert.equal(lifecycleTransition('active', 'soft_bounce', 1), 'active');
  assert.equal(lifecycleTransition('active', 'soft_bounce', 2), 'bounced');
  assert.ok(!shouldSuppress('soft', 2));
  assert.ok(shouldSuppress('soft', 3));
});
test('reactivate goes through pending; complaints never revive', () => {
  assert.equal(lifecycleTransition('unsubscribed', 'reactivate'), 'pending');
  assert.equal(lifecycleTransition('bounced', 'reactivate'), 'pending');
  assert.equal(lifecycleTransition('complained', 'reactivate'), null);
  assert.ok(isSuppressed('bounced') && isSuppressed('unsubscribed') && !isSuppressed('active'));
});
test('confirm token expiry', () => {
  const now = new Date('2026-12-31T00:00:00Z');
  assert.ok(!tokenExpired('2026-12-30 00:00:00', 7, now));
  assert.ok(tokenExpired('2026-12-01 00:00:00', 7, now));
  assert.ok(tokenExpired('garbage', 7, now));
});
test('parseTags dedupes with Arabic normalization', () => {
  assert.deepEqual(parseTags('تقنية، تقنيه, كتب;تقنية'), ['تقنية', 'كتب']);
  assert.deepEqual(parseTags(['a', 'A', ' b ']), ['a', 'b']);
});
const sub = (over: Partial<Parameters<typeof matchesSegment>[0]> = {}) => ({
  status: 'active', source: 'public_page', tags: ['تقنية', 'مؤسس'],
  created_at: '2026-12-01 10:00:00', open_count: 5, click_count: 2, ...over,
});
test('segment tag matching is Arabic-normalized', () => {
  assert.ok(matchesSegment(sub(), { match: 'all', conditions: [{ type: 'tag', value: 'تقنيه' }] }));
  assert.ok(!matchesSegment(sub(), { match: 'all', conditions: [{ type: 'tag', value: 'رياضة' }] }));
});
test('segment all vs any', () => {
  const conds = [{ type: 'tag', value: 'تقنية' }, { type: 'tag', value: 'رياضة' }];
  assert.ok(!matchesSegment(sub(), { match: 'all', conditions: conds }));
  assert.ok(matchesSegment(sub(), { match: 'any', conditions: conds }));
});
test('segment engagement, source and join-date conditions', () => {
  assert.ok(matchesSegment(sub(), { match: 'all', conditions: [{ type: 'engaged', value: '7' }] }));
  assert.ok(!matchesSegment(sub(), { match: 'all', conditions: [{ type: 'never_opened', value: '' }] }));
  assert.ok(matchesSegment(sub({ open_count: 0 }), { match: 'all', conditions: [{ type: 'never_opened', value: '' }] }));
  assert.ok(matchesSegment(sub(), { match: 'all', conditions: [{ type: 'joined_after', value: '2026-11-01' }] }));
  assert.ok(matchesSegment(sub(), { match: 'all', conditions: [{ type: 'source', value: 'public_page' }] }));
  assert.ok(matchesSegment(sub(), { match: 'all', conditions: [] }));
  assert.ok(!matchesSegment(sub({ status: 'pending' }), { match: 'all', conditions: [] }));
});
test('issue stats use unique openers and clickers', () => {
  const s = computeStats(100, [1, 1, 2, 3], [1, 1, 2], 2, 1);
  assert.equal(s.uniqueOpens, 3);
  assert.equal(s.uniqueClicks, 2);
  assert.equal(s.openRate, 3);
  assert.equal(s.clickRate, 2);
  assert.equal(s.clickToOpenRate, 66.7);
  assert.equal(computeStats(0, [], []).openRate, 0);
});
test('topLinks ranks by clicks with unique clickers', () => {
  const out = topLinks([
    { url: 'https://a', subscriber_id: 1 }, { url: 'https://a', subscriber_id: 1 },
    { url: 'https://b', subscriber_id: 2 }, { url: 'https://a', subscriber_id: 3 },
  ]);
  assert.equal(out[0].url, 'https://a');
  assert.equal(out[0].clicks, 3);
  assert.equal(out[0].uniqueClickers, 2);
});
test('growth series nets joins and leaves over the window', () => {
  const now = new Date('2026-12-31T12:00:00');
  const series = growthSeries(
    ['2026-12-01 09:00:00', '2026-12-30 09:00:00', '2026-12-31 09:00:00', '2026-12-31 10:00:00'],
    ['2026-12-31 11:00:00'], 3, now,
  );
  assert.equal(series.length, 3);
  assert.equal(series[2].joined, 2);
  assert.equal(series[2].left, 1);
  assert.equal(series[2].net, 1);
  assert.equal(series[2].total, 3); // 1 pre-window + 1 + 2 - 1
});
test('churn rate', () => {
  assert.equal(churnRate(200, 10), 5);
  assert.equal(churnRate(0, 10), 0);
});
test('Arabic readability scores simple text higher than dense text', () => {
  const simple = readability('القهوة لذيذة. نشربها صباحًا. نقرأ النشرة معها. يومنا يبدأ بهدوء.');
  const dense = readability('إن الاستثمارات المؤسسية المتعلقة بالبنية التحتية التكنولوجية المتطورة تستلزم إعادة هيكلة شاملة للمنظومات التشغيلية والإدارية المعقدة بما يتوافق مع المتطلبات التنظيمية المتغيرة باستمرار.');
  assert.ok(simple.score > dense.score);
  assert.ok(simple.words >= 8);
  assert.equal(readability('').score, 100);
  assert.equal(readability('').label, 'فارغ');
});
test('reading time and excerpt', () => {
  const body = `## عنوان\n\n${'كلمة '.repeat(320)}`;
  assert.equal(readability(body).readingMinutes, 3);
  assert.ok(excerpt('أ'.repeat(300)).endsWith('…'));
  assert.equal(stripMarkdown('[رابط](https://x.com) و **عريض**'), 'رابط و عريض');
});
test('subject check flags spam words, length and shouting', () => {
  const bad = checkSubject('اربح جائزة مجانية الآن!!! FREE CASH GUARANTEED WINNER ACT NOW LIMITED TIME OFFER TODAY ONLY HURRY');
  assert.ok(bad.warnings.length >= 3);
  assert.ok(bad.score < 60);
  const good = checkSubject('قهوتك الصباحية: ثلاث أفكار ☕');
  assert.equal(good.emoji, 1);
  assert.equal(good.warnings.length, 0);
  assert.equal(good.score, 100);
  assert.ok(checkSubject('').warnings.length >= 1);
});
test('issue state machine', () => {
  assert.ok(canTransitionIssue('draft', 'scheduled'));
  assert.ok(canTransitionIssue('draft', 'sending'));
  assert.ok(canTransitionIssue('scheduled', 'sending'));
  assert.ok(canTransitionIssue('scheduled', 'draft'));
  assert.ok(canTransitionIssue('sending', 'sent'));
  assert.ok(canTransitionIssue('sent', 'archived'));
  assert.ok(!canTransitionIssue('sent', 'sending'));
  assert.ok(!canTransitionIssue('sent', 'draft'));
  assert.ok(isDue('2026-12-30 10:00:00', new Date('2026-12-31T00:00:00')));
  assert.ok(!isDue('2027-01-05 10:00:00', new Date('2026-12-31T00:00:00')));
});
test('extractLinks finds markdown links only', () => {
  assert.deepEqual(extractLinks('زر [موقعنا](https://example.com) و https://plain.com'), [
    { label: 'موقعنا', url: 'https://example.com' },
  ]);
});
test('tracking tokens verify and reject tampering', () => {
  const t = trackingToken('secret', 42, 'https://example.com');
  assert.ok(verifyTrackingToken('secret', 42, 'https://example.com', t));
  assert.ok(!verifyTrackingToken('secret', 42, 'https://evil.com', t));
  assert.ok(!verifyTrackingToken('secret', 43, 'https://example.com', t));
  assert.ok(!verifyTrackingToken('other', 42, 'https://example.com', t));
});
test('markdown-lite renders safely with XSS escaped', () => {
  const html = renderMarkdown('## عنوان\n\nنص **عريض** و [رابط](https://example.com)\n\n- أول\n- ثانٍ\n\n> اقتباس\n\n<script>alert(1)</script>');
  assert.ok(html.includes('<h3>عنوان</h3>'));
  assert.ok(html.includes('<strong>عريض</strong>'));
  assert.ok(html.includes('<a href="https://example.com"'));
  assert.ok(html.includes('<li>أول</li>'));
  assert.ok(html.includes('<blockquote>اقتباس</blockquote>'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});
test('CSV import with header, dedupe and invalid rows', () => {
  const out = parseSubscriberCsv('email,name,tags\nSara@Example.com,سارة,تقنية\nsara@example.com,مكررة,\nnot-an-email,خطأ,\nomar@example.com,عمر,كتب|تقنية\n');
  assert.equal(out.rows.length, 2);
  assert.equal(out.rows[0].email, 'sara@example.com');
  assert.deepEqual(out.rows[0].tags, ['تقنية']);
  assert.equal(out.duplicates, 1);
  assert.equal(out.invalid.length, 1);
});
test('CSV import without header and with Arabic header', () => {
  assert.equal(parseSubscriberCsv('a@b.co,أحمد\nc@d.co,ليلى').rows.length, 2);
  const ar = parseSubscriberCsv('البريد,الاسم,الوسوم\na@b.co,أحمد,تقنية');
  assert.equal(ar.rows.length, 1);
  assert.equal(ar.rows[0].name, 'أحمد');
  assert.deepEqual(parseSubscriberCsv('').rows, []);
});
test('CSV export has UTF-8 BOM and quoting', () => {
  const csv = toCsv([['email', 'name'], ['a@b.co', 'سارة, النجار']]);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"سارة, النجار"'));
});
