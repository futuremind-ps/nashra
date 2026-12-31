import { useCallback, useEffect, useRef, useState } from 'react';
import { api, downloadCsv, getToken, num, setToken } from './api';

type Row = Record<string, any>;
const STATUS_AR: Record<string, string> = {
  pending: 'بانتظار التأكيد', active: 'نشط', unsubscribed: 'ألغى الاشتراك',
  bounced: 'مرتدّ (محظور)', complained: 'شكوى (محظور)', draft: 'مسودة',
  scheduled: 'مجدول', sent: 'أُرسل', archived: 'مؤرشف',
};
const badge = (s: string) => <span className={`badge ${s}`}>{STATUS_AR[s] || s}</span>;

function useToast() {
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);
  const timer = useRef<number>(0);
  const show = useCallback((msg: string, err = false) => {
    setToast({ msg, err });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), 4200);
  }, []);
  return { toast, show };
}

export default function App() {
  const path = window.location.pathname;
  const { toast, show } = useToast();
  const [user, setUser] = useState<Row | null>(null);
  const [page, setPage] = useState('dashboard');
  const [authMode, setAuthMode] = useState<'login' | 'register' | null>(null);
  const [loading, setLoading] = useState(Boolean(getToken()));

  useEffect(() => {
    if (!getToken()) return;
    api('/api/me').then((d) => setUser(d.user as Row)).catch(() => setToken('')).finally(() => setLoading(false));
  }, []);

  const toastEl = toast ? <div className={`toast ${toast.err ? 'err' : ''}`}>{toast.msg}</div> : null;

  const readMatch = path.match(/^\/read\/([^/]+)(?:\/([^/]+))?/);
  if (readMatch) return <>{toastEl}<PublicPage slug={decodeURIComponent(readMatch[1])} issueSlug={readMatch[2] ? decodeURIComponent(readMatch[2]) : ''} show={show} /></>;
  const confirmMatch = path.match(/^\/confirm\/(.+)$/);
  if (confirmMatch) return <>{toastEl}<TokenPage kind="confirm" token={confirmMatch[1]} /></>;
  const unsubMatch = path.match(/^\/unsubscribe\/(.+)$/);
  if (unsubMatch) return <>{toastEl}<TokenPage kind="unsubscribe" token={unsubMatch[1]} /></>;

  if (loading) return <div className="empty">جارٍ التحميل…</div>;
  if (!user) {
    return <>{toastEl}{authMode
      ? <AuthForm mode={authMode} setMode={setAuthMode} onDone={(u) => { setUser(u); setAuthMode(null); }} show={show} />
      : <Landing onAuth={setAuthMode} />}</>;
  }

  const nav: [string, string][] = [
    ['dashboard', '🏠 لوحة القيادة'], ['issues', '✉️ الأعداد'], ['subscribers', '👥 المشتركون'],
    ['segments', '🎯 الشرائح'], ['analytics', '📊 التحليلات'], ['settings', '⚙️ الإعدادات'],
  ];
  return (
    <div className="shell">
      {toastEl}
      <aside className="sidebar">
        <div className="brand">نشرة<span>.</span></div>
        <div className="pub">{user.name} · /read/{user.slug}</div>
        {nav.map(([k, label]) => (
          <button key={k} className={page === k ? 'on' : ''} onClick={() => setPage(k)}>{label}</button>
        ))}
        <div className="spacer" />
        <button onClick={() => window.open(`/read/${user.slug}`, '_blank')}>🌐 الصفحة العامة</button>
        <button onClick={() => { setToken(''); setUser(null); }}>تسجيل الخروج</button>
      </aside>
      <main className="main">
        {page === 'dashboard' && <Dashboard show={show} go={setPage} />}
        {page === 'issues' && <Issues show={show} />}
        {page === 'subscribers' && <Subscribers show={show} />}
        {page === 'segments' && <Segments show={show} />}
        {page === 'analytics' && <Analytics show={show} />}
        {page === 'settings' && <Settings user={user} setUser={setUser} show={show} />}
      </main>
    </div>
  );
}

