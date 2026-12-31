// Nashra domain engine — pure, dependency-free, unit-tested.
// Subscriber lifecycle, segmentation, engagement stats, Arabic readability,
// subject-line checks, scheduling state machine and CSV import parsing.
import { createHmac, timingSafeEqual } from 'node:crypto';

/* ---------- Arabic / text normalization ---------- */
export function normalizeArabic(s: string): string {
  return (s || '')
    .replace(/[ً-ٰٟ]/g, '') // diacritics
    .replace(/ـ/g, '') // tatweel
    .replace(/[إأآا]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}
export function normalizeEmail(s: string): string {
  return (s || '').trim().toLowerCase();
}
export function isValidEmail(s: string): boolean {
  const e = normalizeEmail(s);
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
}
export function slugify(s: string): string {
  const out = normalizeArabic(s)
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return out || 'nashra';
}
export function csvEscape(v: unknown): string {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCsv(rows: unknown[][]): string {
  return '\uFEFF' + rows.map((r) => r.map(csvEscape).join(',')).join('\n') + '\n';
}

/* ---------- Subscriber lifecycle (double opt-in) ---------- */
export type SubscriberStatus = 'pending' | 'active' | 'unsubscribed' | 'bounced' | 'complained';
export const SUPPRESSED: SubscriberStatus[] = ['unsubscribed', 'bounced', 'complained'];
export function isSuppressed(status: string): boolean {
  return (SUPPRESSED as string[]).includes(status);
}
export type LifecycleEvent = 'confirm' | 'unsubscribe' | 'hard_bounce' | 'soft_bounce' | 'complaint' | 'reactivate';
/** Returns the next status, or null when the transition is not allowed. */
export function lifecycleTransition(from: SubscriberStatus, event: LifecycleEvent, softBounces = 0): SubscriberStatus | null {
  switch (event) {
    case 'confirm':
      return from === 'pending' ? 'active' : null;
    case 'unsubscribe':
      return from === 'active' || from === 'pending' ? 'unsubscribed' : null;
    case 'hard_bounce':
      return from === 'active' || from === 'pending' ? 'bounced' : null;
    case 'soft_bounce':
      if (from !== 'active') return null;
      return shouldSuppress('soft', softBounces + 1) ? 'bounced' : 'active';
    case 'complaint':
      return from === 'active' || from === 'pending' ? 'complained' : null;
    case 'reactivate':
      // Only an explicit re-subscribe may revive unsubscribed/bounced; complaints never.
      return from === 'unsubscribed' || from === 'bounced' ? 'pending' : null;
    default:
      return null;
  }
}
export function shouldSuppress(type: 'hard' | 'soft' | 'complaint', softBounceCount = 0): boolean {
  if (type === 'hard' || type === 'complaint') return true;
  return softBounceCount >= 3;
}
export function tokenExpired(issuedAtIso: string, ttlDays: number, now = new Date()): boolean {
  const t = Date.parse(issuedAtIso);
  if (Number.isNaN(t)) return true;
  return now.getTime() - t > ttlDays * 86400000;
}

/* ---------- Segmentation ---------- */
export interface SegmentCondition { type: string; value: string }
export interface SegmentRule { match: 'all' | 'any'; conditions: SegmentCondition[] }
export interface SegmentableSubscriber {
  status: string; source: string; tags: string[]; created_at: string;
  open_count?: number; click_count?: number;
}
export function matchesCondition(sub: SegmentableSubscriber, c: SegmentCondition): boolean {
  const v = normalizeArabic(c.value || '');
  switch (c.type) {
    case 'tag': return sub.tags.some((t) => normalizeArabic(t) === v);
    case 'status': return sub.status === c.value;
    case 'source': return normalizeArabic(sub.source) === v;
    case 'engaged': return (sub.open_count || 0) + (sub.click_count || 0) >= (Number(c.value) || 1);
    case 'never_opened': return (sub.open_count || 0) === 0;
    case 'joined_after': return sub.created_at.slice(0, 10) >= c.value;
    case 'joined_before': return sub.created_at.slice(0, 10) <= c.value;
    default: return false;
  }
}
export function matchesSegment(sub: SegmentableSubscriber, rule: SegmentRule): boolean {
  if (!rule.conditions.length) return sub.status === 'active';
  const results = rule.conditions.map((c) => matchesCondition(sub, c));
  return rule.match === 'any' ? results.some(Boolean) : results.every(Boolean);
}
export function parseTags(input: unknown): string[] {
  const raw = Array.isArray(input) ? input.map(String) : String(input || '').split(/[,،;]/);
  const seen = new Set<string>(); const out: string[] = [];
  for (const t of raw) {
    const tag = t.trim().slice(0, 40);
    const key = normalizeArabic(tag);
    if (tag && !seen.has(key)) { seen.add(key); out.push(tag); }
  }
  return out.slice(0, 20);
}

/* ---------- Engagement stats ---------- */
export interface IssueStats {
  sent: number; uniqueOpens: number; uniqueClicks: number;
  openRate: number; clickRate: number; clickToOpenRate: number; unsubscribes: number; bounces: number;
}
const pct = (n: number, d: number): number => (d <= 0 ? 0 : Math.round((n / d) * 1000) / 10);
export function computeStats(sent: number, openerIds: Iterable<number>, clickerIds: Iterable<number>, unsubscribes = 0, bounces = 0): IssueStats {
  const opens = new Set(openerIds).size;
  const clicks = new Set(clickerIds).size;
  return {
    sent, uniqueOpens: opens, uniqueClicks: clicks,
    openRate: pct(opens, sent), clickRate: pct(clicks, sent),
    clickToOpenRate: pct(clicks, opens), unsubscribes, bounces,
  };
}
export function topLinks(events: { url: string; subscriber_id: number }[], limit = 10): { url: string; clicks: number; uniqueClickers: number }[] {
  const by = new Map<string, { clicks: number; who: Set<number> }>();
  for (const e of events) {
    if (!e.url) continue;
    const cur = by.get(e.url) || { clicks: 0, who: new Set<number>() };
    cur.clicks++; cur.who.add(e.subscriber_id); by.set(e.url, cur);
  }
  return [...by.entries()]
    .map(([url, v]) => ({ url, clicks: v.clicks, uniqueClickers: v.who.size }))
    .sort((a, b) => b.clicks - a.clicks)
    .slice(0, limit);
}

/* ---------- Growth / churn ---------- */
export interface GrowthPoint { date: string; joined: number; left: number; net: number; total: number }
export function growthSeries(joinedDates: string[], leftDates: string[], days = 30, now = new Date()): GrowthPoint[] {
  const joined = new Map<string, number>(); const left = new Map<string, number>();
  for (const d of joinedDates) joined.set(d.slice(0, 10), (joined.get(d.slice(0, 10)) || 0) + 1);
  for (const d of leftDates) left.set(d.slice(0, 10), (left.get(d.slice(0, 10)) || 0) + 1);
  const startTotal = joinedDates.filter((d) => {
    const cutoff = new Date(now); cutoff.setDate(cutoff.getDate() - days + 1);
    return d.slice(0, 10) < cutoff.toISOString().slice(0, 10);
  }).length;
  const out: GrowthPoint[] = []; let total = startTotal;
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now); d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const j = joined.get(key) || 0; const l = left.get(key) || 0;
    total += j - l;
    out.push({ date: key, joined: j, left: l, net: j - l, total });
  }
  return out;
}
export function churnRate(startCount: number, unsubscribedInPeriod: number): number {
  return pct(unsubscribedInPeriod, startCount);
}

