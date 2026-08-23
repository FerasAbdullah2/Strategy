'use strict';
/* Annual Planning Hub — single-file SPA (vanilla JS, no build, no CDN). */

// ============ tiny helpers ============
const $ = (s, r = document) => r.querySelector(s);
const root = () => document.getElementById('root');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (s) => (s ? new Date(s).toLocaleDateString('ar-SA-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' }) : '—');
const fmtDT = (s) => (s ? new Date(s).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const money = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US') + ' ﷼');

async function api(method, path, body) {
  const res = await fetch(path, {
    method, headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) { const e = new Error((data && data.error) || 'خطأ'); e.status = res.status; e.code = data && data.code; throw e; }
  return data;
}
const GET = (p) => api('GET', p);
const POST = (p, b) => api('POST', p, b);
const PUT = (p, b) => api('PUT', p, b);
const DEL = (p) => api('DELETE', p);

function toast(msg, err) {
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : '');
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => { t.style.transition = 'opacity .3s, transform .3s'; t.style.opacity = '0'; t.style.transform = 'translateY(10px)'; setTimeout(() => t.remove(), 300); }, 3000);
}

// animated progress bar (width grows after mount)
const bar = (pct, cls) => `<div class="progress ${cls || ''}"><span data-w="${Math.max(0, Math.min(100, Math.round(pct || 0)))}"></span></div>`;

// count a number up from 0 → target, preserving any trailing markup (e.g. %)
function countUp(el) {
  const text = el.textContent;
  const m = text.match(/^\s*(\d[\d,]*)/);
  if (!m) return;
  const target = parseInt(m[1].replace(/,/g, ''), 10);
  if (!Number.isFinite(target) || target === 0) return;
  const rest = el.innerHTML.slice(el.innerHTML.indexOf(m[1]) + m[1].length);
  const dur = 850, t0 = performance.now();
  (function step(t) {
    const p = Math.min(1, (t - t0) / dur);
    const val = Math.round(target * (1 - Math.pow(1 - p, 3)));
    el.innerHTML = val.toLocaleString('en-US') + rest;
    if (p < 1) requestAnimationFrame(step);
  })(t0);
}

// post-render motion: staggered reveal, count-ups, growing bars
function enhance() {
  const v = $('#view'); if (!v) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reduce) {
    let i = 0;
    v.querySelectorAll(':scope > .grid > .stat, :scope > .grid > .card, :scope > .card, :scope > .item').forEach((el) => {
      el.classList.add('reveal'); el.style.animationDelay = Math.min(i * 45, 400) + 'ms'; i += 1;
    });
  }
  requestAnimationFrame(() => {
    v.querySelectorAll('.progress > span[data-w]').forEach((s) => { s.style.width = s.dataset.w + '%'; });
    v.querySelectorAll('.stat .v').forEach(countUp);
  });
}

// ============ status / label maps ============
const CYCLE_STATUS = {
  DRAFT: ['مسودة', 'n'], OPEN_SUBMISSION: ['استقبال الخطط', 'b'], UNDER_REVIEW: ['قيد المراجعة', 'w'],
  RESOLUTION: ['المعالجة', 'w'], EXECUTIVE_REVIEW: ['مراجعة تنفيذية', 'p'], OFFSITE: ['Offsite', 'p'],
  FINAL_APPROVAL: ['الاعتماد النهائي', 'g'], CLOSED: ['مغلقة', 'n'],
};
const PLAN_STATUS = {
  DRAFT: ['مسودة', 'n'], SUBMITTED: ['مُرسلة', 'b'], UNDER_REVIEW: ['قيد المراجعة', 'w'],
  RETURNED: ['مُعادة للتعديل', 'r'], APPROVED: ['معتمدة', 'g'],
};
const COMMENT_STATUS = {
  OPEN: ['مفتوحة', 'r'], RESPONDED: ['تم الرد', 'b'], RESOLVED: ['محلولة', 'g'],
  DISPUTED: ['خلاف', 'w'], ESCALATED: ['مُصعّدة', 'p'],
};
const PRIORITY = { LOW: ['منخفضة', 'n'], MEDIUM: ['متوسطة', 'b'], HIGH: ['عالية', 'w'], CRITICAL: ['حرجة', 'r'] };
const DEP_STATUS = { PENDING: ['معلّقة', 'w'], ACCEPTED: ['مقبولة', 'g'], REJECTED: ['مرفوضة', 'r'], IN_PROGRESS: ['قيد التنفيذ', 'b'], RESOLVED: ['منجزة', 'g'] };
const CASE_STATUS = { OPEN: ['مفتوحة', 'n'], ESCALATED: ['بانتظار قرار', 'r'], DECIDED: ['تم القرار', 'g'] };
const badge = (map, code) => { const m = (map[code] || [code, 'n']); return `<span class="badge ${m[1]}">${esc(m[0])}</span>`; };

const DECISION_LABEL = { APPROVE_SECTOR: 'اعتماد رأي القطاع', APPROVE_PLANNING: 'اعتماد توصية التخطيط', REQUEST_MODIFICATION: 'طلب تعديل', OTHER: 'توجيه آخر' };

// ============ global state ============
const S = {
  user: null, authMode: 'LOCAL',
  cycles: [], cycleId: null,
  sectors: [], strategy: null, users: [],
};
const can = (p) => S.user && S.user.permissions.includes(p);

// ============ personas & role-based navigation ============
// Sector users get a deliberately SMALL, guided interface; planning gets the
// full toolset; executives get a focused decision view.
function persona() {
  if (!S.user) return 'guest';
  const p = S.user.permissions;
  // Full admin and planning roles use the full UI; a pure executive gets the
  // focused decision view; everyone else gets the simple sector workspace.
  if (p.includes('system.admin') || p.includes('cycle.manage') || p.includes('review.comment') || p.includes('strategy.manage')) return 'planning';
  if (p.includes('executive.decide')) return 'exec';
  return 'sector';
}

const NAV_PLANNING = [
  { path: '', icon: '🏠', label: 'الرئيسية' },
  { path: 'tasks', icon: '✅', label: 'مهامي' },
  { path: 'plan', icon: '📋', label: 'دورات التخطيط' },
  { path: 'prepare', icon: '🧭', label: 'تجهيز المؤشرات', perm: 'strategy.manage' },
  { path: 'sectors', icon: '🏢', label: 'خطط القطاعات' },
  { path: 'review', icon: '🔎', label: 'غرفة المراجعة', perm: 'review.comment' },
  { path: 'alignment', icon: '🎯', label: 'المواءمة الاستراتيجية' },
  { path: 'challenges', icon: '⚠️', label: 'التحديات' },
  { path: 'dependencies', icon: '🔗', label: 'الاعتماديات' },
  { path: 'decisions', icon: '⚖️', label: 'القرارات' },
  { path: 'offsite', icon: '🗓️', label: 'الـOffsite', perm: 'offsite.manage' },
  { path: 'reports', icon: '📊', label: 'التقارير', perm: 'reports.view' },
  { path: 'settings', icon: '⚙️', label: 'الإعدادات', perm: 'system.admin' },
  { path: 'admin', icon: '🗂️', label: 'المستخدمون والبريد', perm: 'system.admin' },
];
const NAV_SECTOR = [
  { path: 'myplan', icon: '📋', label: 'خطتي' },
  { path: 'tasks', icon: '✅', label: 'مهامي' },
];
const NAV_EXEC = [
  { path: '', icon: '🏠', label: 'الرئيسية' },
  { path: 'decisions', icon: '⚖️', label: 'القرارات' },
  { path: 'tasks', icon: '✅', label: 'مهامي' },
];
function navFor() { const p = persona(); return p === 'sector' ? NAV_SECTOR : p === 'exec' ? NAV_EXEC : NAV_PLANNING; }

// ============ boot ============
window.addEventListener('DOMContentLoaded', init);
window.addEventListener('hashchange', route);

async function init() {
  try {
    const me = await GET('/api/auth/me');
    S.user = me.user; S.authMode = me.authMode;
    await loadReference();
    route();
  } catch {
    renderLogin();
  }
}

async function loadReference() {
  const [meta, cycles, strat, settings] = await Promise.all([GET('/api/meta'), GET('/api/cycles'), GET('/api/strategy'), GET('/api/settings').catch(() => null)]);
  S.sectors = meta.sectors; S.cycles = cycles.cycles; S.strategy = strat;
  S.settings = (settings && settings.settings) || { units: ['%'], polarities: [{ code: 'ASC', label: 'تصاعدي' }, { code: 'DESC', label: 'تنازلي' }], steps: ['تعبئة المؤشرات', 'مراجعة الملاحظات', 'الإرسال'], maxReviewRounds: 3 };
  S.cycleId = S.cycles.length ? S.cycles[0].Id : null;
  try { S.users = (await GET('/api/users/lookup')).users; } catch { S.users = []; }
}
// Org (two-level departments) loaded on demand for owner dropdowns.
async function loadOrg(sectorId) { try { return await GET('/api/org?sectorId=' + sectorId); } catch { return { generals: [], admins: [] }; } }
async function refreshStrategyView() { S.strategy = await GET('/api/strategy'); (location.hash.includes('settings') ? viewSettings : viewAlignment)(); }

// ============ LOGIN ============
async function renderLogin() {
  let dev = { users: [], password: '' };
  try { dev = await GET('/api/auth/dev-users'); } catch {}
  root().innerHTML = `
  <div class="login-wrap"><div class="login-card">
    <div class="login-hero">
      <div class="logo-badge">◆</div>
      <h1>منصة التخطيط السنوي</h1>
      <p>Annual Planning Hub — إدارة دورة التخطيط السنوي من الإطلاق حتى الاعتماد النهائي.</p>
      <ul>
        <li>إطلاق الدورة وطلب خطط القطاعات</li>
        <li>المراجعة والملاحظات وجولات التعديل</li>
        <li>التصعيد والقرارات التنفيذية</li>
        <li>تجهيز مخرجات الـOffsite والخطة النهائية</li>
      </ul>
    </div>
    <div class="login-form">
      <h2>تسجيل الدخول</h2>
      <p class="soft" style="font-size:12.5px;margin-top:-4px">وضع المصادقة: <b>${esc(S.authMode || 'LOCAL')}</b></p>
      <div class="field"><label>اسم المستخدم</label><input id="lu" placeholder="مثال: planadmin" /></div>
      <div class="field"><label>كلمة المرور</label><input id="lp" type="password" placeholder="••••••" /></div>
      <button class="btn primary" style="width:100%" data-act="login">دخول</button>
      ${dev.users.length ? `<div class="dev-users">
        <div class="hint">حسابات تجريبية (اضغط للدخول السريع) — كلمة المرور: <b>${esc(dev.password)}</b></div>
        ${dev.users.map((u) => `<button class="dev-user-chip" data-act="quicklogin" data-u="${esc(u.Username)}">
          <b>${esc(u.NameAr)}</b><span>${esc(u.Roles || '')}${u.SectorName ? ' — ' + esc(u.SectorName) : ''}</span></button>`).join('')}
      </div>` : ''}
    </div>
  </div></div>`;
  $('#lp').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin($('#lu').value, $('#lp').value); });
}

async function doLogin(username, password) {
  try {
    const r = await POST('/api/auth/login', { username: username.trim(), password });
    S.user = r.user;
    await loadReference();
    location.hash = '#/';
    route();
  } catch (e) { toast(e.message, true); }
}

// ============ SHELL ============
function shell(active, title, contentHtml) {
  const nav = navFor().filter((n) => !n.perm || can(n.perm)).map((n) =>
    `<a href="#/${n.path}" class="${active === n.path ? 'active' : ''}"><span class="ic">${n.icon}</span>${n.label}</a>`).join('');
  const initials = (S.user.nameAr || 'U').trim().charAt(0);
  root().innerHTML = `
  <div class="app">
    <aside class="sidebar">
      <div class="brand"><div class="mark">CST</div><div><b>التخطيط السنوي</b><small>Annual Planning Hub</small></div></div>
      <nav class="nav">
        <div class="sec-label">القوائم</div>
        ${nav}
      </nav>
      <div class="foot">هيئة الاتصالات والفضاء والتقنية<br/>© 2027 — بيئة ${esc(S.authMode)}</div>
    </aside>
    <header class="header">
      <div class="page-title">${esc(title)}</div>
      <div class="spacer"></div>
      <div class="search-box">
        <span class="si">🔍</span>
        <input id="gsearch" placeholder="بحث شامل…" autocomplete="off" />
        <div id="sres"></div>
      </div>
      <button class="icon-btn" data-act="bell">🔔<span id="notifDot"></span></button>
      <div id="notifDrop"></div>
      <div class="user-chip" data-act="usermenu">
        <div class="avatar">${esc(initials)}</div>
        <div><b>${esc(S.user.nameAr)}</b><small>${esc(S.user.roleNames.join('، '))}</small></div>
      </div>
      <button class="btn ghost sm" data-act="logout">خروج</button>
    </header>
    <main class="main" id="view">${contentHtml || '<div class="spinner"></div>'}</main>
  </div>`;
  bindSearch();
  refreshNotifDot();
}

function setView(html) { const v = $('#view'); if (v) { v.innerHTML = html; enhance(); } }

// ============ ROUTER ============
const ROUTES = {
  '': viewHome, 'myplan': viewMyPlan, 'tasks': viewTasks, 'plan': viewPlanList, 'prepare': viewPrepare, 'sectors': viewSectors,
  'review': viewReview, 'alignment': viewAlignment, 'challenges': viewChallenges,
  'dependencies': viewDependencies, 'decisions': viewDecisions, 'offsite': viewOffsite,
  'reports': viewReports, 'settings': viewSettings, 'admin': viewAdmin,
};
function parseHash() {
  const raw = (location.hash || '#/').replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  return { head: parts[0] || '', id: parts[1], sub: parts[2] };
}
async function route() {
  if (!S.user) return renderLogin();
  const { head, id } = parseHash();
  // Sector users live in the guided "خطتي" workspace; keep them out of the
  // planning-only screens even if a hash is typed.
  if (persona() === 'sector') {
    if (head === 'tasks') return viewTasks();
    return viewMyPlan();
  }
  if (head === 'myplan') return viewMyPlan();
  if (head === 'plan' && id) return viewSectorPlan(Number(id));
  if (head === 'review' && id) return viewReviewPlan(Number(id));
  if (head === 'decisions' && id) return viewDecisionCase(Number(id));
  const fn = ROUTES[head] || viewHome;
  fn(id);
}