function Landing({ onAuth }: { onAuth: (m: 'login' | 'register') => void }) {
  const feats: [string, string, string][] = [
    ['✍️', 'اكتب بالعربية أولًا', 'محرر Markdown خفيف مع معاينة فورية، مقياس قابلية قراءة عربي، وفحص لعنوان الرسالة ضد كلمات السبام.'],
    ['✅', 'اشتراك مؤكد (Double Opt-in)', 'دورة حياة كاملة للمشترك: تأكيد، إلغاء، ارتداد وحظر تلقائي بعد ٣ ارتدادات لينة أو ارتداد صلب واحد.'],
    ['🎯', 'شرائح ذكية', 'استهدف بوسم أو مصدر أو تفاعل أو تاريخ انضمام — بقواعد «الكل» أو «أي» ومعاينة حية للعدد.'],
    ['📊', 'تحليلات صادقة', 'نسب فتح ونقر فريدة، أفضل الروابط، نمو القائمة ومعدل التسرب — من أحداث تتبع موقعة.'],
    ['🌐', 'صفحة عامة وأرشيف', 'رابط واحد لنشـرتك: اشتراك، أرشيف أعداد، وQR للطباعة. جمهورك ملكك وقابل للتصدير دائمًا.'],
    ['🕐', 'جدولة وإرسال', 'جدول العدد لوقته أو أرسل فورًا لشريحة. الإرسال في v0.1 سجلّ فقط — وصّل مزوّدك لاحقًا دون تغيير.'],
  ];
  return (
    <div>
      <header className="hero">
        <div style={{ fontSize: '2.4rem' }}>✉️</div>
        <h1>نشرة<span>.</span> اكتب، كبّر قائمتك،<br />واملك جمهورك.</h1>
        <p>منصة النشرات البريدية العربية أولًا — مفتوحة المصدر، تستضيفها بنفسك، بلا خوارزميات تخفي كلامك عن قرائك.</p>
        <div className="row" style={{ justifyContent: 'center' }}>
          <button className="primary" onClick={() => onAuth('register')}>ابدأ نشـرتك مجانًا</button>
          <button className="ghost" style={{ color: '#faf6ef', borderColor: '#4a4238' }} onClick={() => onAuth('login')}>تسجيل الدخول</button>
        </div>
        <p className="small" style={{ marginTop: '1.2rem' }}>للتجربة: demo@nashra.app / demo1234 (بيانات خيالية) · <a href="/read/qahwa">شاهد نشرة تجريبية</a></p>
      </header>
      <div className="wrap">
        <div className="grid cols3">
          {feats.map(([icon, title, text]) => (
            <div className="card" key={title}><div className="feat">{icon}</div><h3>{title}</h3><p className="muted">{text}</p></div>
          ))}
        </div>
        <p className="muted small" style={{ textAlign: 'center', marginTop: '2rem' }}>
          نشرة Nashra — مشروع مفتوح المصدر من FutureMind Technologies · رخصة MIT · الإرسال الفعلي للبريد غير مفعّل في v0.1 (سجلّ إرسال فقط)
        </p>
      </div>
    </div>
  );
}

function AuthForm({ mode, setMode, onDone, show }: { mode: 'login' | 'register'; setMode: (m: 'login' | 'register' | null) => void; onDone: (u: Row) => void; show: (m: string, e?: boolean) => void }) {
  const [form, setForm] = useState({ name: '', email: '', password: '', tagline: '' });
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const d = await api(`/api/auth/${mode}`, { method: 'POST', body: form });
      setToken(String(d.token));
      onDone(d.user as Row);
      show(mode === 'register' ? 'أهلًا بك في نشرة! 🎉' : 'مرحبًا بعودتك');
    } catch (e) { show((e as Error).message, true); } finally { setBusy(false); }
  };
  return (
    <div className="auth">
      <div className="card">
        <h2>{mode === 'register' ? 'أنشئ نشـرتك' : 'تسجيل الدخول'}</h2>
        {mode === 'register' && <>
          <div className="field"><label>اسم النشرة</label><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="مثال: قهوة الصباح" /></div>
          <div className="field"><label>شعار قصير (اختياري)</label><input value={form.tagline} onChange={(e) => setForm({ ...form, tagline: e.target.value })} /></div>
        </>}
        <div className="field"><label>البريد الإلكتروني</label><input dir="ltr" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
        <div className="field"><label>كلمة المرور</label><input type="password" dir="ltr" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></div>
        <button className="primary" style={{ width: '100%' }} disabled={busy} onClick={submit}>{busy ? '…' : mode === 'register' ? 'إنشاء النشرة' : 'دخول'}</button>
        <p className="small muted" style={{ textAlign: 'center' }}>
          {mode === 'register'
            ? <>لديك حساب؟ <a href="#" onClick={(e) => { e.preventDefault(); setMode('login'); }}>سجّل الدخول</a></>
            : <>جديد هنا؟ <a href="#" onClick={(e) => { e.preventDefault(); setMode('register'); }}>أنشئ نشرة</a> · التجريبي: demo@nashra.app / demo1234</>}
        </p>
        <button className="ghost small" onClick={() => setMode(null)}>← عودة</button>
      </div>
    </div>
  );
}