/* ---------- Arabic readability ---------- */
export interface Readability {
  words: number; sentences: number; avgSentenceWords: number; avgWordChars: number;
  longWordPct: number; readingMinutes: number; score: number; label: string;
}
export function stripMarkdown(md: string): string {
  return (md || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
export function readability(md: string): Readability {
  const text = stripMarkdown(md);
  const words = text ? text.split(/\s+/).filter(Boolean) : [];
  const sentences = Math.max(1, (text.match(/[.!؟?؛\n]+/g) || []).length || (words.length ? 1 : 0));
  const avgSentenceWords = words.length ? Math.round((words.length / sentences) * 10) / 10 : 0;
  const avgWordChars = words.length ? Math.round((words.reduce((a, w) => a + w.length, 0) / words.length) * 10) / 10 : 0;
  const longWordPct = words.length ? pct(words.filter((w) => w.length >= 8).length, words.length) : 0;
  // Heuristic Arabic readability: short sentences + short words score higher.
  let score = 100 - Math.max(0, avgSentenceWords - 12) * 2.2 - Math.max(0, avgWordChars - 4.5) * 8 - longWordPct * 0.35;
  score = Math.max(0, Math.min(100, Math.round(score)));
  const label = !words.length ? 'فارغ' : score >= 75 ? 'سهل وممتع' : score >= 55 ? 'متوسط' : score >= 35 ? 'يحتاج تبسيط' : 'صعب';
  return {
    words: words.length, sentences: words.length ? sentences : 0, avgSentenceWords, avgWordChars,
    longWordPct, readingMinutes: Math.max(words.length ? 1 : 0, Math.ceil(words.length / 160)), score, label,
  };
}
export function excerpt(md: string, max = 160): string {
  const t = stripMarkdown(md);
  return t.length <= max ? t : `${t.slice(0, max).trim()}…`;
}

/* ---------- Subject-line check ---------- */
const SPAM_WORDS = ['مجاني', 'اربح', 'ربح', 'جائزة', 'عاجل', 'حصري', 'خصم', 'اشتري الآن', 'لفترة محدودة', 'مضمون', 'free', 'winner', 'cash', 'urgent', 'guaranteed', 'act now', 'limited time', 'buy now', '!!!', '$$$'];
export interface SubjectCheck { length: number; emoji: number; warnings: string[]; score: number }
export function checkSubject(subject: string): SubjectCheck {
  const s = (subject || '').trim();
  const warnings: string[] = [];
  const emoji = (s.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || []).length;
  if (!s) warnings.push('العنوان فارغ');
  if (s.length > 60) warnings.push('العنوان طويل — قد يُقتطع في صندوق الوارد (الأفضل أقل من ٦٠ حرفًا)');
  if (s.length > 0 && s.length < 12) warnings.push('العنوان قصير جدًا — أضف ما يثير الفضول');
  if (emoji > 2) warnings.push('إيموجي كثير — واحد أو اثنان يكفيان');
  if ((s.match(/!/g) || []).length > 1) warnings.push('علامات تعجب كثيرة تبدو كرسائل مزعجة');
  const latin = s.replace(/[^A-Za-z]/g, '');
  if (latin.length >= 8 && latin === latin.toUpperCase()) warnings.push('حروف إنجليزية كبيرة كلها — تبدو كصراخ');
  const norm = normalizeArabic(s);
  for (const w of SPAM_WORDS) {
    if (norm.includes(normalizeArabic(w)) || s.toLowerCase().includes(w)) warnings.push(`كلمة قد تفعّل فلاتر السبام: «${w}»`);
  }
  const score = Math.max(0, 100 - warnings.length * 18);
  return { length: s.length, emoji, warnings, score };
}

/* ---------- Issue / campaign state machines ---------- */
export type IssueStatus = 'draft' | 'scheduled' | 'sending' | 'sent' | 'archived';
const ISSUE_FLOW: Record<IssueStatus, IssueStatus[]> = {
  draft: ['scheduled', 'sending', 'archived'],
  scheduled: ['draft', 'sending'],
  sending: ['sent'],
  sent: ['archived'],
  archived: ['draft'],
};
export function canTransitionIssue(from: IssueStatus, to: IssueStatus): boolean {
  return (ISSUE_FLOW[from] || []).includes(to);
}
export function isDue(scheduledAt: string, now = new Date()): boolean {
  const t = Date.parse(scheduledAt);
  return !Number.isNaN(t) && t <= now.getTime();
}

/* ---------- Links & tracking tokens ---------- */
export function extractLinks(md: string): { label: string; url: string }[] {
  const out: { label: string; url: string }[] = [];
  const re = /\[([^\]]+)\]\((https?:[^)\s]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(md || '')) !== null) out.push({ label: m[1], url: m[2] });
  return out;
}
export function trackingToken(secret: string, sendId: number, url = ''): string {
  return createHmac('sha256', secret).update(`${sendId}|${url}`).digest('base64url').slice(0, 32);
}
export function verifyTrackingToken(secret: string, sendId: number, url: string, token: string): boolean {
  const expected = trackingToken(secret, sendId, url);
  return token.length === expected.length && timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

/* ---------- Markdown-lite → safe HTML ---------- */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function inline(s: string): string {
  return escapeHtml(s)
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}
export function renderMarkdown(md: string): string {
  const lines = (md || '').split('\n');
  const html: string[] = []; let inList = false;
  const closeList = () => { if (inList) { html.push('</ul>'); inList = false; } };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { closeList(); continue; }
    if (/^---+$/.test(line)) { closeList(); html.push('<hr/>'); continue; }
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) { closeList(); const n = h[1].length + 1; html.push(`<h${n}>${inline(h[2])}</h${n}>`); continue; }
    if (line.startsWith('> ')) { closeList(); html.push(`<blockquote>${inline(line.slice(2))}</blockquote>`); continue; }
    const li = line.match(/^[-*]\s+(.*)$/);
    if (li) { if (!inList) { html.push('<ul>'); inList = true; } html.push(`<li>${inline(li[1])}</li>`); continue; }
    closeList();
    html.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  return html.join('\n');
}