// ============ HOME (role-based) ============
async function viewHome() {
  shell('', 'الرئيسية');
  const cycle = S.cycles.find((c) => c.Id === S.cycleId);
  try {
    if (can('executive.decide') && !can('reports.view')) return renderExecHome(cycle);
    if (can('plan.view.all') || can('reports.view') && can('review.comment')) return renderPlanningHome(cycle);
    if (can('plan.edit') || can('plan.submit') || can('plan.view.own')) return renderSectorHome(cycle);
    if (can('executive.decide')) return renderExecHome(cycle);
    renderPlanningHome(cycle);
  } catch (e) { setView(errorBox(e)); }
}

async function renderPlanningHome(cycle) {
  const d = await GET('/api/dashboard/planning' + (S.cycleId ? `?cycleId=${S.cycleId}` : ''));
  const cs = await GET('/api/comments-summary' + (S.cycleId ? `?cycleId=${S.cycleId}` : ''));
  setView(`
    ${cycleBar(cycle)}
    <div class="grid cols-4 mb">
      ${stat('التقدم العام', d.overallProgress + '<small>%</small>', '📈')}
      ${stat('ملاحظات مفتوحة', cs.pendingSectorResponse, '💬', 'warn')}
      ${stat('نقاط خلاف', cs.disputed, '⚡', 'warn')}
      ${stat('قرارات مُصعّدة', d.escalatedDecisions, '⚖️', d.escalatedDecisions ? 'danger' : '')}
    </div>
    <div class="grid cols-2">
      <div class="card">
        <div class="card-h"><h3>تقدّم القطاعات</h3><span class="sub">${d.sectors.length} قطاع</span></div>
        ${d.sectors.map(sectorProgressRow).join('') || emptyBox('لا توجد قطاعات')}
      </div>
      <div class="card">
        <div class="card-h"><h3>حالة الملاحظات</h3></div>
        ${commentDonut(cs)}
        <div class="mt">
          <div class="row-between"><span>متأخرات</span><b class="${d.overdue.length ? 'badge r' : 'badge g'}">${d.overdue.length}</b></div>
          <div class="row-between mt"><span>تحديات</span><b>${d.challenges}</b></div>
          <div class="row-between mt"><span>اعتماديات</span><b>${d.dependencies}</b></div>
        </div>
      </div>
    </div>`);
}

async function renderSectorHome(cycle) {
  const cv = await GET(`/api/cycles/${S.cycleId}`);
  const mine = cv.sectors.find((s) => s.SectorId === S.user.sectorId) || cv.sectors[0];
  let stats = null;
  if (mine) { try { stats = (await GET(`/api/plans/${mine.PlanId}`)).stats; } catch {} }
  const tasks = (await GET('/api/my/tasks')).tasks;
  setView(`
    ${cycleBar(cycle)}
    <div class="grid cols-4 mb">
      ${stat('اكتمال خطتي', (stats ? stats.completion : 0) + '<small>%</small>', '🧭')}
      ${stat('مهامي المفتوحة', tasks.length, '✅', tasks.length ? 'warn' : 'ok')}
      ${stat('ملاحظات عليّ', stats ? stats.openComments : 0, '💬', (stats && stats.openComments) ? 'warn' : '')}
      ${stat('حالة الخطة', mine ? PLAN_STATUS[mine.Status][0] : '—', '📋')}
    </div>
    <div class="grid cols-2">
      <div class="card">
        <div class="card-h"><h3>خطة قطاعي</h3>${mine ? `<a class="btn sm primary" href="#/plan/${mine.PlanId}">فتح مساحة العمل</a>` : ''}</div>
        ${mine ? planMini(mine, stats) : emptyBox('لا يوجد قطاع مرتبط بحسابك')}
      </div>
      <div class="card">
        <div class="card-h"><h3>مهامي</h3><a class="sub" href="#/tasks">عرض الكل</a></div>
        ${tasks.slice(0, 6).map(taskRow).join('') || emptyBox('لا توجد مهام 🎉')}
      </div>
    </div>`);
}

async function renderExecHome(cycle) {
  const s = await GET('/api/exec/summary' + (S.cycleId ? `?cycleId=${S.cycleId}` : ''));
  const al = can('reports.view') ? await GET('/api/dashboard/alignment?cycleId=' + s.cycleId) : null;
  setView(`
    ${cycleBar(cycle)}
    <div class="grid cols-3 mb">
      ${stat('اكتمال الخطة السنوية', s.overallCompletion + '<small>%</small>', '📊')}
      ${stat('قطاعات معتمدة', s.sectorsApproved, '✅', 'ok')}
      ${stat('قرارات مطلوبة', s.decisionsRequired, '⚖️', s.decisionsRequired ? 'danger' : 'ok')}
    </div>
    ${al ? `<div class="card mb"><div class="card-h"><h3>المواءمة الاستراتيجية</h3><span class="badge p">${al.alignmentPercentage}%</span></div>
      ${bar(al.alignmentPercentage)}</div>` : ''}
    <div class="card">
      <div class="card-h"><h3>القرارات التي تحتاج توجيهكم</h3><span class="sub">${s.cards.length}</span></div>
      ${s.cards.map(execCard).join('') || emptyBox('لا توجد قرارات معلّقة 🎉')}
    </div>`);
}

function execCard(c) {
  return `<div class="item">
    <div class="it-head"><div><h4>${esc(c.Topic)}</h4><div class="meta"><span><b>القطاع:</b> ${esc(c.SectorName)}</span></div></div>
      <a class="btn sm purple" href="#/decisions/${c.Id}">اتخاذ قرار</a></div>
    <div class="grid cols-2 mt" style="gap:10px">
      <div class="card" style="box-shadow:none;background:var(--ok-bg)"><b>رأي القطاع</b><div class="muted">${esc(c.SectorPosition || '—')}</div></div>
      <div class="card" style="box-shadow:none;background:var(--info-bg)"><b>رأي فريق التخطيط</b><div class="muted">${esc(c.PlanningPosition || '—')}</div></div>
    </div>
    ${c.Recommendation ? `<div class="mt"><b>التوصية:</b> <span class="muted">${esc(c.Recommendation)}</span></div>` : ''}</div>`;
}

// ============ components ============
function stat(k, v, ic, cls) { return `<div class="stat ${cls || ''}"><div class="ic">${ic}</div><div class="k">${k}</div><div class="v">${v}</div></div>`; }
function emptyBox(t) { return `<div class="empty"><div class="big">📭</div>${esc(t)}</div>`; }
function errorBox(e) { return `<div class="card"><div class="empty"><div class="big">⚠️</div>${esc(e.message)}</div></div>`; }
function cycleBar(cycle) {
  if (!cycle) return '';
  const opts = S.cycles.map((c) => `<option value="${c.Id}" ${c.Id === S.cycleId ? 'selected' : ''}>${esc(c.Name)}</option>`).join('');
  return `<div class="card mb" style="padding:12px 18px"><div class="row-between wrap">
    <div class="flex"><span style="font-size:20px">🗂️</span><div><b>${esc(cycle.Name)}</b> ${badge(CYCLE_STATUS, cycle.Status)}
      <div class="soft" style="font-size:12px">تسليم: ${fmtDate(cycle.SubmissionDeadline)} · مراجعة: ${fmtDate(cycle.ReviewDeadline)} · Offsite: ${fmtDate(cycle.OffsiteDate)}</div></div></div>
    <div class="flex"><label class="soft" style="font-size:12px">الدورة</label>
      <select id="cycleSel" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border)">${opts}</select></div>
  </div></div>`;
}
function sectorProgressRow(s) {
  const pct = s.Objectives ? Math.min(100, Math.round((s.Objectives + s.Initiatives) * 8)) : 0;
  return `<div class="mb"><div class="row-between"><a href="#/plan/${s.PlanId}"><b>${esc(s.SectorName)}</b></a>${badge(PLAN_STATUS, s.Status)}</div>
    <div class="mt">${bar(s.Status === 'APPROVED' ? 100 : pct, 'sm')}</div>
    <div class="soft" style="font-size:11.5px;margin-top:4px">${s.Objectives} أهداف · ${s.Initiatives} مبادرات · ${s.OpenComments} ملاحظة مفتوحة</div></div>`;
}
function planMini(p, stats) {
  return `<div class="row-between mb">${badge(PLAN_STATUS, p.Status)}<span class="soft">جولة المراجعة: ${p.CurrentRound}</span></div>
    ${bar(stats ? stats.completion : 0)}
    <div class="grid cols-3 mt" style="gap:8px;text-align:center">
      <div><div class="v" style="font-size:20px;font-weight:800">${stats ? stats.objectives : 0}</div><div class="soft" style="font-size:11px">أهداف</div></div>
      <div><div class="v" style="font-size:20px;font-weight:800">${stats ? stats.initiatives : 0}</div><div class="soft" style="font-size:11px">مبادرات</div></div>
      <div><div class="v" style="font-size:20px;font-weight:800">${stats ? stats.challenges : 0}</div><div class="soft" style="font-size:11px">تحديات</div></div>
    </div>`;
}
function taskRow(t) {
  return `<div class="item" style="padding:11px 14px"><div class="row-between">
    <div><b>${esc(t.Title)}</b><div class="meta"><span>${badge(PRIORITY, t.Priority)}</span>${t.DueDate ? `<span>⏰ ${fmtDate(t.DueDate)}</span>` : ''}</div></div>
    ${taskLink(t)}</div></div>`;
}
function taskLink(t) {
  if (t.Type === 'EXEC_DECISION') return `<a class="btn sm purple" href="#/decisions/${t.EntityId}">مراجعة</a>`;
  if (t.Type === 'REVIEW') return `<a class="btn sm primary" href="#/review/${t.EntityId}">مراجعة</a>`;
  if (persona() === 'sector') return `<a class="btn sm primary" href="#/myplan">فتح خطتي</a>`;
  if (t.EntityType === 'ReviewComment') return `<a class="btn sm" href="#/myplan">فتح</a>`;
  if (t.EntityType === 'SectorPlan') return `<a class="btn sm" href="#/plan/${t.EntityId}">فتح</a>`;
  return '';
}
function commentDonut(cs) {
  const seg = [['محلولة', cs.resolved, 'var(--ok)'], ['بانتظار رد القطاع', cs.pendingSectorResponse, 'var(--danger)'],
    ['بانتظار التخطيط', cs.pendingPlanningReview, 'var(--info)'], ['خلاف', cs.disputed, 'var(--warn)'], ['مُصعّدة', cs.escalated, 'var(--brand-purple)']];
  const total = cs.total || 1;
  let acc = 0; const stops = seg.map(([, n, c]) => { const from = acc / total * 360; acc += n; const to = acc / total * 360; return `${c} ${from}deg ${to}deg`; }).join(',');
  return `<div class="flex" style="gap:18px"><div class="donut" style="width:120px;height:120px;border-radius:50%;background:conic-gradient(${stops});position:relative">
    <div style="position:absolute;inset:24px;background:#fff;border-radius:50%;display:grid;place-items:center"><b style="font-size:22px">${cs.total}</b></div></div>
    <div style="flex:1">${seg.map(([l, n, c]) => `<div class="row-between" style="font-size:12.5px;margin-bottom:4px"><span><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${c};margin-left:6px"></span>${l}</span><b>${n}</b></div>`).join('')}</div></div>`;
}

// ============ MY TASKS ============
async function viewTasks() {
  shell('tasks', 'مهامي');
  try {
    const { tasks } = await GET('/api/my/tasks');
    // For sector users, show their plan's live status at the top of My Tasks.
    let statusBanner = '';
    if (persona() === 'sector' && S.user.sectorId) {
      try {
        const cv = await GET(`/api/cycles/${S.cycleId}`);
        const mine = cv.sectors.find((s) => s.SectorId === S.user.sectorId);
        if (mine) {
          const map = {
            DRAFT: ['info', '📝', 'خطتك مسودة — لم تُرسل بعد', 'أكمل التعبئة ثم اعتمد وأرسل.'],
            SUBMITTED: ['ok', '📤', 'تم إرسال خطتك بنجاح', 'خطتك الآن لدى فريق التخطيط بانتظار المراجعة.'],
            UNDER_REVIEW: ['info', '🔍', 'خطتك قيد المراجعة', 'فريق التخطيط يراجع خطتك حاليًا.'],
            RETURNED: ['warn', '↩️', 'أُعيدت مؤشرات للتعديل', 'عالِج المطلوب في «خطتي» ثم أعد الإرسال.'],
            APPROVED: ['ok', '✅', 'تم اعتماد خطتك', 'مبارك، خطة قطاعك معتمدة.'],
          }[mine.Status] || ['info', 'ℹ️', mine.Status, ''];
          statusBanner = `<div class="banner ${map[0]} big mb"><span class="bi">${map[1]}</span>
            <div style="flex:1"><b>${esc(map[2])}</b><div class="soft">${esc(map[3])}</div></div>
            <a class="btn primary sm" href="#/myplan">فتح خطتي</a></div>`;
        }
      } catch {}
    }
    setView(`<div class="page-head"><div><h1>مهامي</h1><div class="desc">العناصر التي تحتاج إجراءً منك</div></div></div>
      ${statusBanner}
      <div class="card">${tasks.length ? tasks.map(taskRow).join('') : emptyBox('لا توجد مهام حالياً 🎉')}</div>`);
  } catch (e) { setView(errorBox(e)); }
}