function Dashboard({ show, go }: { show: (m: string, e?: boolean) => void; go: (p: string) => void }) {
  const [d, setD] = useState<Row | null>(null);
  const load = useCallback(() => { api('/api/dashboard').then(setD).catch((e) => show(e.message, true)); }, [show]);
  useEffect(load, [load]);
  if (!d) return <div className="empty">جارٍ التحميل…</div>;
  const maxGrowth = Math.max(1, ...d.growth.map((g: Row) => Math.abs(g.net)));
  return (
    <div>
      <div className="topbar"><h1>لوحة القيادة</h1>
        <div className="row">
          <button className="ghost" onClick={async () => {
            const r = await api('/api/scheduler/run', { method: 'POST', body: {} });
            show((r.sent as number[]).length ? `أُرسل ${(r.sent as number[]).length} عدد مجدول` : 'لا أعداد مستحقة الآن'); load();
          }}>▶ تشغيل المجدول</button>
          <button className="primary" onClick={() => go('issues')}>✉️ عدد جديد</button>
        </div>
      </div>
      <div className="grid cols4">
        <div className="card kpi"><div className="v">{num(d.counts.active)}</div><div className="l">مشترك نشط</div></div>
        <div className="card kpi"><div className="v">{num(d.counts.pending)}</div><div className="l">بانتظار التأكيد</div></div>
        <div className="card kpi"><div className="v">{num(d.counts.unsubscribed + d.counts.bounced + d.counts.complained)}</div><div className="l">محظور/ملغي</div></div>
        <div className="card kpi"><div className="v">{d.churn30}%</div><div className="l">معدل التسرب (٣٠ يومًا)</div></div>
      </div>
      <div className="grid cols2" style={{ marginTop: '1rem' }}>
        <div className="card">
          <h3>نمو القائمة — آخر ٣٠ يومًا</h3>
          <div className="bars">{d.growth.map((g: Row) => (
            <i key={g.date} className={g.net < 0 ? 'neg' : ''} style={{ height: `${Math.max(4, (Math.abs(g.net) / maxGrowth) * 100)}%` }} title={`${g.date}: +${g.joined} / -${g.left}`} />
          ))}</div>
          <p className="small muted">المجموع الحالي: {num(d.total)} مشتركًا بكل الحالات</p>
        </div>
        <div className="card">
          <h3>أفضل الروابط نقرًا</h3>
          {d.topLinks.length ? <table><tbody>{d.topLinks.map((l: Row) => (
            <tr key={l.url}><td dir="ltr" style={{ textAlign: 'left' }}><a href={l.url} target="_blank" rel="noreferrer">{l.url}</a></td><td>{num(l.clicks)} نقرة</td></tr>
          ))}</tbody></table> : <p className="muted">لا نقرات بعد</p>}
        </div>
      </div>
      <div className="card" style={{ marginTop: '1rem' }}>
        <h3>آخر الأعداد المرسلة</h3>
        {d.recentIssues.length ? <table><thead><tr><th>العدد</th><th>أُرسل</th><th>المستلمون</th><th>الفتح</th><th>النقر</th></tr></thead>
          <tbody>{d.recentIssues.map((i: Row) => (
            <tr key={i.id}><td>{i.title}</td><td className="small">{String(i.sent_at).slice(0, 10)}</td>
              <td>{num(i.stats.sent)}</td><td>{i.stats.openRate}%</td><td>{i.stats.clickRate}%</td></tr>
          ))}</tbody></table> : <p className="muted">لم ترسل أي عدد بعد — ابدأ من صفحة الأعداد.</p>}
        {d.upcoming.length > 0 && <p className="note">🕐 مجدول قادم: {d.upcoming.map((i: Row) => `${i.title} (${String(i.scheduled_at).slice(0, 16)})`).join('، ')}</p>}
      </div>
    </div>
  );
}