/* ---------- CSV import ---------- */
export interface ImportRow { email: string; name: string; tags: string[] }
export interface ImportResult { rows: ImportRow[]; invalid: string[]; duplicates: number }
function splitCsvLine(line: string): string[] {
  const out: string[] = []; let cur = ''; let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',' || ch === ';' || ch === '\t') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}
export function parseSubscriberCsv(text: string): ImportResult {
  const lines = (text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  const rows: ImportRow[] = []; const invalid: string[] = []; const seen = new Set<string>();
  let duplicates = 0; let emailIdx = 0; let nameIdx = 1; let tagsIdx = 2; let start = 0;
  if (lines.length) {
    const head = splitCsvLine(lines[0]).map((h) => normalizeArabic(h));
    const hasHeader = head.some((h) => ['email', 'e-mail', 'البريد', 'الايميل', 'name', 'الاسم'].includes(h));
    if (hasHeader) {
      start = 1;
      emailIdx = Math.max(0, head.findIndex((h) => ['email', 'e-mail', 'البريد', 'الايميل'].includes(h)));
      nameIdx = head.findIndex((h) => ['name', 'الاسم'].includes(h));
      tagsIdx = head.findIndex((h) => ['tags', 'tag', 'الوسوم', 'وسوم'].includes(h));
    }
  }
  for (let i = start; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const email = normalizeEmail(cols[emailIdx] || '');
    if (!isValidEmail(email)) { invalid.push(lines[i].slice(0, 80)); continue; }
    if (seen.has(email)) { duplicates++; continue; }
    seen.add(email);
    rows.push({
      email,
      name: nameIdx >= 0 ? (cols[nameIdx] || '').slice(0, 80) : '',
      tags: tagsIdx >= 0 ? parseTags(cols[tagsIdx] || '') : [],
    });
  }
  return { rows, invalid, duplicates };
}