// ============ ANNUAL PLAN (cycles) ============
async function viewPlanList() {
  shell('plan', 'الخطة السنوية');
  try {
    const { cycles } = await GET('/api/cycles');
    S.cycles = cycles;
    const rows = await Promise.all(cycles.map(async (c) => ({ c, v: await GET(`/api/cycles/${c.Id}`) })));
    setView(`<div class="page-head"><div><h1>دورات التخطيط</h1><div class="desc">إدارة دورات التخطيط السنوي والقطاعات المشاركة</div></div>
      ${can('cycle.manage') ? `<button class="btn primary" data-act="new-cycle">＋ دورة جديدة</button>` : ''}</div>
      ${rows.map(({ c, v }) => cycleCard(c, v)).join('')}`);
  } catch (e) { setView(errorBox(e)); }
}
function cycleCard(c, v) {
  return `<div class="card mb">
    <div class="row-between wrap mb"><div><h3 style="margin:0">${esc(c.Name)} ${badge(CYCLE_STATUS, c.Status)}</h3>
      <div class="soft" style="font-size:12px">السنة ${c.Year} · تسليم ${fmtDate(c.SubmissionDeadline)} · Offsite ${fmtDate(c.OffsiteDate)}</div></div>
      ${can('cycle.manage') ? `<div class="btn-row">
        <select class="cstatus" data-id="${c.Id}" style="padding:7px 10px;border-radius:8px;border:1px solid var(--border)">
          ${Object.keys(CYCLE_STATUS).map((k) => `<option value="${k}" ${k === c.Status ? 'selected' : ''}>${CYCLE_STATUS[k][0]}</option>`).join('')}
        </select></div>` : ''}</div>
    <div class="table-wrap"><table class="tbl"><thead><tr><th>القطاع</th><th>الحالة</th><th>الجولة</th><th>إرسال</th><th>اعتماد</th><th></th></tr></thead><tbody>
      ${v.sectors.map((s) => `<tr><td><b>${esc(s.NameAr)}</b></td><td>${badge(PLAN_STATUS, s.Status)}</td><td class="num">${s.CurrentRound}</td>
        <td>${fmtDate(s.SubmittedAt)}</td><td>${fmtDate(s.ApprovedAt)}</td>
        <td><a class="btn sm" href="#/plan/${s.PlanId}">فتح</a></td></tr>`).join('')}
    </tbody></table></div></div>`;
}

// ============ SECTORS ============
async function viewSectors() {
  shell('sectors', 'القطاعات');
  try {
    const cv = await GET(`/api/cycles/${S.cycleId}`);
    setView(`${cycleBar(S.cycles.find((c) => c.Id === S.cycleId))}
      <div class="grid cols-3">${cv.sectors.map((s) => `
        <div class="card"><div class="row-between mb"><h3 style="margin:0">${esc(s.NameAr)}</h3>${badge(PLAN_STATUS, s.Status)}</div>
        <div class="soft" style="font-size:12px">${esc(s.Code)} · جولة ${s.CurrentRound}</div>
        <a class="btn primary sm mt" href="#/plan/${s.PlanId}">مساحة العمل</a></div>`).join('')}</div>`);
  } catch (e) { setView(errorBox(e)); }
}

// Refresh whichever plan view the current persona uses.
const refreshPlan = (planId) => (persona() === 'sector' ? viewMyPlan() : viewSectorPlan(planId));

// ============ PLANNING: sector plan (prepare indicators + overview) ============
async function viewSectorPlan(planId) {
  shell('sectors', 'خطة القطاع');
  try {
    const d = await GET(`/api/plans/${planId}`);
    const canPrep = d.stats.editable && can('strategy.manage');   // assign indicators
    const canFull = d.stats.editable && can('plan.edit');         // full CRUD (planning admin)
    const canShare = d.stats.editable && can('plan.view.all');    // hand plan to the sector
    const objCaps = { edit: canPrep || canFull, del: canPrep || canFull };
    const fullCaps = { edit: canFull, del: canFull };
    setView(`
      <div class="page-head"><div><h1>${esc(d.plan.SectorName)} — ${esc(d.plan.CycleName)}</h1>
        <div class="desc">${badge(PLAN_STATUS, d.plan.Status)} · جولة المراجعة ${d.plan.CurrentRound} · اكتمال ${d.stats.completion}% ${d.plan.RaisedToOwner ? '· <span class="badge w">مرفوعة لمسؤول القطاع</span>' : ''}</div></div>
        <div class="btn-row">${canShare ? `<button class="btn" data-act="share-plan" data-id="${planId}">🤝 مشاركة مع القطاع</button>` : ''}${workflowButtons(d.plan)}</div></div>
      ${canFull ? `<div class="banner info mb"><span class="bi">🛠️</span><div><b>صلاحية كاملة على خطة القطاع</b><div class="soft">يمكنك إسناد المؤشرات والإضافة والتعديل والحذف على كل عناصر الخطة، ومشاركتها مع القطاع لاستكمالها.</div></div></div>` : ''}
      <div class="grid cols-4 mb">
        ${stat('اكتمال الخطة', d.stats.completion + '<small>%</small>', '🧭')}
        ${stat('المؤشرات', d.stats.objectives, '📊')}
        ${stat('عليها ملاحظات', d.stats.itemsWithNotes, '💬', d.stats.itemsWithNotes ? 'warn' : '')}
        ${stat('مواءمة استراتيجية', d.stats.alignedObjectives + '/' + d.stats.objectives, '🎯')}
      </div>
      <div class="card mb"><div class="card-h"><h3>المؤشرات / الأهداف السنوية</h3><div class="btn-row">${canPrep ? `<button class="btn sm primary" data-act="add-indicator" data-plan="${planId}">＋ مؤشر مُسند</button>` : ''}${canFull ? `<button class="btn sm" data-act="add" data-kind="objectives" data-plan="${planId}">＋ هدف</button>` : ''}</div></div>
        <div>${d.objectives.map((o) => itemCard('objectives', o, objCaps)).join('') || emptyBox('لا توجد مؤشرات بعد')}</div></div>
      <div class="card"><div class="card-h"><h3>التحديات</h3>${canFull ? `<button class="btn sm primary" data-act="add" data-kind="challenges" data-plan="${planId}">＋ تحدٍّ</button>` : ''}</div>
        <div>${d.challenges.map((o) => itemCard('challenges', o, fullCaps)).join('') || emptyBox('لا توجد تحديات')}</div></div>`);
  } catch (e) { setView(errorBox(e)); }
}

// ============ PLANNING: prepare indicators for all sectors ============
let __prepSel = null;
async function viewPrepare() {
  shell('prepare', 'تجهيز مؤشرات القطاعات');
  try {
    const cv = await GET(`/api/cycles/${S.cycleId}`);
    const plans = await Promise.all(cv.sectors.map((s) =>
      GET(`/api/plans/${s.PlanId}`).then((d) => ({ s, d })).catch(() => ({ s, d: null }))));
    if (!__prepSel || !cv.sectors.some((s) => s.SectorId === __prepSel)) __prepSel = cv.sectors[0] && cv.sectors[0].SectorId;
    const sel = plans.find((p) => p.s.SectorId === __prepSel) || plans[0];

    const counts = (d) => {
      const o = (d && d.objectives) || [];
      return { total: o.length, assigned: o.filter((x) => x.Origin === 'PLANNING').length, filled: o.filter((x) => x.AnnualTarget).length, need: o.filter((x) => !x.AnnualTarget).length };
    };

    // overview cards (one per sector)
    const cards = plans.map(({ s, d }) => {
      const c = counts(d);
      const ready = c.total ? Math.round((c.filled / c.total) * 100) : 0;
      const active = s.SectorId === __prepSel;
      return `<button class="prep-card ${active ? 'on' : ''}" data-act="prep-select" data-sector="${s.SectorId}">
        <div class="row-between"><b>${esc(s.NameAr)}</b>${badge(PLAN_STATUS, s.Status)}</div>
        <div class="flex wrap" style="gap:6px;margin:8px 0"><span class="badge n">${c.total} مؤشر</span><span class="badge b">${c.assigned} مُسند</span>${c.need ? `<span class="badge w">${c.need} بحاجة تعبئة</span>` : `<span class="badge g">مكتمل</span>`}</div>
        ${bar(ready, 'sm')}</button>`;
    }).join('');

    const editable = sel && sel.d && sel.d.stats.editable;
    const planId = sel && sel.s.PlanId;
    const objs = (sel && sel.d && sel.d.objectives) || [];

    setView(`${cycleBar(S.cycles.find((c) => c.Id === S.cycleId))}
      <div class="banner info mb"><span class="bi">🧭</span><div><b>تجهيز مؤشرات القطاعات</b>
        <div class="soft">أسنِد المؤشرات لكل قطاع من مكان واحد. تظهر للقطاع في «خطتي» ليُعبّئ خط الأساس والمستهدف.</div></div></div>

      <div class="prep-grid mb">${cards}</div>

      ${sel ? `<div class="card"><div class="card-h">
          <h3>مؤشرات: ${esc(sel.s.NameAr)} <span class="soft" style="font-size:12px">(${objs.length})</span></h3>
          <div class="btn-row">
            ${editable ? `<button class="btn sm primary" data-act="prep-add" data-plan="${planId}">＋ إسناد مؤشر</button>` : `<span class="badge n">غير قابلة للتعديل (${PLAN_STATUS[sel.s.Status][0]})</span>`}
            ${editable ? `<button class="btn sm" data-act="prep-share" data-plan="${planId}">🤝 مشاركة مع القطاع</button>` : ''}
            <a class="btn sm ghost" href="#/plan/${planId}">فتح الخطة كاملة ↗</a>
          </div></div>
        <div class="table-wrap"><table class="tbl"><thead><tr><th>المؤشر</th><th>المصدر</th><th>خط الأساس</th><th>المستهدف</th><th>الوحدة</th><th>الحالة</th><th></th></tr></thead><tbody>
        ${objs.length ? objs.map((o) => `<tr>
          <td><b>${esc(o.Title)}</b></td>
          <td>${o.Origin === 'PLANNING' ? '<span class="badge b">مُسند</span>' : '<span class="badge n">من القطاع</span>'}</td>
          <td>${esc(o.Baseline || '—')}</td>
          <td>${esc(o.AnnualTarget || '—')}</td>
          <td>${esc(o.MeasurementUnit || '—')}</td>
          <td>${o.AnnualTarget ? '<span class="badge g">مكتمل</span>' : '<span class="badge w">بانتظار القطاع</span>'}</td>
          <td>${editable && o.Origin === 'PLANNING' ? `<button class="btn sm" data-act="prep-edit" data-id="${o.Id}">تعديل</button> <button class="btn sm danger" data-act="prep-del" data-id="${o.Id}">حذف</button>` : ''}</td>
        </tr>`).join('') : `<tr><td colspan="7">${emptyBox('لا مؤشرات — أسنِد أول مؤشر لهذا القطاع')}</td></tr>`}
        </tbody></table></div></div>` : emptyBox('لا توجد قطاعات في هذه الدورة')}`);
  } catch (e) { setView(errorBox(e)); }
}