function Issues({ show }: { show: (m: string, e?: boolean) => void }) {
  const [issues, setIssues] = useState<Row[]>([]);
  const [segments, setSegments] = useState<Row[]>([]);
  const [editing, setEditing] = useState<Row | null>(null);
  const [analysis, setAnalysis] = useState<Row | null>(null);
  const [schedAt, setSchedAt] = useState('');
  const load = useCallback(() => {
    api('/api/issues').then((d) => setIssues(d.issues as Row[])).catch((e) => show(e.message, true));
    api('/api/segments').then((d) => setSegments(d.segments as Row[])).catch(() => undefined);
  }, [show]);
  useEffect(load, [load]);

  const analyze = async (iss: Row) => {
    const d = await api('/api/issues/analyze', { method: 'POST', body: { subject: iss.subject, body_md: iss.body_md } });
    setAnalysis(d);
  };
  const save = async () => {
    if (!editing) return;
    try {
      if (editing.id) await api(`/api/issues/${editing.id}`, { method: 'PUT', body: editing });
      else {
        const d = await api('/api/issues', { method: 'POST', body: editing });
        setEditing(d.issue as Row);
      }
      show('حُفظ العدد ✅'); load();
    } catch (e) { show((e as Error).message, true); }
  };
  const act = async (iss: Row, action: string, body: Row = {}) => {
    try {
      const d = await api(`/api/issues/${iss.id}/${action}`, { method: 'POST', body });
      show(String(d.note || 'تم ✅')); load();
      if (editing?.id === iss.id) setEditing(null);
    } catch (e) { show((e as Error).message, true); }
  };

  if (editing) {
    const set = (k: string, v: unknown) => setEditing({ ...editing, [k]: v });
    return (
      <div>
        <div className="topbar"><h1>{editing.id ? 'تحرير العدد' : 'عدد جديد'}</h1>
          <div className="row"><button className="ghost" onClick={() => setEditing(null)}>← كل الأعداد</button>
            <button className="primary" onClick={save}>حفظ</button></div></div>
        <div className="grid cols2">
          <div className="card">
            <div className="field"><label>عنوان العدد</label><input value={editing.title || ''} onChange={(e) => set('title', e.target.value)} /></div>
            <div className="field"><label>موضوع الرسالة (Subject)</label><input value={editing.subject || ''} onChange={(e) => set('subject', e.target.value)} /></div>
            <div className="field"><label>نص تمهيدي (Preheader)</label><input value={editing.preheader || ''} onChange={(e) => set('preheader', e.target.value)} /></div>
            <div className="field"><label>الشريحة المستهدفة</label>
              <select value={editing.segment_id || ''} onChange={(e) => set('segment_id', e.target.value ? Number(e.target.value) : null)}>
                <option value="">كل المشتركين النشطين</option>
                {segments.map((s) => <option key={s.id} value={s.id}>{s.name} ({num(s.active_count)} نشط)</option>)}
              </select></div>
            <div className="field"><label>المحتوى (Markdown خفيف: ## عنوان، **عريض**، - قائمة، [رابط](url)، &gt; اقتباس)</label>
              <textarea className="editor" value={editing.body_md || ''} onChange={(e) => set('body_md', e.target.value)} /></div>
            <div className="row">
              <button className="ghost" onClick={() => analyze(editing)}>🔍 تحليل ومعاينة</button>
              {editing.id && editing.status !== 'sent' && <>
                <button className="ghost" onClick={() => {
                  const to = prompt('بريد الإرسال التجريبي:'); if (to) act(editing, 'test-send', { to });
                }}>📨 إرسال تجريبي</button>
                <input type="datetime-local" style={{ width: 210 }} value={schedAt} onChange={(e) => setSchedAt(e.target.value)} />
                <button className="ghost" disabled={!schedAt} onClick={() => act(editing, 'schedule', { scheduled_at: schedAt, segment_id: editing.segment_id })}>🕐 جدولة</button>
                <button className="primary" onClick={() => { if (confirm('إرسال الآن؟ (سجلّ فقط في v0.1)')) act(editing, 'send', { segment_id: editing.segment_id }); }}>🚀 إرسال الآن</button>
              </>}
            </div>
          </div>
          <div>
            {analysis ? (
              <div className="card">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <h3>التحليل</h3>
                  <div className="score-ring" style={{ color: analysis.readability.score >= 55 ? 'var(--green)' : 'var(--amber)' }}>{num(analysis.readability.score)}</div>
                </div>
                <p className="small">قابلية القراءة: <b>{analysis.readability.label}</b> · {num(analysis.readability.words)} كلمة · {num(analysis.readability.readingMinutes)} دقيقة قراءة · متوسط الجملة {analysis.readability.avgSentenceWords} كلمة</p>
                <p className="small">الموضوع: {num(analysis.subject.length)} حرفًا · نتيجة {num(analysis.subject.score)}/١٠٠</p>
                {analysis.subject.warnings.map((w: string) => <div className="warn" key={w}>⚠️ {w}</div>)}
                <h3 style={{ marginTop: '1rem' }}>المعاينة</h3>
                <div className="issue-body" dangerouslySetInnerHTML={{ __html: analysis.html }} />
              </div>
            ) : <div className="card empty">اضغط «تحليل ومعاينة» لرؤية قابلية القراءة وفحص الموضوع والمعاينة الحية.</div>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="topbar"><h1>الأعداد</h1>
        <div className="row">
          <button className="ghost" onClick={() => downloadCsv('/api/reports/issues.csv', 'issues-report.csv').catch((e) => show(e.message, true))}>⬇ تقرير CSV</button>
          <button className="primary" onClick={() => setEditing({ title: '', subject: '', preheader: '', body_md: '## صباح الخير\n\nاكتب هنا…', segment_id: null })}>+ عدد جديد</button>
        </div></div>
      <div className="grid cols2">
        {issues.map((i) => (
          <div className="card" key={i.id}>
            <div className="row" style={{ justifyContent: 'space-between' }}><h3 style={{ margin: 0 }}>{i.title}</h3>{badge(i.status)}</div>
            <p className="muted small">{i.excerpt}</p>
            <p className="small">📖 {i.readability.label} ({num(i.readability.words)} كلمة)
              {i.stats && <> · ✉️ {num(i.stats.sent)} · 👁 فتح {i.stats.openRate}% · 🖱 نقر {i.stats.clickRate}%</>}
              {i.status === 'scheduled' && <> · 🕐 {String(i.scheduled_at).slice(0, 16)}</>}</p>
            <div className="row">
              {i.status !== 'sent' && <button className="small ghost" onClick={() => setEditing(i)}>تحرير</button>}
              {i.status === 'scheduled' && <button className="small ghost" onClick={() => act(i, 'unschedule')}>إلغاء الجدولة</button>}
              {(i.status === 'draft' || i.status === 'scheduled') && <button className="small primary" onClick={() => { if (confirm('إرسال الآن؟')) act(i, 'send', {}); }}>إرسال</button>}
              {i.status === 'sent' && <button className="small ghost" onClick={() => act(i, 'archive')}>أرشفة</button>}
              {i.status !== 'sent' && <button className="small danger" onClick={async () => {
                if (!confirm('حذف هذا العدد؟')) return;
                try { await api(`/api/issues/${i.id}`, { method: 'DELETE' }); show('حُذف'); load(); } catch (e) { show((e as Error).message, true); }
              }}>حذف</button>}
            </div>
          </div>
        ))}
      </div>
      {!issues.length && <div className="card empty">لا أعداد بعد — أنشئ أول عدد.</div>}
    </div>
  );
}

function Subscribers({ show }: { show: (m: string, e?: boolean) => void }) {
  const [subs, setSubs] = useState<Row[]>([]);
  const [q, setQ] = useState(''); const [status, setStatus] = useState('');
  const [form, setForm] = useState({ email: '', name: '', tags: '' });
  const [csv, setCsv] = useState('');
  const load = useCallback(() => {
    const params = new URLSearchParams(); if (q) params.set('q', q); if (status) params.set('status', status);
    api(`/api/subscribers?${params}`).then((d) => setSubs(d.subscribers as Row[])).catch((e) => show(e.message, true));
  }, [q, status, show]);
  useEffect(load, [load]);
  const act = async (s: Row, action: string) => {
    try { await api(`/api/subscribers/${s.id}/action`, { method: 'POST', body: { action } }); show('تم ✅'); load(); }
    catch (e) { show((e as Error).message, true); }
  };
  return (
    <div>
      <div className="topbar"><h1>المشتركون ({num(subs.length)})</h1>
        <button className="ghost" onClick={() => downloadCsv('/api/subscribers/export.csv', 'subscribers.csv').catch((e) => show(e.message, true))}>⬇ تصدير CSV</button></div>
      <div className="grid cols2">
        <div className="card">
          <h3>إضافة مشترك</h3>
          <div className="field"><label>البريد</label><input dir="ltr" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
          <div className="field"><label>الاسم</label><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div className="field"><label>وسوم (مفصولة بفواصل)</label><input value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} placeholder="تقنية، كتب" /></div>
          <button className="primary" onClick={async () => {
            try { await api('/api/subscribers', { method: 'POST', body: form }); show('أُضيف المشترك'); setForm({ email: '', name: '', tags: '' }); load(); }
            catch (e) { show((e as Error).message, true); }
          }}>إضافة</button>
        </div>
        <div className="card">
          <h3>استيراد CSV</h3>
          <p className="small muted">الصق CSV بأعمدة email,name,tags — تُزال التكرارات وتُرفض الصفوف غير الصالحة مع تقرير.</p>
          <textarea rows={5} dir="ltr" value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={'email,name,tags\nsara@example.com,سارة,تقنية'} />
          <button className="primary" style={{ marginTop: '.6rem' }} onClick={async () => {
            try {
              const d = await api('/api/subscribers/import', { method: 'POST', body: { csv } });
              show(`استُورد ${d.added} · موجود ${d.existing} · مكرر ${d.duplicates} · غير صالح ${(d.invalid as string[]).length}`);
              setCsv(''); load();
            } catch (e) { show((e as Error).message, true); }
          }}>استيراد</button>
        </div>
      </div>
      <div className="card" style={{ marginTop: '1rem' }}>
        <div className="row">
          <input style={{ maxWidth: 280 }} placeholder="ابحث بالاسم أو البريد…" value={q} onChange={(e) => setQ(e.target.value)} />
          <select style={{ maxWidth: 200 }} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">كل الحالات</option>
            {Object.keys(STATUS_AR).slice(0, 5).map((s) => <option key={s} value={s}>{STATUS_AR[s]}</option>)}
          </select>
        </div>
        <table><thead><tr><th>المشترك</th><th>الحالة</th><th>الوسوم</th><th>المصدر</th><th>انضم</th><th>إجراءات</th></tr></thead>
          <tbody>{subs.map((s) => (
            <tr key={s.id}>
              <td><b>{s.name || '—'}</b><br /><span className="small muted" dir="ltr">{s.email}</span></td>
              <td>{badge(s.status)}{s.bounce_count > 0 && <div className="small muted">ارتدادات: {num(s.bounce_count)}</div>}</td>
              <td>{(s.tags as string[]).map((t) => <span className="tag" key={t}>{t}</span>)}</td>
              <td className="small">{s.source}</td>
              <td className="small">{String(s.created_at).slice(0, 10)}</td>
              <td><div className="row">
                {s.status === 'pending' && <button className="small ghost" onClick={() => act(s, 'confirm')}>تأكيد</button>}
                {s.status === 'active' && <>
                  <button className="small ghost" onClick={() => act(s, 'soft_bounce')}>ارتداد لين</button>
                  <button className="small ghost" onClick={() => act(s, 'unsubscribe')}>إلغاء</button>
                </>}
                {(s.status === 'unsubscribed' || s.status === 'bounced') && <button className="small ghost" onClick={() => act(s, 'reactivate')}>إعادة تفعيل</button>}
                <button className="small danger" onClick={async () => {
                  if (!confirm('حذف المشترك نهائيًا؟')) return;
                  try { await api(`/api/subscribers/${s.id}`, { method: 'DELETE' }); load(); } catch (e) { show((e as Error).message, true); }
                }}>حذف</button>
              </div></td>
            </tr>
          ))}</tbody></table>
        {!subs.length && <div className="empty">لا مشتركين مطابقين</div>}
      </div>
    </div>
  );
}

function Segments({ show }: { show: (m: string, e?: boolean) => void }) {
  const [segments, setSegments] = useState<Row[]>([]);
  const [name, setName] = useState(''); const [match, setMatch] = useState('all');
  const [conditions, setConditions] = useState<Row[]>([{ type: 'tag', value: '' }]);
  const [preview, setPreview] = useState<Row | null>(null);
  const load = useCallback(() => {
    api('/api/segments').then((d) => setSegments(d.segments as Row[])).catch((e) => show(e.message, true));
  }, [show]);
  useEffect(load, [load]);
  const rule = { match, conditions: conditions.filter((c) => c.value || c.type === 'never_opened') };
  return (
    <div>
      <h1>الشرائح</h1>
      <div className="grid cols2">
        <div className="card">
          <h3>شريحة جديدة</h3>
          <div className="field"><label>الاسم</label><input value={name} onChange={(e) => setName(e.target.value)} placeholder="مثال: مهتمو التقنية" /></div>
          <div className="field"><label>المطابقة</label>
            <select value={match} onChange={(e) => setMatch(e.target.value)}>
              <option value="all">كل الشروط (AND)</option><option value="any">أي شرط (OR)</option>
            </select></div>
          {conditions.map((c, i) => (
            <div className="row" key={i} style={{ marginBottom: '.5rem' }}>
              <select style={{ maxWidth: 170 }} value={c.type} onChange={(e) => setConditions(conditions.map((x, j) => j === i ? { ...x, type: e.target.value } : x))}>
                <option value="tag">وسم</option><option value="status">حالة</option><option value="source">مصدر</option>
                <option value="engaged">تفاعل ≥</option><option value="never_opened">لم يفتح أبدًا</option>
                <option value="joined_after">انضم بعد</option><option value="joined_before">انضم قبل</option>
              </select>
              <input style={{ maxWidth: 200 }} value={c.value} placeholder="القيمة" onChange={(e) => setConditions(conditions.map((x, j) => j === i ? { ...x, value: e.target.value } : x))} />
              <button className="small danger" onClick={() => setConditions(conditions.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
          <div className="row">
            <button className="ghost small" onClick={() => setConditions([...conditions, { type: 'tag', value: '' }])}>+ شرط</button>
            <button className="ghost" onClick={async () => {
              const d = await api('/api/segments/preview', { method: 'POST', body: { rule } });
              setPreview(d);
            }}>معاينة العدد</button>
            <button className="primary" onClick={async () => {
              try { await api('/api/segments', { method: 'POST', body: { name, rule } }); show('أُنشئت الشريحة 🎯'); setName(''); load(); }
              catch (e) { show((e as Error).message, true); }
            }}>إنشاء</button>
          </div>
          {preview && <p className="note">يطابق {num(preview.member_count)} مشتركًا ({num(preview.active_count)} نشط سيستلم الإرسال)</p>}
        </div>
        <div className="grid" style={{ alignContent: 'start' }}>
          {segments.map((s) => (
            <div className="card" key={s.id}>
              <div className="row" style={{ justifyContent: 'space-between' }}><h3 style={{ margin: 0 }}>{s.name}</h3>
                <button className="small danger" onClick={async () => { await api(`/api/segments/${s.id}`, { method: 'DELETE' }); load(); }}>حذف</button></div>
              <p className="small muted">{s.description}</p>
              <p className="small">{num(s.member_count)} عضوًا · {num(s.active_count)} نشط · {s.rule.match === 'any' ? 'أي شرط' : 'كل الشروط'}: {s.rule.conditions.map((c: Row) => `${c.type}=${c.value}`).join('، ') || '—'}</p>
            </div>
          ))}
          {!segments.length && <div className="card empty">لا شرائح بعد</div>}
        </div>
      </div>
    </div>
  );
}

function Analytics({ show }: { show: (m: string, e?: boolean) => void }) {
  const [d, setD] = useState<Row | null>(null);
  useEffect(() => { api('/api/analytics').then(setD).catch((e) => show(e.message, true)); }, [show]);
  if (!d) return <div className="empty">جارٍ التحميل…</div>;
  const maxTotal = Math.max(1, ...d.growth.map((g: Row) => g.total));
  return (
    <div>
      <h1>التحليلات</h1>
      <div className="card">
        <h3>حجم القائمة — آخر ٦٠ يومًا</h3>
        <div className="bars">{d.growth.map((g: Row) => (
          <i key={g.date} style={{ height: `${Math.max(3, (g.total / maxTotal) * 100)}%` }} title={`${g.date}: ${g.total}`} />
        ))}</div>
      </div>
      <div className="grid cols2" style={{ marginTop: '1rem' }}>
        <div className="card">
          <h3>أداء الأعداد</h3>
          <table><thead><tr><th>العدد</th><th>فتح</th><th>نقر</th><th>نقر/فتح</th></tr></thead>
            <tbody>{d.issues.map((i: Row) => (
              <tr key={i.id}><td>{i.title}<div className="bar" style={{ marginTop: 4 }}><i style={{ width: `${Math.min(100, i.stats.openRate)}%` }} /></div></td>
                <td>{i.stats.openRate}%</td><td>{i.stats.clickRate}%</td><td>{i.stats.clickToOpenRate}%</td></tr>
            ))}</tbody></table>
          {!d.issues.length && <p className="muted">لا أعداد مرسلة بعد</p>}
        </div>
        <div>
          <div className="card">
            <h3>مصادر الاشتراك</h3>
            {d.sources.map((s: Row) => <p key={s.source} className="small">{s.source}: <b>{num(s.c)}</b></p>)}
            <h3 style={{ marginTop: '1rem' }}>الوسوم</h3>
            <p>{d.tags.map((t: Row) => <span className="tag" key={t.tag}>{t.tag} · {num(t.count)}</span>)}</p>
          </div>
          <div className="card" style={{ marginTop: '1rem' }}>
            <h3>أفضل الروابط</h3>
            {d.topLinks.map((l: Row) => (
              <p key={l.url} className="small"><a href={l.url} target="_blank" rel="noreferrer" dir="ltr">{l.url}</a> — {num(l.clicks)} نقرة من {num(l.uniqueClickers)} قارئ</p>
            ))}
            {!d.topLinks.length && <p className="muted">لا نقرات بعد</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

function Settings({ user, setUser, show }: { user: Row; setUser: (u: Row) => void; show: (m: string, e?: boolean) => void }) {
  const [form, setForm] = useState<Row>({ ...user });
  const [qr, setQr] = useState<Row | null>(null);
  const [notifs, setNotifs] = useState<Row[]>([]);
  useEffect(() => {
    api('/api/qr').then(setQr).catch(() => undefined);
    api('/api/notifications').then((d) => setNotifs(d.notifications as Row[])).catch(() => undefined);
  }, []);
  const set = (k: string, v: unknown) => setForm({ ...form, [k]: v });
  return (
    <div>
      <h1>إعدادات النشرة</h1>
      <div className="grid cols2">
        <div className="card">
          <div className="field"><label>اسم النشرة</label><input value={form.name || ''} onChange={(e) => set('name', e.target.value)} /></div>
          <div className="field"><label>رابط الصفحة العامة (slug)</label><input dir="ltr" value={form.slug || ''} onChange={(e) => set('slug', e.target.value)} /></div>
          <div className="field"><label>شعار قصير</label><input value={form.tagline || ''} onChange={(e) => set('tagline', e.target.value)} /></div>
          <div className="field"><label>وصف</label><textarea rows={3} value={form.description || ''} onChange={(e) => set('description', e.target.value)} /></div>
          <div className="field"><label>اسم المرسل</label><input value={form.from_name || ''} onChange={(e) => set('from_name', e.target.value)} /></div>
          <div className="field"><label>بريد المرسل</label><input dir="ltr" value={form.from_email || ''} onChange={(e) => set('from_email', e.target.value)} /></div>
          <div className="field"><label>رسالة الترحيب</label><textarea rows={2} value={form.welcome_message || ''} onChange={(e) => set('welcome_message', e.target.value)} /></div>
          <label className="row" style={{ fontSize: '.95rem', color: 'var(--ink)' }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={Boolean(form.double_opt_in)} onChange={(e) => set('double_opt_in', e.target.checked)} />
            تأكيد مزدوج للاشتراك (Double Opt-in) — موصى به
          </label>
          <button className="primary" style={{ marginTop: '1rem' }} onClick={async () => {
            try {
              const d = await api('/api/settings', { method: 'PUT', body: form });
              setUser(d.user as Row); show('حُفظت الإعدادات ✅');
            } catch (e) { show((e as Error).message, true); }
          }}>حفظ</button>
        </div>
        <div>
          <div className="card" style={{ textAlign: 'center' }}>
            <h3>صفحة نشـرتك العامة</h3>
            {qr && <><img src={qr.qr} alt="QR" width={190} /><p className="small" dir="ltr">{qr.url}</p></>}
            <p className="small muted">اطبع الـQR وعلّقه في متجرك أو مقهاك — الاشتراك من الهاتف مباشرة.</p>
          </div>
          <div className="card" style={{ marginTop: '1rem' }}>
            <h3>سجلّ الإرسال (Log-only)</h3>
            <p className="small muted">في v0.1 لا يُرسل بريد فعلي؛ كل إرسال يُسجَّل هنا. وصّل SMTP/SES/Resend خلف دالة logSend لتفعيل الإرسال الحقيقي.</p>
            {notifs.slice(0, 12).map((n) => (
              <p key={n.id} className="small">📨 {n.message}<br /><span className="muted">{String(n.created_at).slice(0, 16)} · {n.recipient}</span></p>
            ))}
            {!notifs.length && <p className="muted small">السجل فارغ</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

function PublicPage({ slug, issueSlug, show }: { slug: string; issueSlug: string; show: (m: string, e?: boolean) => void }) {
  const [d, setD] = useState<Row | null>(null);
  const [err, setErr] = useState('');
  const [email, setEmail] = useState(''); const [name, setName] = useState('');
  const [result, setResult] = useState<Row | null>(null);
  useEffect(() => {
    const url = issueSlug ? `/api/public/${slug}/issues/${issueSlug}` : `/api/public/${slug}`;
    api(url).then(setD).catch((e) => setErr(e.message));
  }, [slug, issueSlug]);
  if (err) return <div className="wrap"><div className="card empty">😕 {err}</div></div>;
  if (!d) return <div className="empty">جارٍ التحميل…</div>;
  const subscribe = async () => {
    try {
      const r = await api(`/api/public/${slug}/subscribe`, { method: 'POST', body: { email, name } });
      setResult(r); show('تم استلام اشتراكك 🎉');
    } catch (e) { show((e as Error).message, true); }
  };
  const form = (
    <div className="card">
      <h3>اشترك مجانًا</h3>
      {result ? <div>
        <p>{result.message}</p>
        {result.confirm_url && <p><a href={result.confirm_url}>👉 اضغط هنا لتأكيد الاشتراك</a> <span className="small muted">(يظهر الرابط هنا لأن إرسال البريد سجلّ فقط في v0.1)</span></p>}
      </div> : <>
        <div className="field"><label>بريدك الإلكتروني</label><input dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" /></div>
        <div className="field"><label>اسمك (اختياري)</label><input value={name} onChange={(e) => setName(e.target.value)} /></div>
        <button className="primary" style={{ width: '100%' }} onClick={subscribe}>اشترك الآن</button>
        <p className="small muted">بلا إزعاج. إلغاء الاشتراك بنقرة واحدة في أي وقت.</p>
      </>}
    </div>
  );
  if (issueSlug) {
    return (
      <div>
        <header className="hero" style={{ padding: '2.4rem 1.5rem' }}>
          <p className="small"><a href={`/read/${slug}`} style={{ color: '#ffb3a7' }}>← {d.publication.name}</a></p>
          <h1 style={{ fontSize: 'clamp(1.8rem,5vw,2.8rem)' }}>{d.issue.title}</h1>
          <p>{String(d.issue.sent_at).slice(0, 10)} · {num(d.issue.reading.readingMinutes)} دقائق قراءة</p>
        </header>
        <div className="wrap" style={{ maxWidth: 760 }}>
          <article className="card issue-body" dangerouslySetInnerHTML={{ __html: d.issue.html }} />
          <div style={{ marginTop: '1rem' }}>{form}</div>
        </div>
      </div>
    );
  }
  return (
    <div>
      <header className="hero">
        <div style={{ fontSize: '2.2rem' }}>✉️</div>
        <h1>{d.publication.name}</h1>
        <p>{d.publication.tagline}</p>
        <p className="small">ينضم إليك {num(d.publication.subscribers)} قارئ{d.publication.owner_name ? ` · بقلم ${d.publication.owner_name}` : ''}</p>
      </header>
      <div className="wrap" style={{ maxWidth: 820 }}>
        {d.publication.description && <p className="serif" style={{ fontSize: '1.1rem' }}>{d.publication.description}</p>}
        {form}
        <h2 style={{ marginTop: '2rem' }}>أرشيف الأعداد</h2>
        <div className="grid">
          {d.issues.map((i: Row) => (
            <a key={i.id} href={`/read/${slug}/${i.slug}`} style={{ color: 'inherit' }}>
              <div className="card">
                <h3 style={{ margin: 0 }}>{i.title}</h3>
                <p className="muted small">{String(i.sent_at).slice(0, 10)} · {num(i.reading.readingMinutes)} دقائق · {i.excerpt}</p>
              </div>
            </a>
          ))}
          {!d.issues.length && <div className="card empty">لا أعداد منشورة بعد — اشترك ليصلك أول عدد.</div>}
        </div>
        <p className="muted small" style={{ textAlign: 'center', marginTop: '2rem' }}>مدعوم بـ <a href="/">نشرة Nashra</a> — منصة النشرات العربية مفتوحة المصدر</p>
      </div>
    </div>
  );
}

function TokenPage({ kind, token }: { kind: 'confirm' | 'unsubscribe'; token: string }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle');
  const [msg, setMsg] = useState('');
  const run = async () => {
    setState('busy');
    try {
      const d = await api(`/api/public/${kind}/${token}`, { method: 'POST', body: {} });
      setMsg(String(d.message || 'تم')); setState('done');
    } catch (e) { setMsg((e as Error).message); setState('error'); }
  };
  return (
    <div className="auth"><div className="card" style={{ textAlign: 'center' }}>
      <div style={{ fontSize: '2.4rem' }}>{kind === 'confirm' ? '✅' : '👋'}</div>
      <h2>{kind === 'confirm' ? 'تأكيد الاشتراك' : 'إلغاء الاشتراك'}</h2>
      {state === 'done' || state === 'error'
        ? <><p>{msg}</p><p><a href="/">العودة إلى نشرة</a></p></>
        : <><p className="muted">{kind === 'confirm' ? 'اضغط الزر لتأكيد اشتراكك في النشرة.' : 'متأكد؟ لن تصلك أعداد جديدة بعد الإلغاء.'}</p>
          <button className="primary" disabled={state === 'busy'} onClick={run}>{kind === 'confirm' ? 'تأكيد الاشتراك' : 'إلغاء الاشتراك'}</button></>}
    </div></div>
  );
}
