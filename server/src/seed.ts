import type { Db } from './db.js';
import { hashPassword, randomToken } from './auth.js';
import { normalizeArabic, normalizeEmail } from './domain.js';

// Fictional demo seed — every name, email and number below is invented.
function rng(seed: number) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const daysAgo = (n: number): string => {
  const d = new Date(); d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 19).replace('T', ' ');
};

export function seedDemo(db: Db): boolean {
  const existing = db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number };
  if (existing.c > 0) return false;
  const rand = rng(20261231);
  const info = db.prepare(`INSERT INTO users (name, owner_name, email, password_hash, slug, tagline, description, from_name, from_email, double_opt_in, welcome_message)
    VALUES (?,?,?,?,?,?,?,?,?,1,?)`).run(
    'قهوة الصباح', 'فريق قهوة الصباح (تجريبي)', 'demo@nashra.app', hashPassword('demo1234'), 'qahwa',
    'نشرة أسبوعية عن التقنية والثقافة العربية — مع قهوتك.',
    'كل خميس: ثلاث أفكار، رابطان يستحقان وقتك، وسؤال واحد للنقاش. (بيانات تجريبية خيالية)',
    'قهوة الصباح', 'salam@qahwa.example',
    'أهلًا بك في قهوة الصباح! أول عدد يصلك الخميس القادم.',
  );
  const pub = Number(info.lastInsertRowid);

  const firstNames = ['ليلى', 'عمر', 'سارة', 'يوسف', 'نور', 'كريم', 'ريم', 'طارق', 'هبة', 'سامر', 'دانا', 'مازن', 'رنا', 'فادي', 'آية', 'بلال', 'منى', 'زياد', 'سلمى', 'حسام'];
  const tagPool = ['تقنية', 'ثقافة', 'ريادة أعمال', 'كتب', 'مؤسس', 'طالب'];
  const sources = ['public_page', 'import', 'manual', 'public_page'];
  const subIds: number[] = [];
  const insSub = db.prepare(`INSERT INTO subscribers (publication_id, email, email_norm, name, name_norm, status, source, tags_json, confirm_token, confirm_issued_at, unsubscribe_token, confirmed_at, unsubscribed_at, bounce_count, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (let i = 0; i < 64; i++) {
    const name = `${firstNames[i % firstNames.length]} ${['النجار', 'حسين', 'عبد الله', 'الشامي', 'الخطيب'][i % 5]}`;
    const email = `reader${i + 1}@example.com`;
    const joined = Math.floor(rand() * 55);
    let status = 'active';
    if (i >= 56 && i < 59) status = 'pending';
    else if (i >= 59 && i < 62) status = 'unsubscribed';
    else if (i >= 62) status = 'bounced';
    const tags = [tagPool[i % tagPool.length], ...(i % 4 === 0 ? ['مؤسس'] : [])];
    const r = insSub.run(pub, email, normalizeEmail(email), name, normalizeArabic(name), status,
      sources[i % sources.length], JSON.stringify(tags), status === 'pending' ? randomToken() : '',
      status === 'pending' ? daysAgo(1) : '', randomToken(),
      status === 'active' ? daysAgo(Math.max(0, joined - 1)) : '',
      status === 'unsubscribed' ? daysAgo(Math.floor(rand() * 10)) : '',
      status === 'bounced' ? 3 : 0, daysAgo(joined));
    if (status === 'active') subIds.push(Number(r.lastInsertRowid));
  }

  const insSeg = db.prepare('INSERT INTO segments (publication_id, name, description, rule_json) VALUES (?,?,?,?)');
  const segTech = Number(insSeg.run(pub, 'مهتمو التقنية', 'المشتركون بوسم تقنية', JSON.stringify({ match: 'all', conditions: [{ type: 'tag', value: 'تقنية' }] })).lastInsertRowid);
  insSeg.run(pub, 'المؤسسون', 'مؤسسو شركات ناشئة', JSON.stringify({ match: 'all', conditions: [{ type: 'tag', value: 'مؤسس' }] }));
  insSeg.run(pub, 'الجدد هذا الشهر', 'انضموا خلال آخر ٣٠ يومًا', JSON.stringify({ match: 'all', conditions: [{ type: 'joined_after', value: daysAgo(30).slice(0, 10) }] }));

  const issues: { title: string; subject: string; body: string; ago: number; openRate: number; clickRate: number }[] = [
    {
      title: 'العدد ١٢: لماذا تكتب بالعربية على الإنترنت؟', subject: 'لماذا تكتب بالعربية على الإنترنت؟ ☕', ago: 21, openRate: 0.46, clickRate: 0.12,
      body: `## صباح الخير\n\nالمحتوى العربي على الإنترنت قليل قياسًا بعدد الناطقين بالعربية. هذه **فرصة** لا مشكلة.\n\n### ثلاث أفكار\n\n- اكتب ما تتمنى لو قرأته قبل سنة\n- انشر بانتظام ولو قصيرًا\n- املك قائمتك البريدية ولا تعتمد على منصة واحدة\n\n> من يملك جمهوره يملك مستقبله.\n\nاقرأ المزيد في [دليل الكتابة العربية](https://example.com/arabic-writing) وشاركنا رأيك.\n\n---\n\nإلى الخميس القادم.`,
    },
    {
      title: 'العدد ١٣: أدوات صغيرة، أثر كبير', subject: '٥ أدوات صغيرة توفّر ساعات أسبوعيًا', ago: 14, openRate: 0.52, clickRate: 0.18,
      body: `## أدوات الأسبوع\n\nجمعنا أدوات بسيطة جرّبناها بأنفسنا.\n\n- [أداة تنظيم المهام](https://example.com/tasks)\n- [محرك بحث عربي](https://example.com/search)\n- [قارئ خلاصات](https://example.com/reader)\n\n### قاعدة ذهبية\n\nالأداة الأفضل هي التي **تستخدمها فعلًا** كل يوم.\n\nما أداتك المفضلة؟ ردّ على هذا البريد.`,
    },
    {
      title: 'العدد ١٤: اقتصاد الانتباه', subject: 'انتباهك هو المنتج — كيف تستعيده؟', ago: 7, openRate: 0.49, clickRate: 0.15,
      body: `## من يسرق صباحك؟\n\nأول ما تفعله صباحًا يحدد مزاج يومك.\n\n### جرّب هذا الأسبوع\n\n- لا هاتف أول ٣٠ دقيقة\n- نشرة واحدة تقرأها بعمق بدل عشرين عنوانًا\n- وقت محدد للشبكات الاجتماعية\n\nدراسة ممتعة عن [الانتباه العميق](https://example.com/attention) تستحق وقتك.`,
    },
    {
      title: 'العدد ١٥: كتب نهاية العام', subject: '٧ كتب عربية نختم بها العام 📚', ago: 2, openRate: 0.58, clickRate: 0.22,
      body: `## قائمة القراءة\n\nاخترنا كتبًا عربية صدرت أو أُعيد اكتشافها هذا العام.\n\n- رواية عن مدينة لا تنام\n- سيرة ذاتية لرائدة أعمال\n- كتاب عن تاريخ القهوة في بلاد الشام\n\nالقائمة الكاملة مع روابط الشراء في [مكتبتنا](https://example.com/books).\n\n> القراءة سفر لمن لا يستطيع السفر.`,
    },
  ];

  const insIssue = db.prepare(`INSERT INTO issues (publication_id, title, subject, preheader, body_md, slug, status, segment_id, scheduled_at, sent_at, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insCampaign = db.prepare(`INSERT INTO campaigns (publication_id, issue_id, segment_id, status, recipient_count, sent_at, created_at) VALUES (?,?,NULL,'sent',?,?,?)`);
  const insSend = db.prepare(`INSERT INTO send_log (publication_id, campaign_id, issue_id, subscriber_id, email, status, open_count, click_count, first_opened_at, first_clicked_at, created_at) VALUES (?,?,?,?,?,'logged',?,?,?,?,?)`);
  const insEvent = db.prepare(`INSERT INTO events (publication_id, issue_id, campaign_id, send_id, subscriber_id, type, url, created_at) VALUES (?,?,?,?,?,?,?,?)`);
  const insNotif = db.prepare('INSERT INTO notifications (publication_id, channel, recipient, message, created_at) VALUES (?,\'log\',?,?,?)');

  issues.forEach((iss, idx) => {
    const sentAt = daysAgo(iss.ago);
    const issueId = Number(insIssue.run(pub, iss.title, iss.subject, 'مع قهوتك الصباحية', iss.body,
      `issue-${12 + idx}`, 'sent', null, '', sentAt, daysAgo(iss.ago + 2), sentAt).lastInsertRowid);
    const recipients = subIds.filter((_, i) => i < 40 + idx * 5);
    const campaignId = Number(insCampaign.run(pub, issueId, recipients.length, sentAt, sentAt).lastInsertRowid);
    const links = ['https://example.com/arabic-writing', 'https://example.com/tasks', 'https://example.com/attention', 'https://example.com/books'];
    for (const sid of recipients) {
      const opened = rand() < iss.openRate;
      const clicked = opened && rand() < iss.clickRate / Math.max(iss.openRate, 0.01);
      const sendId = Number(insSend.run(pub, campaignId, issueId, sid, `reader${sid}@example.com`,
        opened ? 1 + Math.floor(rand() * 2) : 0, clicked ? 1 : 0,
        opened ? sentAt : '', clicked ? sentAt : '', sentAt).lastInsertRowid);
      if (opened) insEvent.run(pub, issueId, campaignId, sendId, sid, 'open', '', sentAt);
      if (clicked) insEvent.run(pub, issueId, campaignId, sendId, sid, 'click', links[idx], sentAt);
    }
    insNotif.run(pub, `${recipients.length} مشترك`, `أُرسل (سجلّ فقط) العدد «${iss.title}» إلى ${recipients.length} مشتركًا`, sentAt);
  });

  insIssue.run(pub, 'العدد ١٦: بداية جديدة', 'عام جديد، عادات صغيرة', '', `## مسودة\n\nنكتب عن العادات الصغيرة التي تصنع فرقًا كبيرًا.\n\n- عادة واحدة كل شهر\n- تتبّع بسيط على ورقة\n\n[رابط للتجربة](https://example.com/habits)`, 'issue-16', 'draft', segTech, '', '', daysAgo(1), daysAgo(1));
  const sched = new Date(); sched.setDate(sched.getDate() + 3);
  insIssue.run(pub, 'عدد خاص: أسئلة القراء', 'أجبنا عن أسئلتكم', '', `## أسئلتكم\n\nجمعنا أكثر الأسئلة تكرارًا وأجبنا عنها باختصار وصدق.`, 'qa-special', 'scheduled', null,
    sched.toISOString().slice(0, 19).replace('T', ' '), '', daysAgo(1), daysAgo(1));

  db.prepare('INSERT INTO audit_log (publication_id, action, detail) VALUES (?,?,?)')
    .run(pub, 'seed', 'بيانات تجريبية خيالية — نشرة قهوة الصباح');
  return true;
}