// ============ SECTOR: guided "خطتي" workspace ============
async function viewMyPlan() {
  shell('myplan', 'خطتي');
  try {
    const cv = await GET(`/api/cycles/${S.cycleId}`);
    const mine = cv.sectors.find((s) => s.SectorId === S.user.sectorId) || cv.sectors[0];
    if (!mine) return setView(`<div class="card">${emptyBox('لا يوجد قطاع مرتبط بحسابك')}</div>`);
    const d = await GET(`/api/plans/${mine.PlanId}`);
    const { comments } = await GET(`/api/comments?planId=${mine.PlanId}`);
    const byEntity = {}; comments.forEach((c) => { (byEntity[`${c.EntityType}#${c.EntityId}`] ||= []).push(c); });
    const openComments = comments.filter((c) => ['OPEN', 'RESPONDED', 'DISPUTED'].includes(c.Status));

    const p = d.plan;
    const returned = p.Status === 'RETURNED';
    const editable = d.stats.editable && can('plan.edit');   // can touch the plan now
    const canSubmit = d.stats.editable && can('plan.submit');
    const untargeted = d.objectives.filter((o) => !o.AnnualTarget).length;
    const planId = mine.PlanId;
    const role = 'منسق القطاع';
    // Partial return: only flagged indicators are editable while RETURNED.
    const objEditable = (o) => editable && (!returned || o.NeedsRevision);
    const flaggedCount = d.objectives.filter((o) => o.NeedsRevision).length;

    let banner, cls;
    if (p.Status === 'SUBMITTED' || p.Status === 'UNDER_REVIEW') { cls = 'info'; banner = { icon: '🔍', title: 'خطتك مُرسلة وقيد المراجعة لدى فريق التخطيط', desc: 'لا يمكن التعديل الآن. سيصلك إشعار عند وجود ملاحظات أو عند الاعتماد.' }; }
    else if (p.Status === 'APPROVED') { cls = 'ok'; banner = { icon: '✅', title: 'تم اعتماد خطتك', desc: 'خطة القطاع معتمدة من فريق التخطيط. شكرًا لكم.' }; }
    else if (returned) { cls = 'warn'; banner = { icon: '↩️', title: `أُعيد ${flaggedCount} مؤشر للتعديل`, desc: 'المطلوب تعديل المؤشرات المميّزة فقط ومعالجة ملاحظاتها، ثم إعادة الإرسال. باقي المؤشرات مقفولة.' }; }
    else { cls = 'info'; banner = { icon: '📝', title: 'جهّز خطة قطاعك', desc: 'عبّئ المؤشرات (خط الأساس والمستهدف والبيانات) وأضِف التحديات، ثم اعتمد وأرسل للتخطيط.' }; }

    const stepNames = S.settings.steps || ['تعبئة المؤشرات', 'مراجعة الملاحظات', 'الإرسال'];
    const stepDone = [d.objectives.length > 0 && untargeted === 0, openComments.length === 0, ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED'].includes(p.Status)];
    const steps = stepNames.map((t, i) => ({ n: String(i + 1), t, done: !!stepDone[i] }));

    const primary = canSubmit
      ? `<button class="btn primary lg" data-act="submit-plan" data-id="${planId}">📤 اعتماد وإرسال ${returned ? 'التعديلات' : ''} للتخطيط</button>`
      : (can('plan.view.own') ? `<span class="soft" style="font-size:12.5px">لديك صلاحية اطّلاع فقط.</span>` : '');

    setView(`
      <div class="banner ${cls} big mb"><span class="bi">${banner.icon}</span>
        <div style="flex:1"><b>${esc(banner.title)}</b><div class="soft">${esc(banner.desc)}</div></div>
        <div class="center">${badge(PLAN_STATUS, p.Status)}<div class="soft" style="font-size:11px;margin-top:4px">دورك: ${esc(role)}</div></div></div>

      <div class="grid cols-4 mb">
        ${stat('اكتمال خطتي', d.stats.completion + '<small>%</small>', '🧭')}
        ${stat(returned ? 'مؤشرات مطلوب تعديلها' : 'مؤشرات بحاجة تعبئة', returned ? flaggedCount : untargeted, '📝', (returned ? flaggedCount : untargeted) ? 'warn' : 'ok')}
        ${stat('ملاحظات تحتاج معالجة', openComments.length, '💬', openComments.length ? 'warn' : 'ok')}
        ${stat('جولة المراجعة', p.CurrentRound, '🔁')}
      </div>

      <div class="card mb"><div class="row-between wrap">
        <div class="stepper">${steps.map((s) => `<div class="step ${s.done ? 'done' : ''}"><span class="sn">${s.done ? '✓' : s.n}</span>${s.t}</div>`).join('<span class="sarrow">‹</span>')}</div>
        <div>${primary}</div></div>
        <div class="mt">${bar(d.stats.completion)}</div>
      </div>

      <div class="card mb"><div class="card-h"><h3>① المؤشرات</h3>${editable && !returned ? `<button class="btn sm primary" data-act="add" data-kind="objectives" data-plan="${planId}">＋ إضافة مؤشر</button>` : ''}</div>
        ${d.objectives.length ? d.objectives.map((o) => sectorIndicator(o, objEditable(o), byEntity, returned)).join('') : emptyBox('لا توجد مؤشرات مُسندة بعد')}</div>

      <div class="card"><div class="card-h"><h3>② التحديات</h3>${editable && !returned ? `<button class="btn sm primary" data-act="add" data-kind="challenges" data-plan="${planId}">＋ تحدٍّ</button>` : ''}</div>
        ${d.challenges.length ? d.challenges.map((o) => sectorItem('challenges', o, editable && !returned, byEntity)).join('') : emptyBox('لا توجد تحديات')}</div>`);
  } catch (e) { setView(errorBox(e)); }
}

const ENTITY_AR = (t) => ({ AnnualObjective: 'مؤشر', Initiative: 'مبادرة', Challenge: 'تحدٍّ', Dependency: 'اعتمادية' }[t] || t);

// Rich indicator card for the sector.
function sectorIndicator(o, editable, byEntity, returned) {
  const cs = byEntity[`AnnualObjective#${o.Id}`] || [];
  const need = !o.AnnualTarget;
  const origin = o.Origin === 'PLANNING' ? `<span class="badge b">مُسند من التخطيط</span>` : `<span class="badge n">مضاف من القطاع</span>`;
  const revise = returned && o.NeedsRevision ? '<span class="badge r">مطلوب تعديله</span>' : (returned ? '<span class="badge n">مقفول</span>' : '');
  const canDel = editable && o.Origin !== 'PLANNING' && !returned;
  const pol = o.Polarity === 'DESC' ? 'تنازلي' : 'تصاعدي';
  const q = [o.Q1Target, o.Q2Target, o.Q3Target, o.Q4Target];
  return `<div class="item ${(need && !returned) || (returned && o.NeedsRevision) ? 'need-fill' : ''}">
    <div class="it-head"><div><h4>${esc(o.Title)} ${origin} ${revise} ${need ? '<span class="badge w">بحاجة تعبئة</span>' : '<span class="badge g">مكتمل</span>'}</h4>
      <div class="meta">
        <span><b>الأساس:</b> ${esc(o.Baseline || '—')}</span>
        <span><b>المستهدف:</b> ${esc(o.AnnualTarget || '—')}</span>
        <span><b>المحقق:</b> ${esc(o.Achieved || '—')}</span>
        <span><b>الوحدة:</b> ${esc(o.Unit || o.MeasurementUnit || '—')}</span>
        <span><b>القطبية:</b> ${pol}${o.Cumulative ? ' · تراكمي' : ''}</span>
      </div>
      ${q.some(Boolean) ? `<div class="meta"><span><b>الأرباع:</b> ${q.map((x, i) => `ر${i + 1}: ${esc(x || '—')}`).join(' · ')}</span></div>` : ''}
      ${o.OwnerName || o.GeneralAdminName || o.AdminName ? `<div class="meta"><span><b>المالك:</b> ${esc([o.GeneralAdminName, o.AdminName].filter(Boolean).join(' › ') || '—')}</span></div>` : ''}
    </div>
    <div class="btn-row">
      <button class="btn sm ghost" data-act="timeline" data-type="AnnualObjective" data-id="${o.Id}">⏱</button>
      ${editable ? `<button class="btn sm primary" data-act="fill-obj" data-id="${o.Id}">${need ? '✎ تعبئة' : 'تعديل'}</button>` : ''}
      ${canDel ? `<button class="btn sm danger" data-act="del" data-kind="objectives" data-id="${o.Id}">حذف</button>` : ''}
    </div></div>
    ${cs.length ? `<div class="thread">${cs.map((c) => commentThread(c, true)).join('')}</div>` : ''}
  </div>`;
}
function sectorItem(kind, it, editable, byEntity) {
  const cs = byEntity[`${entityType(kind)}#${it.Id}`] || [];
  const base = itemCard(kind, it, { edit: editable, del: editable });
  if (!cs.length) return base;
  return base.replace('</div></div></div>', `</div></div><div class="thread">${cs.map((c) => commentThread(c, true)).join('')}</div></div>`);
}

function workflowButtons(p) {
  const b = [];
  if (['DRAFT', 'RETURNED'].includes(p.Status) && can('plan.submit') && S.user.sectorId === p.SectorId)
    b.push(`<button class="btn primary" data-act="submit-plan" data-id="${p.Id}">📤 اعتماد وإرسال للمراجعة</button>`);
  if (p.Status === 'SUBMITTED' && can('review.resolve')) b.push(`<button class="btn" data-act="start-review" data-id="${p.Id}">بدء المراجعة</button>`);
  if (['SUBMITTED', 'UNDER_REVIEW'].includes(p.Status) && can('review.return')) b.push(`<button class="btn danger" data-act="return-plan" data-id="${p.Id}">↩︎ إعادة مؤشرات محددة</button>`);
  if (['DRAFT', 'RETURNED', 'SUBMITTED'].includes(p.Status) && can('plan.view.all') && can('review.return')) b.push(`<button class="btn" data-act="recall-plan" data-id="${p.Id}">⤵︎ سحب من القطاع</button>`);
  if (['SUBMITTED', 'UNDER_REVIEW'].includes(p.Status) && can('plan.approve')) b.push(`<button class="btn primary" data-act="approve-plan" data-id="${p.Id}">✔ اعتماد الخطة</button>`);
  if (p.Status === 'APPROVED' && can('plan.approve')) b.push(`<button class="btn ghost" data-act="reopen-plan" data-id="${p.Id}">إعادة فتح</button>`);
  if (['SUBMITTED', 'UNDER_REVIEW', 'RETURNED'].includes(p.Status) && can('review.comment')) b.push(`<a class="btn purple" href="#/review/${p.Id}">🔎 غرفة المراجعة</a>`);
  return b.join('');
}

function itemCard(kind, it, caps) {
  if (typeof caps === 'boolean') caps = { edit: caps, del: caps };
  caps = caps || {};
  const label = kind === 'initiatives' ? it.Name : it.Title;
  const aligned = it.StrategicObjectiveId ? `<span class="badge g">مرتبط بالاستراتيجية</span>` : `<span class="badge w">غير مرتبط</span>`;
  let origin = '', needFill = '';
  if (kind === 'objectives') {
    origin = it.Origin === 'PLANNING' ? `<span class="badge b">مُسند من التخطيط</span>` : `<span class="badge n">مضاف من القطاع</span>`;
    if (!it.AnnualTarget) needFill = `<span class="badge w">بحاجة لتعبئة المستهدف</span>`;
  }
  let meta = '';
  if (kind === 'objectives') meta = `<span><b>المستهدف:</b> ${esc(it.AnnualTarget || '—')}</span><span><b>الأساس:</b> ${esc(it.Baseline || '—')}</span><span><b>الوحدة:</b> ${esc(it.MeasurementUnit || '—')}</span><span><b>الاستحقاق:</b> ${fmtDate(it.DueDate)}</span>`;
  if (kind === 'initiatives') meta = `<span>${badge(PRIORITY, it.Priority)}</span><span><b>المستهدف:</b> ${esc(it.Target || '—')}</span><span><b>الميزانية:</b> ${money(it.BudgetEstimate)}</span>`;
  if (kind === 'challenges') meta = `<span><b>الأثر:</b> ${esc(it.Impact || '—')}</span>${it.RequiresExecutiveDecision ? '<span class="badge r">يحتاج قرار تنفيذي</span>' : ''}`;
  const off = (kind !== 'objectives' && can('offsite.manage')) ? `<button class="btn sm ghost" data-act="offsite-flag" data-kind="${kind}" data-id="${it.Id}" data-flag="${it.DiscussInOffsite ? 0 : 1}">${it.DiscussInOffsite ? '★ في الـOffsite' : '☆ للـOffsite'}</button>` : '';
  return `<div class="item ${needFill ? 'need-fill' : ''}"><div class="it-head">
    <div><h4>${esc(label)} ${aligned} ${origin} ${needFill}</h4><div class="soft" style="font-size:12.5px">${esc(it.Description || '')}</div>
      <div class="meta">${meta}</div></div>
    <div class="btn-row">
      <button class="btn sm ghost" data-act="timeline" data-type="${entityType(kind)}" data-id="${it.Id}">⏱</button>
      ${off}
      ${caps.edit ? `<button class="btn sm" data-act="edit" data-kind="${kind}" data-id="${it.Id}">تعديل</button>` : ''}
      ${caps.del ? `<button class="btn sm danger" data-act="del" data-kind="${kind}" data-id="${it.Id}">حذف</button>` : ''}
    </div></div></div>`;
}
const entityType = (kind) => ({ objectives: 'AnnualObjective', initiatives: 'Initiative', challenges: 'Challenge', dependencies: 'Dependency' }[kind]);

// ============ REVIEW ROOM ============
async function viewReview() {
  shell('review', 'غرفة المراجعة');
  try {
    const cv = await GET(`/api/cycles/${S.cycleId}`);
    const cs = await GET('/api/comments-summary?cycleId=' + S.cycleId);
    const submitted = cv.sectors.filter((s) => ['SUBMITTED', 'UNDER_REVIEW', 'RETURNED'].includes(s.Status));
    setView(`${cycleBar(S.cycles.find((c) => c.Id === S.cycleId))}
      <div class="grid cols-4 mb">
        ${stat('إجمالي الملاحظات', cs.total, '💬')}
        ${stat('محلولة', cs.resolved, '✅', 'ok')}
        ${stat('خلاف', cs.disputed, '⚡', cs.disputed ? 'warn' : '')}
        ${stat('مُصعّدة', cs.escalated, '⚖️', cs.escalated ? 'danger' : '')}
      </div>
      <div class="card"><div class="card-h"><h3>خطط بانتظار/قيد المراجعة</h3></div>
      ${submitted.length ? submitted.map((s) => `<div class="item"><div class="row-between">
        <div><b>${esc(s.NameAr)}</b> ${badge(PLAN_STATUS, s.Status)}<div class="soft" style="font-size:12px">جولة ${s.CurrentRound} · أُرسلت ${fmtDate(s.SubmittedAt)}</div></div>
        <a class="btn primary sm" href="#/review/${s.PlanId}">فتح للمراجعة</a></div></div>`).join('') : emptyBox('لا توجد خطط مُرسلة بعد')}
      </div>`);
  } catch (e) { setView(errorBox(e)); }
}

async function viewReviewPlan(planId) {
  shell('review', 'مراجعة خطة قطاع');
  try {
    const d = await GET(`/api/plans/${planId}`);
    const { comments } = await GET(`/api/comments?planId=${planId}`);
    const byEntity = {};
    comments.forEach((c) => { (byEntity[`${c.EntityType}#${c.EntityId}`] ||= []).push(c); });
    const section = (kind, items) => items.map((it) => reviewItem(kind, it, planId, byEntity)).join('') || emptyBox('لا عناصر');
    setView(`
      <div class="page-head"><div><h1>مراجعة: ${esc(d.plan.SectorName)}</h1>
        <div class="desc">${badge(PLAN_STATUS, d.plan.Status)} · جولة ${d.plan.CurrentRound}</div></div>
        <div class="btn-row">${workflowButtons(d.plan)}</div></div>
      <div class="card mb"><div class="card-h"><h3>المؤشرات</h3></div>${section('objectives', d.objectives)}</div>
      <div class="card"><div class="card-h"><h3>التحديات</h3></div>${section('challenges', d.challenges)}</div>`);
  } catch (e) { setView(errorBox(e)); }
}

function reviewItem(kind, it, planId, byEntity) {
  const type = entityType(kind);
  const label = kind === 'initiatives' ? it.Name : it.Title;
  const key = `${type}#${it.Id}`;
  const cs = byEntity[key] || [];
  const isSector = S.user.sectorId === it.SectorId;
  return `<div class="item">
    <div class="it-head"><div><h4>${esc(label)}</h4>
      <div class="meta">${kind === 'objectives' ? `المستهدف: ${esc(it.AnnualTarget || '—')}` : kind === 'initiatives' ? `المستهدف: ${esc(it.Target || '—')} · ${PRIORITY[it.Priority][0]}` : `الأثر: ${esc(it.Impact || '—')}`}</div></div>
      ${can('review.comment') && !isSector ? `<button class="btn sm purple" data-act="add-comment" data-plan="${planId}" data-type="${type}" data-id="${it.Id}" data-label="${esc(label)}">＋ ملاحظة</button>` : ''}</div>
    ${cs.length ? `<div class="thread">${cs.map((c) => commentThread(c, isSector)).join('')}</div>` : ''}
  </div>`;
}

function commentThread(c, isSector) {
  const responses = (c.responses || []).map((r) => `<div class="bubble sector"><div class="who">القطاع — ${esc(r.AuthorName || '')} · ${fmtDT(r.CreatedAt)}</div>${esc(r.Body)}</div>`).join('');
  const actions = [];
  if (isSector && ['OPEN', 'RESPONDED', 'DISPUTED'].includes(c.Status)) actions.push(`<button class="btn sm" data-act="respond" data-id="${c.Id}">رد</button>`);
  if (can('review.resolve') && !isSector) {
    actions.push(`<button class="btn sm" data-act="cstatus" data-id="${c.Id}" data-s="RESOLVED">✔ حل</button>`);
    actions.push(`<button class="btn sm" data-act="cstatus" data-id="${c.Id}" data-s="DISPUTED">⚡ خلاف</button>`);
  }
  if (can('escalation.manage') && ['DISPUTED', 'OPEN', 'RESPONDED'].includes(c.Status)) actions.push(`<button class="btn sm purple" data-act="escalate" data-id="${c.Id}" data-label="${esc(c.FieldRef || '')}">تصعيد</button>`);
  return `<div class="mb">
    <div class="row-between"><div class="bubble planning" style="flex:1"><div class="who">فريق التخطيط — ${esc(c.AuthorName || '')}${c.FieldRef ? ' · الحقل: ' + esc(c.FieldRef) : ''} · ${fmtDT(c.CreatedAt)}</div>${esc(c.Body)}</div>
      <div style="margin-right:8px">${badge(COMMENT_STATUS, c.Status)}</div></div>
    ${responses}
    <div class="btn-row" style="margin-top:4px">${actions.join('')}</div></div>`;
}

// ============ STRATEGIC ALIGNMENT (+ strategy management) ============
async function viewAlignment() {
  shell('alignment', 'المواءمة الاستراتيجية');
  try {
    const a = await GET('/api/dashboard/alignment?cycleId=' + S.cycleId);
    const manage = can('strategy.manage');
    const tree = S.strategy.tree || [];
    setView(`${cycleBar(S.cycles.find((c) => c.Id === S.cycleId))}
      <div class="grid cols-3 mb">
        ${stat('نسبة المواءمة', a.alignmentPercentage + '<small>%</small>', '🎯')}
        ${stat('أهداف بلا مؤشرات', a.objectivesWithoutInitiatives.length, '🕳️', a.objectivesWithoutInitiatives.length ? 'warn' : 'ok')}
        ${stat('مؤشرات غير مرتبطة', a.unalignedInitiatives, '🔌', a.unalignedInitiatives ? 'warn' : 'ok')}
      </div>
      ${manage ? `<div class="card mb"><div class="card-h"><h3>إدارة الهيكل الاستراتيجي</h3><button class="btn sm primary" data-act="add-pillar">＋ ركيزة</button></div>
        <div class="soft mb" style="font-size:12.5px">ركائز ← أهداف ← مؤشرات. تُستخدم في ربط خطط القطاعات.</div>
        ${tree.map((p) => `<div class="item"><div class="row-between"><div><b>${esc(p.NameAr)}</b> <span class="badge n">ركيزة</span></div>
          <button class="btn sm" data-act="add-sobjective" data-pillar="${p.Id}">＋ هدف</button></div>
          ${(p.objectives || []).map((o) => `<div class="row-between" style="padding:6px 10px;border-top:1px solid var(--surface-2)"><div>◦ ${esc(o.NameAr)}</div>
            <button class="btn sm ghost" data-act="add-kpi" data-obj="${o.Id}">＋ مؤشر</button></div>`).join('')}
        </div>`).join('')}</div>` : ''}
      <div class="card"><div class="card-h"><h3>مواءمة الأهداف الاستراتيجية بخطط القطاعات</h3></div>
        <div class="table-wrap"><table class="tbl"><thead><tr><th>الهدف الاستراتيجي</th><th>مؤشرات مرتبطة</th><th>قطاعات</th><th>الحالة</th></tr></thead><tbody>
        ${a.objectives.map((o) => `<tr><td><b>${esc(o.NameAr)}</b></td><td class="num">${o.annualObjectives}</td><td class="num">${o.sectors}</td>
          <td>${o.initiatives ? '<span class="badge g">مغطّى</span>' : '<span class="badge r">بلا مؤشرات</span>'}</td></tr>`).join('')}
        </tbody></table></div></div>`);
  } catch (e) { setView(errorBox(e)); }
}

// ============ CHALLENGES ============
async function viewChallenges() {
  shell('challenges', 'التحديات');
  try {
    const { items } = await GET('/api/challenges');
    const sectorName = (id) => (S.sectors.find((s) => s.Id === id) || {}).NameAr || '';
    setView(`<div class="page-head"><div><h1>التحديات</h1><div class="desc">تحديات القطاعات ومتطلبات الدعم والقرارات</div></div></div>
      <div class="card"><div class="table-wrap"><table class="tbl"><thead><tr><th>التحدي</th><th>القطاع</th><th>الأثر</th><th>الحل المقترح</th><th>قرار تنفيذي</th><th>الحالة</th></tr></thead><tbody>
      ${items.map((c) => `<tr><td><b>${esc(c.Title)}</b></td><td>${esc(sectorName(c.SectorId))}</td><td>${esc(c.Impact || '—')}</td>
        <td>${esc(c.ProposedSolution || '—')}</td><td>${c.RequiresExecutiveDecision ? '<span class="badge r">نعم</span>' : '<span class="badge n">لا</span>'}</td>
        <td>${badge({ OPEN: ['مفتوح', 'w'], RESOLVED: ['منجز', 'g'] }, c.Status)}</td></tr>`).join('') || `<tr><td colspan="6">${emptyBox('لا توجد تحديات')}</td></tr>`}
      </tbody></table></div></div>`);
  } catch (e) { setView(errorBox(e)); }
}

// ============ DEPENDENCIES ============
async function viewDependencies() {
  shell('dependencies', 'الاعتماديات');
  try {
    const { items } = await GET('/api/dependencies?cycleId=' + S.cycleId);
    const sectorName = (id) => (S.sectors.find((s) => s.Id === id) || {}).NameAr || '';
    setView(`${cycleBar(S.cycles.find((c) => c.Id === S.cycleId))}
      <div class="page-head"><div><h1>الاعتماديات بين القطاعات</h1><div class="desc">Dependency Tracker</div></div>
        ${can('plan.edit') ? `<button class="btn primary" data-act="add-dep">＋ اعتمادية</button>` : ''}</div>
      <div class="card"><div class="table-wrap"><table class="tbl"><thead><tr><th>القطاع الطالب</th><th>القطاع الداعم</th><th>الوصف</th><th>مطلوب بحلول</th><th>الحالة</th></tr></thead><tbody>
      ${items.map((d) => `<tr><td>${esc(sectorName(d.RequestingSectorId))}</td><td><b>${esc(sectorName(d.SupportingSectorId))}</b></td>
        <td>${esc(d.Description)}</td><td>${fmtDate(d.RequiredByDate)}</td><td>${badge(DEP_STATUS, d.Status)}</td></tr>`).join('') || `<tr><td colspan="5">${emptyBox('لا توجد اعتماديات')}</td></tr>`}
      </tbody></table></div></div>`);
  } catch (e) { setView(errorBox(e)); }
}

// ============ DECISIONS ============
async function viewDecisions() {
  shell('decisions', 'القرارات والتصعيد');
  try {
    const { decisions } = await GET('/api/decisions');
    setView(`<div class="page-head"><div><h1>حالات القرار والتصعيد</h1><div class="desc">Decision Cases & Executive Decisions</div></div></div>
      <div class="card">${decisions.length ? decisions.map((d) => `<div class="item"><div class="row-between">
        <div><h4>${esc(d.Topic)} ${badge(CASE_STATUS, d.Status)}</h4><div class="soft" style="font-size:12px">القطاع: ${esc(d.SectorName)}</div></div>
        <a class="btn sm ${d.Status === 'ESCALATED' ? 'purple' : ''}" href="#/decisions/${d.Id}">${d.Status === 'ESCALATED' && can('executive.decide') ? 'اتخاذ قرار' : 'عرض'}</a></div></div>`).join('') : emptyBox('لا توجد حالات قرار')}</div>`);
  } catch (e) { setView(errorBox(e)); }
}

async function viewDecisionCase(id) {
  shell('decisions', 'حالة قرار');
  try {
    const { decisionCase: dc, decisions, timeline } = await GET(`/api/decisions/${id}`);
    const canDecide = can('executive.decide') && dc.Status === 'ESCALATED';
    setView(`<div class="page-head"><div><h1>${esc(dc.Topic)}</h1><div class="desc">${badge(CASE_STATUS, dc.Status)} · القطاع: ${esc(dc.SectorName)}</div></div>
      <a class="btn ghost" href="#/decisions">← رجوع</a></div>
      <div class="grid cols-2 mb">
        <div class="card" style="background:var(--ok-bg)"><h3>رأي القطاع</h3><p>${esc(dc.SectorPosition || '—')}</p><div class="soft">${esc(dc.SectorJustification || '')}</div></div>
        <div class="card" style="background:var(--info-bg)"><h3>رأي فريق التخطيط</h3><p>${esc(dc.PlanningPosition || '—')}</p><div class="soft">${esc(dc.PlanningJustification || '')}</div></div>
      </div>
      <div class="card mb"><dl class="kv"><dt>الأثر</dt><dd>${esc(dc.Impact || '—')}</dd><dt>التوصية</dt><dd>${esc(dc.Recommendation || '—')}</dd></dl></div>
      ${decisions.length ? `<div class="card mb"><h3>القرار الصادر</h3>${decisions.map((d) => `<div class="item"><b>${DECISION_LABEL[d.Decision] || d.Decision}</b><div class="muted">${esc(d.Comment || '')}</div><div class="soft" style="font-size:11.5px">${esc(d.DecidedByName || '')} · ${fmtDT(d.DecidedAt)}</div></div>`).join('')}</div>` : ''}
      ${canDecide ? `<div class="card mb"><h3>إصدار القرار التنفيذي</h3>
        <div class="btn-row mb">
          <button class="btn purple" data-act="decide" data-id="${id}" data-d="APPROVE_SECTOR">اعتماد رأي القطاع</button>
          <button class="btn purple" data-act="decide" data-id="${id}" data-d="APPROVE_PLANNING">اعتماد توصية التخطيط</button>
          <button class="btn" data-act="decide" data-id="${id}" data-d="REQUEST_MODIFICATION">طلب تعديل</button>
          <button class="btn" data-act="decide" data-id="${id}" data-d="OTHER">توجيه آخر</button>
        </div></div>` : ''}
      <div class="card"><h3>السجل الزمني</h3><div class="timeline">${(timeline || []).map(tlItem).join('') || emptyBox('لا يوجد سجل')}</div></div>`);
  } catch (e) { setView(errorBox(e)); }
}
function tlItem(t) { return `<div class="tl-item"><div class="tt">${esc(t.Event)}</div>${t.Detail ? `<div class="td">${esc(t.Detail)}</div>` : ''}<div class="tm">${esc(t.UserName || '')} · ${fmtDT(t.CreatedAt)}</div></div>`; }

// ============ OFFSITE ============
async function viewOffsite() {
  shell('offsite', 'Offsite Planning Room');
  try {
    const o = await GET('/api/offsite?cycleId=' + S.cycleId);
    setView(`${cycleBar(S.cycles.find((c) => c.Id === S.cycleId))}
      <div class="page-head"><div><h1>غرفة تخطيط الـOffsite</h1><div class="desc">مخرجات تنفيذية جاهزة للنقاش</div></div>
        <div class="btn-row"><button class="btn" data-act="collect-offsite">↻ تجميع العناصر المحددة</button>
        <button class="btn primary" data-act="add-offsite">＋ موضوع</button></div></div>
      <div class="grid cols-3 mb">
        ${stat('مواضيع النقاش', o.topics.length, '🗓️')}
        ${stat('مبادرات محددة', o.flaggedInitiatives.length, '⭐')}
        ${stat('تحديات محددة', o.flaggedChallenges.length, '⚠️')}
      </div>
      <div class="card">${o.topics.length ? o.topics.map(offsiteTopic).join('') : emptyBox('لا توجد مواضيع — استخدم «تجميع العناصر المحددة»')}</div>`);
  } catch (e) { setView(errorBox(e)); }
}
function offsiteTopic(t) {
  const src = { INITIATIVE: 'مبادرة', CHALLENGE: 'تحدٍّ', DECISION: 'قرار', MANUAL: 'يدوي' }[t.Source] || t.Source;
  return `<div class="item"><div class="it-head"><div><h4>${esc(t.Topic)} <span class="badge p">${src}</span> ${badge({ PROPOSED: ['مقترح', 'n'], DISCUSSED: ['نوقش', 'b'], DECIDED: ['تم القرار', 'g'] }, t.Status)}</h4>
    <div class="soft" style="font-size:12.5px">${esc(t.Background || '')}</div>
    ${t.FinalDecision ? `<div class="mt"><b>القرار النهائي:</b> ${esc(t.FinalDecision)} ${t.ActionOwnerName ? '· المالك: ' + esc(t.ActionOwnerName) : ''} ${t.DueDate ? '· ' + fmtDate(t.DueDate) : ''}</div>` : ''}</div>
    ${can('offsite.manage') ? `<button class="btn sm purple" data-act="offsite-decide" data-id="${t.Id}">تسجيل قرار</button>` : ''}</div></div>`;
}

// ============ REPORTS ============
async function viewReports() {
  shell('reports', 'التقارير');
  try {
    const d = await GET('/api/dashboard/planning?cycleId=' + S.cycleId);
    const cs = await GET('/api/comments-summary?cycleId=' + S.cycleId);
    setView(`${cycleBar(S.cycles.find((c) => c.Id === S.cycleId))}
      <div class="grid cols-4 mb">
        ${stat('التقدم العام', d.overallProgress + '<small>%</small>', '📈')}
        ${stat('ملاحظات محلولة', cs.resolved, '✅', 'ok')}
        ${stat('متأخرات', d.overdue.length, '⏰', d.overdue.length ? 'danger' : 'ok')}
        ${stat('قرارات مُصعّدة', d.escalatedDecisions, '⚖️')}
      </div>
      <div class="card mb"><div class="card-h"><h3>لوحة التخطيط حسب القطاع</h3>
        <a class="btn sm" data-act="export-offsite" href="javascript:void(0)">⬇︎ تصدير بيانات الـOffsite (JSON)</a></div>
        <div class="table-wrap"><table class="tbl"><thead><tr><th>القطاع</th><th>الحالة</th><th>أهداف</th><th>مبادرات</th><th>ملاحظات مفتوحة</th></tr></thead><tbody>
        ${d.sectors.map((s) => `<tr><td><b>${esc(s.SectorName)}</b></td><td>${badge(PLAN_STATUS, s.Status)}</td><td class="num">${s.Objectives}</td><td class="num">${s.Initiatives}</td><td class="num">${s.OpenComments}</td></tr>`).join('')}
        </tbody></table></div></div>
      ${d.overdue.length ? `<div class="card"><div class="card-h"><h3>عناصر متأخرة</h3></div>${d.overdue.map((o) => `<div class="row-between item" style="padding:10px 14px"><b>${esc(o.SectorName)}</b><span class="badge r">تجاوز ${fmtDate(o.SubmissionDeadline)}</span></div>`).join('')}</div>` : ''}`);
  } catch (e) { setView(errorBox(e)); }
}

// ============ SETTINGS (full admin control) ============
async function viewSettings() {
  shell('settings', 'الإعدادات');
  try {
    const [set, org, roles, strat, sec] = await Promise.all([
      GET('/api/settings'), GET('/api/org'), GET('/api/admin/roles'), GET('/api/strategy'), GET('/api/sectors'),
    ]);
    const s = set.settings; S.settings = s;
    const tree = strat.tree || [];
    const sectors = sec.sectors;
    const generalsBySector = {}; org.generals.forEach((g) => { (generalsBySector[g.SectorId] ||= []).push(g); });
    const adminsByGeneral = {}; org.admins.forEach((a) => { (adminsByGeneral[a.GeneralAdminId] ||= []).push(a); });

    const chip = (text, act, id) => `<span class="lchip">${esc(text)} <button class="lx" data-act="${act}" data-v="${esc(text)}" data-id="${id || ''}">×</button></span>`;

    setView(`
      <div class="page-head"><div><h1>الإعدادات</h1><div class="desc">تحكّم كامل في الهيكل الاستراتيجي والقطاعات والقوائم المرجعية والصلاحيات ومراحل العمل</div></div></div>

      <div class="grid cols-2 mb">
        <div class="card"><div class="card-h"><h3>الهيكل الاستراتيجي</h3><button class="btn sm primary" data-act="add-pillar">＋ ركيزة</button></div>
          <div class="soft mb" style="font-size:12px">ركائز ← أهداف ← مؤشرات. يمكن أن تكون الركيزة بلا أهداف.</div>
          ${tree.length ? tree.map((p) => `<div class="item"><div class="row-between"><div><b>${esc(p.NameAr)}</b> <span class="badge n">ركيزة</span></div>
            <div class="btn-row"><button class="btn sm" data-act="add-sobjective" data-pillar="${p.Id}">＋ هدف</button><button class="btn sm danger" data-act="del-pillar" data-id="${p.Id}">حذف</button></div></div>
            ${(p.objectives || []).map((o) => `<div class="row-between" style="padding:6px 10px;border-top:1px solid var(--surface-2)">
              <div>◦ ${esc(o.NameAr)} <span class="soft" style="font-size:11px">(${(o.kpis || []).length} مؤشر)</span></div>
              <div class="btn-row"><button class="btn sm ghost" data-act="add-kpi" data-obj="${o.Id}">＋ مؤشر</button><button class="btn sm danger" data-act="del-sobjective" data-id="${o.Id}">×</button></div></div>`).join('')}
          </div>`).join('') : emptyBox('لا ركائز بعد')}
        </div>

        <div class="card"><div class="card-h"><h3>القطاعات والهيكل التنظيمي</h3><button class="btn sm primary" data-act="add-sector">＋ قطاع</button></div>
          ${sectors.map((sec) => `<div class="item"><div class="row-between"><div><b>${esc(sec.NameAr)}</b> <span class="soft" style="font-size:11px">${esc(sec.Code)}</span></div>
            <div class="btn-row"><button class="btn sm" data-act="add-general" data-sector="${sec.Id}">＋ إدارة عامة</button><button class="btn sm danger" data-act="del-sector" data-id="${sec.Id}">حذف</button></div></div>
            ${(generalsBySector[sec.Id] || []).map((g) => `<div style="padding:5px 10px;border-top:1px solid var(--surface-2)">
              <div class="row-between"><div>▸ ${esc(g.NameAr)}</div><div class="btn-row"><button class="btn sm ghost" data-act="add-admin" data-general="${g.Id}">＋ إدارة</button><button class="btn sm danger" data-act="del-general" data-id="${g.Id}">×</button></div></div>
              <div style="padding-right:18px">${(adminsByGeneral[g.Id] || []).map((a) => `<span class="lchip">${esc(a.NameAr)} <button class="lx" data-act="del-admin" data-id="${a.Id}">×</button></span>`).join('') || '<span class="soft" style="font-size:11px">لا إدارات</span>'}</div>
            </div>`).join('') || '<div class="soft" style="font-size:12px;padding:6px 10px">لا إدارات عامة</div>'}
          </div>`).join('')}
        </div>
      </div>

      <div class="grid cols-2 mb">
        <div class="card"><div class="card-h"><h3>القوائم المرجعية</h3></div>
          <div class="field"><label>وحدات القياس</label><div class="lchips">${(s.units || []).map((u) => chip(u, 'del-unit')).join('')}<button class="btn sm" data-act="add-unit">＋ وحدة</button></div></div>
          <div class="field"><label>قطبية المؤشر</label><div class="lchips">${(s.polarities || []).map((p) => `<span class="lchip">${esc(p.label)} <span class="soft">(${p.code})</span></span>`).join('')}</div></div>
          <div class="field"><label>خطوات القطاع المقترحة</label><div class="lchips">${(s.steps || []).map((st) => chip(st, 'del-step')).join('')}<button class="btn sm" data-act="add-step">＋ خطوة</button></div></div>
        </div>
        <div class="card"><div class="card-h"><h3>إعدادات دورة التخطيط</h3></div>
          <div class="field"><label>عدد جولات المراجعة المسموحة</label>
            <div class="flex"><input id="maxrounds" type="number" min="1" value="${s.maxReviewRounds}" style="max-width:120px"/><button class="btn primary sm" data-act="save-rounds">حفظ</button></div>
            <div class="soft" style="font-size:12px;margin-top:6px">إذا تجاوز القطاع هذا العدد، يتطلب الإرسال قرارًا من الإدارة.</div></div>
        </div>
      </div>

      <div class="card"><div class="card-h"><h3>الأدوار والصلاحيات</h3><span class="soft" style="font-size:12px">فعّل/عطّل أي صلاحية لأي دور</span></div>
        <div class="table-wrap"><table class="tbl"><thead><tr><th>الصلاحية</th>${roles.roles.map((r) => `<th class="center">${esc(r.NameAr)}</th>`).join('')}</tr></thead><tbody>
        ${roles.permissions.map((perm) => `<tr><td><b>${esc(perm.NameAr)}</b><div class="soft" style="font-size:10.5px">${esc(perm.Code)}</div></td>
          ${roles.roles.map((r) => { const on = r.permissions.includes(perm.Code); return `<td class="center"><button class="toggle ${on ? 'on' : ''}" data-act="toggle-perm" data-role="${r.Id}" data-code="${esc(perm.Code)}" data-on="${on ? 1 : 0}">${on ? '✓' : ''}</button></td>`; }).join('')}
        </tr>`).join('')}
        </tbody></table></div>
      </div>`);
  } catch (e) { setView(errorBox(e)); }
}

// ============ ADMIN ============
async function viewAdmin() {
  shell('admin', 'الإدارة');
  try {
    const [{ users }, { emails }] = await Promise.all([GET('/api/admin/users'), GET('/api/admin/emails')]);
    setView(`<div class="page-head"><div><h1>الإدارة</h1><div class="desc">المستخدمون، طابور البريد، والتذكيرات</div></div>
      <div class="btn-row"><button class="btn" data-act="run-reminders">▶ تشغيل التذكيرات الآن</button><button class="btn" data-act="flush-emails">▶ معالجة طابور البريد</button></div></div>
      <div class="card mb"><div class="card-h"><h3>المستخدمون (${users.length})</h3></div>
        <div class="table-wrap"><table class="tbl"><thead><tr><th>الاسم</th><th>المستخدم</th><th>القطاع</th><th>الأدوار</th><th>الحالة</th></tr></thead><tbody>
        ${users.map((u) => `<tr><td><b>${esc(u.NameAr)}</b></td><td class="soft">${esc(u.Username)}</td><td>${esc(u.SectorName || '—')}</td><td>${esc(u.Roles || '')}</td><td>${u.IsActive ? '<span class="badge g">نشط</span>' : '<span class="badge n">معطّل</span>'}</td></tr>`).join('')}
        </tbody></table></div></div>
      <div class="card"><div class="card-h"><h3>طابور البريد (Email Queue)</h3><span class="sub">آخر ${emails.length}</span></div>
        <div class="table-wrap"><table class="tbl"><thead><tr><th>إلى</th><th>الموضوع</th><th>الحالة</th><th>محاولات</th><th>التاريخ</th></tr></thead><tbody>
        ${emails.map((e) => `<tr><td class="soft">${esc(e.ToAddress)}</td><td>${esc(e.Subject)}</td><td>${badge({ PENDING: ['معلّق', 'w'], PROCESSING: ['قيد المعالجة', 'b'], SENT: ['أُرسل', 'g'], FAILED: ['فشل', 'r'] }, e.Status)}</td><td class="num">${e.RetryCount}</td><td class="soft">${fmtDT(e.CreatedAt)}</td></tr>`).join('') || `<tr><td colspan="5">${emptyBox('طابور فارغ')}</td></tr>`}
        </tbody></table></div></div>`);
  } catch (e) { setView(errorBox(e)); }
}

// ============ forms / modal ============
function modal(title, bodyHtml, footHtml, wide) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal ${wide ? 'wide' : ''}"><div class="m-head"><h3>${esc(title)}</h3><button class="close-x" data-close>×</button></div>
    <div class="m-body">${bodyHtml}</div><div class="m-foot">${footHtml}</div></div>`;
  document.body.appendChild(back);
  back.addEventListener('click', (e) => { if (e.target === back || e.target.hasAttribute('data-close')) back.remove(); });
  return back;
}
function fieldHtml(f, val) {
  const v = val == null ? '' : val;
  if (f.type === 'textarea') return `<div class="field ${f.req ? 'req' : ''} ${f.full ? 'full' : ''}"><label>${f.label}</label><textarea name="${f.name}">${esc(v)}</textarea></div>`;
  if (f.type === 'select') return `<div class="field ${f.req ? 'req' : ''}"><label>${f.label}</label><select name="${f.name}"><option value="">—</option>${f.options.map((o) => `<option value="${esc(o.v)}" ${String(o.v) === String(v) ? 'selected' : ''}>${esc(o.t)}</option>`).join('')}</select></div>`;
  return `<div class="field ${f.req ? 'req' : ''}"><label>${f.label}</label><input name="${f.name}" type="${f.type || 'text'}" value="${esc(v)}" /></div>`;
}
// Sandbox-safe replacements for window.prompt / window.confirm (blocked in the
// hosted demo iframe). Return a Promise.
function promptModal(title, label, initial) {
  return new Promise((resolve) => {
    const m = modal(title, `<div class="field"><label>${esc(label)}</label><textarea id="pmv" autofocus>${esc(initial || '')}</textarea></div>`,
      `<button class="btn primary" data-ok>حفظ</button><button class="btn ghost" data-close>إلغاء</button>`);
    let done = false;
    m.querySelector('[data-ok]').addEventListener('click', () => { done = true; const v = m.querySelector('#pmv').value; m.remove(); resolve(v); });
    m.addEventListener('click', (e) => { if ((e.target === m || e.target.hasAttribute('data-close')) && !done) resolve(null); });
    setTimeout(() => m.querySelector('#pmv')?.focus(), 30);
  });
}
function confirmModal(msg) {
  return new Promise((resolve) => {
    const m = modal('تأكيد', `<p style="margin:0">${esc(msg)}</p>`, `<button class="btn danger" data-ok>تأكيد</button><button class="btn ghost" data-close>إلغاء</button>`);
    let done = false;
    m.querySelector('[data-ok]').addEventListener('click', () => { done = true; m.remove(); resolve(true); });
    m.addEventListener('click', (e) => { if ((e.target === m || e.target.hasAttribute('data-close')) && !done) resolve(false); });
  });
}

function openForm(title, fields, values, onSubmit) {
  const grid = fields.filter((f) => !f.full).map((f) => fieldHtml(f, values[f.name])).join('');
  const full = fields.filter((f) => f.full).map((f) => fieldHtml(f, values[f.name])).join('');
  const m = modal(title, `<form id="mform"><div class="form-grid">${grid}</div>${full}</form>`, `<button class="btn primary" data-save>حفظ</button><button class="btn ghost" data-close>إلغاء</button>`, true);
  m.querySelector('[data-save]').addEventListener('click', async () => {
    const form = m.querySelector('#mform');
    const data = {};
    fields.forEach((f) => { const el = form.querySelector(`[name="${f.name}"]`); let v = el.value; if (f.type === 'number') v = v === '' ? null : Number(v); data[f.name] = v === '' ? null : v; });
    for (const f of fields) if (f.req && !data[f.name]) return toast('يرجى تعبئة: ' + f.label, true);
    try { await onSubmit(data); m.remove(); } catch (e) { toast(e.message, true); }
  });
}

// entity field configs
function strategyObjectiveOptions() { return S.strategy.objectives.map((o) => ({ v: o.Id, t: o.NameAr })); }
function kpiOptions() { return S.strategy.kpis.map((k) => ({ v: k.Id, t: k.NameAr })); }
function userOptions() { return S.users.map((u) => ({ v: u.Id, t: u.NameAr })); }
function sectorOptions() { return S.sectors.map((s) => ({ v: s.Id, t: s.NameAr })); }

const unitOptions = () => (S.settings.units || ['%']).map((u) => ({ v: u, t: u }));
const polarityOptions = () => (S.settings.polarities || []).map((p) => ({ v: p.code, t: p.label }));

const ENTITY_FIELDS = {
  challenges: () => [
    { name: 'Title', label: 'عنوان التحدي', req: true, full: true },
    { name: 'Description', label: 'الوصف', type: 'textarea', full: true },
    { name: 'StrategicObjectiveId', label: 'الهدف الاستراتيجي', type: 'select', options: strategyObjectiveOptions() },
    { name: 'Impact', label: 'الأثر' },
    { name: 'RootCause', label: 'السبب الجذري' },
    { name: 'ProposedSolution', label: 'الحل المقترح', type: 'textarea', full: true },
    { name: 'SupportRequired', label: 'الدعم المطلوب', type: 'textarea', full: true },
    { name: 'RequiresExecutiveDecision', label: 'يحتاج قرار تنفيذي؟', type: 'select', options: [{ v: 1, t: 'نعم' }, { v: 0, t: 'لا' }] },
  ],
};

async function addEntity(kind, planId, onDone) {
  const fields = ENTITY_FIELDS[kind]();
  openForm('إضافة عنصر', fields, {}, async (data) => {
    await POST(`/api/${kind}`, { ...data, SectorPlanId: planId });
    toast('تمت الإضافة'); (onDone || (() => refreshPlan(planId)))();
  });
}
async function editEntity(kind, id, onDone) {
  const it = await GET(`/api/${kind}/${id}`);
  const fields = ENTITY_FIELDS[kind]();
  openForm('تعديل عنصر', fields, it, async (data) => {
    await PUT(`/api/${kind}/${id}`, { ...data, RowVersion: it.RowVersion });
    toast('تم الحفظ'); (onDone || (() => refreshPlan(it.SectorPlanId)))();
  });
}

// ---- The unified indicator (KPI) form: all fields, owner from org tree ----
async function openIndicatorForm(planId, existing, opts) {
  opts = opts || {};
  let sectorId = existing ? existing.SectorId : null;
  if (!sectorId) { try { const d = await GET(`/api/plans/${planId}`); sectorId = d.plan.SectorId; } catch {} }
  const org = await loadOrg(sectorId);
  const genOpts = org.generals.map((g) => ({ v: g.Id, t: g.NameAr }));
  const admOpts = org.admins.filter((a) => org.generals.some((g) => g.Id === a.GeneralAdminId))
    .map((a) => { const g = org.generals.find((x) => x.Id === a.GeneralAdminId); return { v: a.Id, t: (g ? g.NameAr + ' › ' : '') + a.NameAr }; });
  const secName = (S.sectors.find((s) => s.Id === sectorId) || {}).NameAr || '';

  const fields = [
    { name: 'Title', label: 'اسم المؤشر', req: true, full: true },
    { name: 'Description', label: 'وصف مختصر', type: 'textarea', full: true },
    { name: 'StrategicObjectiveId', label: 'الهدف الاستراتيجي المرتبط', type: 'select', options: strategyObjectiveOptions() },
    { name: 'Unit', label: 'وحدة القياس', type: 'select', options: unitOptions() },
    { name: 'Polarity', label: 'قطبية المؤشر', type: 'select', options: polarityOptions() },
    { name: 'Cumulative', label: 'مؤشر تراكمي؟', type: 'select', options: [{ v: 1, t: 'نعم' }, { v: 0, t: 'لا' }] },
    { name: 'Baseline', label: 'خط الأساس' },
    { name: 'AnnualTarget', label: 'المستهدف السنوي' },
    { name: 'Achieved', label: 'المحقق' },
    { name: 'Q1Target', label: 'مستهدف الربع الأول' },
    { name: 'Q2Target', label: 'مستهدف الربع الثاني' },
    { name: 'Q3Target', label: 'مستهدف الربع الثالث' },
    { name: 'Q4Target', label: 'مستهدف الربع الرابع' },
    { name: 'Formula', label: 'معادلة القياس', type: 'textarea', full: true },
    { name: 'TargetRationale', label: 'مسببات وضع المستهدف', type: 'textarea', full: true },
    { name: 'GeneralAdminId', label: 'مالك المؤشر — الإدارة العامة', type: 'select', options: genOpts },
    { name: 'AdminId', label: 'مالك المؤشر — الإدارة', type: 'select', options: admOpts },
    { name: 'DueDate', label: 'تاريخ الاستحقاق', type: 'date' },
    { name: 'Reason', label: 'سبب التعديل (اختياري)', full: true },
  ];
  const defaults = existing || { Unit: (S.settings.units || ['%'])[0], Polarity: 'ASC', Cumulative: 0 };
  openForm(`${existing ? 'تعديل مؤشر' : 'مؤشر جديد'} — القطاع المالك: ${secName}`, fields, defaults, async (data) => {
    if (existing) await PUT(`/api/objectives/${existing.Id}`, { ...data, RowVersion: existing.RowVersion });
    else await POST('/api/objectives', { ...data, SectorPlanId: planId, Origin: opts.origin || undefined });
    toast('تم حفظ المؤشر'); (opts.onSaved || (() => refreshPlan(planId)))();
  });
}
// Partial return: planning picks exactly which indicators to send back.
async function returnPlanPartial(planId) {
  const d = await GET(`/api/plans/${planId}`);
  const { comments } = await GET(`/api/comments?planId=${planId}`);
  const flagged = new Set(comments.filter((c) => c.EntityType === 'AnnualObjective' && ['OPEN', 'RESPONDED', 'DISPUTED'].includes(c.Status)).map((c) => c.EntityId));
  const rows = d.objectives.map((o) => `<label class="pick-row"><input type="checkbox" class="ret-obj" value="${o.Id}" ${flagged.has(o.Id) ? 'checked' : ''}/> <span><b>${esc(o.Title)}</b>${flagged.has(o.Id) ? ' <span class="badge w">عليها ملاحظة</span>' : ''}</span></label>`).join('');
  const m = modal('إعادة مؤشرات محددة للتعديل', `
    <p class="soft" style="margin-top:0">اختر المؤشرات التي تريد إعادتها للقطاع فقط — الباقي يبقى مقفولًا.</p>
    <div style="max-height:280px;overflow:auto">${rows || emptyBox('لا مؤشرات')}</div>
    <div class="field mt"><label>سبب الإعادة / ملاحظات عامة</label><textarea id="ret-reason"></textarea></div>`,
    `<button class="btn primary" data-ok>إعادة المحدد</button><button class="btn ghost" data-close>إلغاء</button>`, true);
  m.querySelector('[data-ok]').addEventListener('click', async () => {
    const ids = [...m.querySelectorAll('.ret-obj:checked')].map((x) => Number(x.value));
    const reason = m.querySelector('#ret-reason').value;
    try { await POST(`/api/plans/${planId}/return`, { objectiveIds: ids, reason }); m.remove(); toast(`أُعيد ${ids.length} مؤشر للقطاع`); route(); }
    catch (e) { toast(e.message, true); }
  });
}

async function fillObjective(id, onSaved) { const o = await GET(`/api/objectives/${id}`); return openIndicatorForm(o.SectorPlanId, o, { onSaved }); }
async function editObjective(id, onSaved) { const o = await GET(`/api/objectives/${id}`); return openIndicatorForm(o.SectorPlanId, o, { onSaved }); }
async function addIndicator(planId, onSaved) { return openIndicatorForm(planId, null, { origin: 'PLANNING', onSaved: onSaved || (() => viewSectorPlan(planId)) }); }

// ============ global action delegation ============
document.addEventListener('click', async (e) => {
  // ripple effect on any button
  const btn = e.target.closest('.btn');
  if (btn) {
    const r = document.createElement('span'); r.className = 'ripple';
    const rect = btn.getBoundingClientRect(); const size = Math.max(rect.width, rect.height);
    r.style.width = r.style.height = size + 'px';
    r.style.left = (e.clientX - rect.left - size / 2) + 'px';
    r.style.top = (e.clientY - rect.top - size / 2) + 'px';
    btn.appendChild(r); setTimeout(() => r.remove(), 600);
  }
  const el = e.target.closest('[data-act]');
  if (!el) { closeMenus(e); return; }
  const act = el.dataset.act;
  try { await ACTIONS[act]?.(el, e); } catch (err) { toast(err.message, true); }
});

const ACTIONS = {
  login: () => doLogin($('#lu').value, $('#lp').value),
  quicklogin: (el) => doLogin(el.dataset.u, 'Cst@1234'),
  logout: async () => { await POST('/api/auth/logout'); S.user = null; location.hash = ''; renderLogin(); },
  bell: (el, e) => { e.stopPropagation(); toggleNotifs(); },
  usermenu: () => location.hash = '#/',

  'new-cycle': () => openForm('دورة تخطيط جديدة', [
    { name: 'Name', label: 'اسم الدورة', req: true, full: true },
    { name: 'Year', label: 'السنة', type: 'number', req: true },
    { name: 'StartDate', label: 'البداية', type: 'date' },
    { name: 'SubmissionDeadline', label: 'آخر موعد تسليم', type: 'date' },
    { name: 'ReviewDeadline', label: 'آخر موعد مراجعة', type: 'date' },
    { name: 'OffsiteDate', label: 'موعد الـOffsite', type: 'date' },
    { name: 'FinalApprovalDate', label: 'الاعتماد النهائي', type: 'date' },
  ], {}, async (data) => { await POST('/api/cycles', data); toast('أُنشئت الدورة'); await loadReference(); viewPlanList(); }),

  add: (el) => (el.dataset.kind === 'objectives' ? openIndicatorForm(Number(el.dataset.plan), null, {}) : addEntity(el.dataset.kind, Number(el.dataset.plan))),
  edit: (el) => (el.dataset.kind === 'objectives' ? editObjective(Number(el.dataset.id)) : editEntity(el.dataset.kind, Number(el.dataset.id))),
  'fill-obj': (el) => fillObjective(Number(el.dataset.id)),
  'add-indicator': (el) => addIndicator(Number(el.dataset.plan)),
  'prep-select': (el) => { __prepSel = Number(el.dataset.sector); viewPrepare(); },
  'prep-add': (el) => addIndicator(Number(el.dataset.plan), viewPrepare),
  'prep-edit': (el) => editObjective(Number(el.dataset.id), viewPrepare),
  'prep-del': async (el) => { if (!(await confirmModal('حذف هذا المؤشر المُسند؟'))) return; await DEL(`/api/objectives/${el.dataset.id}`); toast('تم الحذف'); viewPrepare(); },
  'prep-share': async (el) => { if (!(await confirmModal('مشاركة الخطة مع القطاع لاستكمالها؟'))) return; await POST(`/api/plans/${el.dataset.plan}/share`); toast('تمت المشاركة مع القطاع'); viewPrepare(); },
  del: async (el) => { if (!(await confirmModal('تأكيد حذف هذا العنصر؟'))) return; const it = await GET(`/api/${el.dataset.kind}/${el.dataset.id}`); await DEL(`/api/${el.dataset.kind}/${el.dataset.id}`); toast('تم الحذف'); refreshPlan(it.SectorPlanId); },

  'submit-plan': async (el) => { await POST(`/api/plans/${el.dataset.id}/submit`); toast('أُرسلت الخطة للمراجعة'); refreshPlan(Number(el.dataset.id)); },
  'raise-plan': async (el) => { if (!(await confirmModal('رفع الخطة لمسؤول القطاع لاعتمادها وإرسالها؟'))) return; await POST(`/api/plans/${el.dataset.id}/raise`); toast('تم رفع الخطة للمسؤول'); refreshPlan(Number(el.dataset.id)); },
  'share-plan': async (el) => { if (!(await confirmModal('مشاركة الخطة مع القطاع لاستكمالها؟'))) return; await POST(`/api/plans/${el.dataset.id}/share`); toast('تمت المشاركة مع القطاع'); viewSectorPlan(Number(el.dataset.id)); },
  'start-review': async (el) => { await POST(`/api/plans/${el.dataset.id}/start-review`); toast('بدأت المراجعة'); route(); },
  'return-plan': (el) => returnPlanPartial(Number(el.dataset.id)),
  'recall-plan': async (el) => { const reason = await promptModal('سحب الخطة من القطاع', 'سبب السحب (اختياري)'); if (reason == null) return; await POST(`/api/plans/${el.dataset.id}/recall`, { reason }); toast('تم سحب الخطة للمراجعة'); route(); },
  'approve-plan': async (el) => { if (!(await confirmModal('اعتماد خطة القطاع نهائيًا؟'))) return; await POST(`/api/plans/${el.dataset.id}/approve`); toast('تم اعتماد الخطة ✔'); route(); },
  'reopen-plan': async (el) => { const reason = await promptModal('إعادة فتح الخطة', 'سبب إعادة الفتح'); if (reason == null) return; await POST(`/api/plans/${el.dataset.id}/reopen`, { reason }); toast('أُعيد فتح الخطة'); route(); },

  'offsite-flag': async (el) => { await POST(`/api/${el.dataset.kind}/${el.dataset.id}/offsite-flag`, { flag: el.dataset.flag === '1' }); toast('تم التحديث'); route(); },
  timeline: async (el) => { const { timeline } = await GET(`/api/timeline?entityType=${el.dataset.type}&entityId=${el.dataset.id}`); const { versions } = await GET(`/api/versions?entityType=${el.dataset.type}&entityId=${el.dataset.id}`);
    modal('السجل الزمني وتاريخ النسخ', `<div class="timeline">${timeline.map(tlItem).join('') || emptyBox('لا يوجد سجل')}</div>
      ${versions.length ? `<h3 class="mt">تاريخ النسخ</h3><div class="table-wrap"><table class="tbl"><thead><tr><th>الحقل</th><th>قبل</th><th>بعد</th><th>بواسطة</th><th>التاريخ</th></tr></thead><tbody>
      ${versions.map((v) => `<tr><td>${esc(v.FieldName)}</td><td class="soft">${esc(v.OldValue || '—')}</td><td><b>${esc(v.NewValue || '—')}</b></td><td>${esc(v.ChangedByName || '')}</td><td class="soft">${fmtDT(v.ChangedAt)}</td></tr>`).join('')}</tbody></table></div>` : ''}`,
      `<button class="btn ghost" data-close>إغلاق</button>`, true); },

  'add-comment': (el) => openForm(`ملاحظة على: ${el.dataset.label}`, [
    { name: 'fieldRef', label: 'الحقل (اختياري)' }, { name: 'body', label: 'نص الملاحظة', type: 'textarea', req: true, full: true },
  ], {}, async (data) => { await POST('/api/comments', { planId: Number(el.dataset.plan), entityType: el.dataset.type, entityId: Number(el.dataset.id), fieldRef: data.fieldRef, body: data.body }); toast('أُضيفت الملاحظة'); viewReviewPlan(Number(el.dataset.plan)); }),

  respond: (el) => openForm('الرد على الملاحظة', [{ name: 'body', label: 'ردك', type: 'textarea', req: true, full: true }], {}, async (data) => {
    await POST(`/api/comments/${el.dataset.id}/respond`, { body: data.body }); toast('تم إرسال الرد'); route();
  }),
  cstatus: async (el) => { await POST(`/api/comments/${el.dataset.id}/status`, { status: el.dataset.s }); toast('تم تحديث الحالة'); route(); },
  escalate: (el) => openForm('تصعيد نقطة اختلاف', [
    { name: 'topic', label: 'الموضوع', req: true, full: true },
    { name: 'sectorPosition', label: 'رأي القطاع', type: 'textarea' }, { name: 'planningPosition', label: 'رأي فريق التخطيط', type: 'textarea' },
    { name: 'impact', label: 'الأثر' }, { name: 'recommendation', label: 'التوصية' },
  ], {}, async (data) => { await POST(`/api/comments/${el.dataset.id}/escalate`, data); toast('تم التصعيد للإدارة العليا'); route(); }),

  decide: (el) => openForm('إصدار قرار: ' + (DECISION_LABEL[el.dataset.d]), [{ name: 'comment', label: 'تعليق القرار', type: 'textarea', full: true }], {}, async (data) => {
    await POST(`/api/decisions/${el.dataset.id}/decide`, { decision: el.dataset.d, comment: data.comment }); toast('صدر القرار التنفيذي'); viewDecisionCase(Number(el.dataset.id));
  }),

  'add-pillar': () => openForm('ركيزة استراتيجية جديدة', [
    { name: 'NameAr', label: 'اسم الركيزة', req: true, full: true },
    { name: 'Description', label: 'الوصف', type: 'textarea', full: true },
    { name: 'Code', label: 'الرمز' },
  ], {}, async (data) => { await POST('/api/strategy/pillars', data); toast('أُضيفت الركيزة'); await refreshStrategyView(); }),
  'add-sobjective': (el) => openForm('هدف استراتيجي جديد', [
    { name: 'NameAr', label: 'اسم الهدف الاستراتيجي', req: true, full: true },
    { name: 'Description', label: 'الوصف', type: 'textarea', full: true },
    { name: 'Code', label: 'الرمز' },
  ], {}, async (data) => { await POST('/api/strategy/objectives', { ...data, PillarId: Number(el.dataset.pillar) }); toast('أُضيف الهدف الاستراتيجي'); await refreshStrategyView(); }),
  'add-kpi': (el) => openForm('مؤشر استراتيجي جديد', [
    { name: 'NameAr', label: 'اسم المؤشر', req: true, full: true },
    { name: 'MeasurementUnit', label: 'وحدة القياس' },
    { name: 'Code', label: 'الرمز' },
  ], { MeasurementUnit: '%' }, async (data) => { await POST('/api/strategy/kpis', { ...data, StrategicObjectiveId: Number(el.dataset.obj) }); toast('أُضيف المؤشر'); await refreshStrategyView(); }),
  'del-pillar': async (el) => { if (!(await confirmModal('حذف الركيزة وكل أهدافها؟'))) return; await DEL(`/api/strategy/pillars/${el.dataset.id}`); toast('تم الحذف'); await refreshStrategyView(); },
  'del-sobjective': async (el) => { if (!(await confirmModal('حذف الهدف الاستراتيجي؟'))) return; await DEL(`/api/strategy/objectives/${el.dataset.id}`); toast('تم الحذف'); await refreshStrategyView(); },

  // ---- sectors & org ----
  'add-sector': () => openForm('قطاع جديد', [
    { name: 'Code', label: 'الرمز', req: true }, { name: 'NameAr', label: 'اسم القطاع', req: true, full: true },
  ], {}, async (data) => { await POST('/api/sectors', data); toast('أُضيف القطاع'); await loadReference(); viewSettings(); }),
  'del-sector': async (el) => { if (!(await confirmModal('حذف هذا القطاع؟'))) return; await DEL(`/api/sectors/${el.dataset.id}`); toast('تم الحذف'); await loadReference(); viewSettings(); },
  'add-general': (el) => openForm('إدارة عامة جديدة', [{ name: 'NameAr', label: 'اسم الإدارة العامة', req: true, full: true }], {}, async (data) => { await POST('/api/org/general', { ...data, SectorId: Number(el.dataset.sector) }); toast('أُضيفت'); viewSettings(); }),
  'del-general': async (el) => { if (!(await confirmModal('حذف الإدارة العامة وإداراتها؟'))) return; await DEL(`/api/org/general/${el.dataset.id}`); toast('تم الحذف'); viewSettings(); },
  'add-admin': (el) => openForm('إدارة جديدة', [{ name: 'NameAr', label: 'اسم الإدارة', req: true, full: true }], {}, async (data) => { await POST('/api/org/admin', { ...data, GeneralAdminId: Number(el.dataset.general) }); toast('أُضيفت'); viewSettings(); }),
  'del-admin': async (el) => { await DEL(`/api/org/admin/${el.dataset.id}`); toast('تم الحذف'); viewSettings(); },

  // ---- reference lists & rounds ----
  'add-unit': () => openForm('وحدة قياس جديدة', [{ name: 'v', label: 'الوحدة', req: true }], {}, async (data) => { const units = [...(S.settings.units || []), data.v]; await PUT('/api/settings', { units }); toast('أُضيفت'); viewSettings(); }),
  'del-unit': async (el) => { const units = (S.settings.units || []).filter((u) => u !== el.dataset.v); await PUT('/api/settings', { units }); toast('حُذفت'); viewSettings(); },
  'add-step': () => openForm('خطوة جديدة', [{ name: 'v', label: 'اسم الخطوة', req: true, full: true }], {}, async (data) => { const steps = [...(S.settings.steps || []), data.v]; await PUT('/api/settings', { steps }); toast('أُضيفت'); viewSettings(); }),
  'del-step': async (el) => { const steps = (S.settings.steps || []).filter((u) => u !== el.dataset.v); await PUT('/api/settings', { steps }); toast('حُذفت'); viewSettings(); },
  'save-rounds': async () => { const v = Number($('#maxrounds').value); await PUT('/api/settings', { maxReviewRounds: v }); toast('تم الحفظ'); await loadReference(); },
  'toggle-perm': async (el) => { const on = el.dataset.on === '1'; await POST(`/api/admin/roles/${el.dataset.role}/perm`, { code: el.dataset.code, enabled: !on }); el.dataset.on = on ? '0' : '1'; el.classList.toggle('on', !on); el.textContent = on ? '' : '✓'; },

  'add-dep': () => openForm('اعتمادية جديدة', [
    { name: 'RequestingSectorId', label: 'القطاع الطالب', type: 'select', options: sectorOptions(), req: true },
    { name: 'SupportingSectorId', label: 'القطاع الداعم', type: 'select', options: sectorOptions(), req: true },
    { name: 'RequiredByDate', label: 'مطلوب بحلول', type: 'date' },
    { name: 'Description', label: 'الوصف', type: 'textarea', req: true, full: true },
  ], {}, async (data) => { await POST('/api/dependencies', { ...data, PlanningCycleId: S.cycleId }); toast('أُضيفت الاعتمادية'); viewDependencies(); }),

  'collect-offsite': async () => { const r = await POST('/api/offsite/collect', { cycleId: S.cycleId }); toast(`تم تجميع ${r.created} عنصر`); viewOffsite(); },
  'add-offsite': () => openForm('موضوع Offsite', [
    { name: 'Topic', label: 'الموضوع', req: true, full: true }, { name: 'Background', label: 'الخلفية', type: 'textarea', full: true },
    { name: 'SectorId', label: 'القطاع', type: 'select', options: sectorOptions() },
    { name: 'Issue', label: 'الإشكالية' }, { name: 'Recommendation', label: 'التوصية' },
  ], {}, async (data) => { await POST('/api/offsite', { ...data, PlanningCycleId: S.cycleId, Source: 'MANUAL' }); toast('أُضيف الموضوع'); viewOffsite(); }),
  'offsite-decide': (el) => openForm('تسجيل قرار الـOffsite', [
    { name: 'DiscussionNotes', label: 'ملاحظات النقاش', type: 'textarea', full: true },
    { name: 'FinalDecision', label: 'القرار النهائي', type: 'textarea', req: true, full: true },
    { name: 'ActionOwnerUserId', label: 'مالك الإجراء', type: 'select', options: userOptions() },
    { name: 'DueDate', label: 'تاريخ الاستحقاق', type: 'date' },
  ], {}, async (data) => { await POST(`/api/offsite/${el.dataset.id}`, { ...data, Status: 'DECIDED', createAction: true }); toast('سُجّل القرار'); viewOffsite(); }),

  'run-reminders': async () => { const r = await POST('/api/admin/reminders/run'); toast('تم تشغيل التذكيرات'); },
  'flush-emails': async () => { await POST('/api/admin/emails/flush'); toast('تمت معالجة الطابور'); viewAdmin(); },
  'export-offsite': async () => { const data = await GET('/api/export/offsite?cycleId=' + S.cycleId); const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'offsite-deck-data.json'; a.click(); toast('تم التصدير'); },

  'notif-read': async (el) => { await POST(`/api/my/notifications/${el.dataset.id}/read`); if (el.dataset.link) location.hash = el.dataset.link.replace(/^\/?#?/, '#'); toggleNotifs(true); refreshNotifDot(); },
  'notif-readall': async () => { await POST('/api/my/notifications/read-all'); toggleNotifs(true); refreshNotifDot(); toast('تم تعليم الكل كمقروء'); },
};

// change-based listeners (cycle selector, cycle status)
document.addEventListener('change', async (e) => {
  if (e.target.id === 'cycleSel') { S.cycleId = Number(e.target.value); route(); }
  if (e.target.classList.contains('cstatus')) {
    try { await POST(`/api/cycles/${e.target.dataset.id}/status`, { status: e.target.value }); toast('تم تحديث حالة الدورة'); await loadReference(); }
    catch (err) { toast(err.message, true); }
  }
});

// ============ search ============
let searchTimer;
function bindSearch() {
  const inp = $('#gsearch'); if (!inp) return;
  inp.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      const q = inp.value.trim(); const box = $('#sres');
      if (q.length < 2) { box.innerHTML = ''; return; }
      try {
        const { results } = await GET('/api/search?q=' + encodeURIComponent(q));
        box.innerHTML = results.length ? `<div class="search-results">${results.map((r) => {
          const t = { objective: 'هدف', initiative: 'مبادرة', challenge: 'تحدٍّ', decision: 'قرار', strategy: 'استراتيجية' }[r.type] || r.type;
          const link = r.type === 'decision' ? `#/decisions/${r.id}` : '#/';
          return `<a href="${link}"><span class="tag">${t}</span>${esc(r.label)}</a>`;
        }).join('')}</div>` : `<div class="search-results"><a>لا نتائج</a></div>`;
      } catch {}
    }, 250);
  });
}

// ============ notifications ============
async function refreshNotifDot() {
  try {
    const { unread } = await GET('/api/my/notifications');
    const d = $('#notifDot'); if (d) d.innerHTML = unread ? `<span class="badge-dot">${unread}</span>` : '';
    const bell = d && d.closest('.icon-btn');
    if (bell && unread) { bell.classList.add('shake'); setTimeout(() => bell.classList.remove('shake'), 900); }
  } catch {}
}
let notifOpen = false;
async function toggleNotifs(forceClose) {
  const wrap = $('#notifDrop'); if (!wrap) return;
  if (forceClose || notifOpen) { wrap.innerHTML = ''; notifOpen = false; return; }
  const { notifications, unread } = await GET('/api/my/notifications');
  wrap.innerHTML = `<div class="dropdown"><div class="dh"><b>الإشعارات</b>${unread ? `<button class="btn sm ghost" data-act="notif-readall">تعليم الكل كمقروء</button>` : ''}</div>
    ${notifications.length ? notifications.map((n) => `<div class="notif ${n.IsRead ? '' : 'unread'}" data-act="notif-read" data-id="${n.Id}" data-link="${esc(n.Link || '')}">
      <div class="nd ${n.IsRead ? 'read' : ''}"></div><div><div class="nt">${esc(n.Title)}</div><div class="nb">${esc(n.Body || '')}</div><div class="nc">${fmtDT(n.CreatedAt)}</div></div></div>`).join('') : `<div class="notif">لا إشعارات</div>`}
  </div>`;
  notifOpen = true;
}
function closeMenus(e) {
  if (notifOpen && !e.target.closest('#notifDrop') && !e.target.closest('[data-act="bell"]')) toggleNotifs(true);
  const sres = $('#sres'); if (sres && !e.target.closest('.search-box')) sres.innerHTML = '';
}
