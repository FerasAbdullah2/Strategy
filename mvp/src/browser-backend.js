'use strict';
/* =====================================================================
   In-browser backend for the standalone demo build.
   Replicates the REST API entirely client-side over an in-memory store,
   then shims window.fetch so the UNCHANGED app.js runs with no server.
   Data resets on reload; emails are logged (never sent).
   ===================================================================== */
(function () {
  // ---------- in-memory DB ----------
  const DB = {};
  const SEQ = {};
  const tbl = (t) => (DB[t] || (DB[t] = []));
  const nowIso = () => new Date().toISOString();
  function insert(t, row) { const id = (SEQ[t] = (SEQ[t] || 0) + 1); const r = Object.assign({ Id: id }, row); tbl(t).push(r); return id; }
  const all = (t) => tbl(t).slice();
  const find = (t, p) => tbl(t).find(p) || null;
  const where = (t, p) => tbl(t).filter(p);
  function upd(t, id, patch) { const r = find(t, (x) => x.Id === id); if (r) Object.assign(r, patch); return r; }

  // ---------- RBAC catalogue ----------
  const PERMS = {
    'system.admin': ['إدارة النظام', 'System'], 'user.manage': ['إدارة المستخدمين', 'System'],
    'cycle.manage': ['إدارة دورات التخطيط', 'Planning'], 'strategy.manage': ['إدارة الاستراتيجية', 'Planning'],
    'plan.view.all': ['عرض كل الخطط', 'Planning'], 'plan.view.own': ['عرض خطة القطاع', 'Sector'],
    'plan.edit': ['تعديل خطة القطاع', 'Sector'], 'plan.submit': ['اعتماد وإرسال الخطة', 'Sector'],
    'review.comment': ['إضافة ملاحظات', 'Review'], 'review.resolve': ['حل الملاحظات', 'Review'],
    'review.return': ['إعادة الخطة', 'Review'], 'plan.approve': ['اعتماد الخطة', 'Review'],
    'escalation.manage': ['إدارة التصعيد', 'Review'], 'executive.decide': ['قرارات تنفيذية', 'Executive'],
    'offsite.manage': ['إدارة الـOffsite', 'Planning'], 'reports.view': ['عرض التقارير', 'Reports'],
  };
  const ROLE_PERMS = {
    SYSTEM_ADMIN: Object.keys(PERMS),
    PLANNING_ADMIN: ['cycle.manage', 'strategy.manage', 'plan.view.all', 'plan.edit', 'review.comment', 'review.resolve', 'review.return', 'plan.approve', 'escalation.manage', 'offsite.manage', 'reports.view'],
    PLANNING_REVIEWER: ['plan.view.all', 'review.comment', 'review.resolve', 'reports.view'],
    SECTOR_OWNER: ['plan.view.own', 'plan.edit', 'plan.submit', 'reports.view'],
    SECTOR_COORDINATOR: ['plan.view.own', 'plan.edit', 'plan.submit', 'reports.view'],
    EXECUTIVE: ['executive.decide', 'reports.view', 'plan.view.all'],
    VIEWER: ['reports.view', 'plan.view.own'],
  };

  // ---------- admin-controlled settings ----------
  const SETTINGS = {
    maxReviewRounds: 3,
    units: ['%', 'عدد', 'يوم', 'ريال', 'نقطة', 'ساعة', 'نسبة مئوية'],
    polarities: [
      { code: 'ASC', label: 'تصاعدي (كل ما زاد أفضل)' },
      { code: 'DESC', label: 'تنازلي (كل ما قل أفضل)' },
    ],
    // Guided steps shown to the sector (fully editable by the admin).
    steps: ['تعبئة المؤشرات', 'مراجعة الملاحظات', 'الإرسال للتخطيط'],
  };

  // ---------- seed ----------
  const DEFAULT_PASSWORD = 'Cst@1234';
  function seed() {
    const roleMeta = {
      SYSTEM_ADMIN: 'مدير النظام', PLANNING_ADMIN: 'مدير التخطيط', PLANNING_REVIEWER: 'مراجع التخطيط',
      SECTOR_OWNER: 'مسؤول القطاع', SECTOR_COORDINATOR: 'منسق القطاع', EXECUTIVE: 'الإدارة العليا', VIEWER: 'مشاهد',
    };
    const roleId = {};
    Object.entries(roleMeta).forEach(([c, ar]) => { roleId[c] = insert('Roles', { Code: c, NameAr: ar, NameEn: c, IsSystem: 1 }); });
    const permId = {};
    Object.entries(PERMS).forEach(([c, m]) => { permId[c] = insert('Permissions', { Code: c, NameAr: m[0], NameEn: c, Category: m[1] }); });
    Object.entries(ROLE_PERMS).forEach(([rc, ps]) => ps.forEach((p) => insert('RolePermissions', { RoleId: roleId[rc], PermissionId: permId[p] })));

    const secDefs = [
      ['STRAT', 'قطاع الاستراتيجية والتخطيط'], ['COMM', 'قطاع الاتصالات'], ['SPACE', 'قطاع الفضاء'],
      ['TECH', 'قطاع التقنية والذكاء الاصطناعي'], ['CORP', 'قطاع التمكين المؤسسي'],
    ];
    const sectors = {};
    secDefs.forEach(([code, ar]) => {
      const id = insert('Sectors', { Code: code, NameAr: ar, NameEn: code, IsDeleted: 0 });
      sectors[code] = { id, code, ar };
      // Two-level org under each sector (managed later from Settings).
      const g1 = insert('GeneralAdmins', { SectorId: id, NameAr: 'الإدارة العامة الأولى - ' + ar, IsDeleted: 0 });
      const g2 = insert('GeneralAdmins', { SectorId: id, NameAr: 'الإدارة العامة الثانية - ' + ar, IsDeleted: 0 });
      insert('Admins', { GeneralAdminId: g1, NameAr: 'إدارة التخطيط', IsDeleted: 0 });
      insert('Admins', { GeneralAdminId: g1, NameAr: 'إدارة التشغيل', IsDeleted: 0 });
      insert('Admins', { GeneralAdminId: g2, NameAr: 'إدارة المشاريع', IsDeleted: 0 });
    });

    const users = {};
    function mkUser(username, nameAr, email, sectorId, roles) {
      const id = insert('Users', { Username: username, NameAr: nameAr, NameEn: username, Email: email, Password: DEFAULT_PASSWORD, SectorId: sectorId || null, IsActive: 1, CreatedAt: nowIso() });
      roles.forEach((r) => insert('UserRoles', { UserId: id, RoleId: roleId[r] }));
      users[username] = id; return id;
    }
    mkUser('admin', 'مدير النظام', 'admin@cst.gov.sa', null, ['SYSTEM_ADMIN']);
    mkUser('planadmin', 'سارة التخطيط', 'planadmin@cst.gov.sa', sectors.STRAT.id, ['PLANNING_ADMIN']);
    mkUser('reviewer', 'خالد المراجع', 'reviewer@cst.gov.sa', sectors.STRAT.id, ['PLANNING_REVIEWER']);
    mkUser('exec', 'أحمد التنفيذي', 'exec@cst.gov.sa', null, ['EXECUTIVE']);
    mkUser('viewer', 'نورة المشاهدة', 'viewer@cst.gov.sa', sectors.STRAT.id, ['VIEWER']);
    // ONE account per sector: "منسق القطاع" (fills + submits).
    Object.values(sectors).forEach((s) => {
      mkUser('coord_' + s.code.toLowerCase(), 'منسق ' + s.ar, 'coord.' + s.code.toLowerCase() + '@cst.gov.sa', s.id, ['SECTOR_COORDINATOR']);
    });

    // strategy
    const pillars = [['تمكين الاقتصاد الرقمي'], ['ريادة الفضاء والتقنيات الناشئة'], ['بيئة تنظيمية محفزة'], ['التميز المؤسسي']];
    const objByP = [['رفع جاهزية البنية التحتية الرقمية', 'زيادة تبني الخدمات الرقمية'], ['تطوير القطاع الفضائي الوطني', 'دعم الابتكار في التقنيات الناشئة'], ['تحديث الأطر التنظيمية', 'تعزيز حماية المستهلك'], ['تطوير القدرات المؤسسية', 'رفع كفاءة العمليات الداخلية']];
    const strat = [];
    pillars.forEach((p, pi) => {
      const pid = insert('StrategicPillars', { Code: 'SP' + (pi + 1), NameAr: p[0], NameEn: p[0], SortOrder: pi, IsDeleted: 0 });
      objByP[pi].forEach((oAr, oi) => {
        const oid = insert('StrategicObjectives', { PillarId: pid, Code: 'SO' + (pi + 1) + '.' + (oi + 1), NameAr: oAr, NameEn: oAr, SortOrder: oi, IsDeleted: 0 });
        const kid = insert('StrategicKPIs', { StrategicObjectiveId: oid, Code: 'KPI' + (pi + 1) + '.' + (oi + 1), NameAr: 'مؤشر ' + oAr, NameEn: 'KPI', MeasurementUnit: '%', IsDeleted: 0 });
        strat.push({ objectiveId: oid, kpiId: kid });
      });
    });

    [['DEADLINE', 7, 'قبل الموعد بـ 7 أيام'], ['DEADLINE', 3, 'قبل الموعد بـ 3 أيام'], ['DEADLINE', 1, 'قبل الموعد بيوم'], ['DEADLINE', 0, 'يوم الاستحقاق'], ['DEADLINE', -1, 'بعد تجاوز الموعد'], ['COMMENT_PENDING', null, 'ملاحظة بانتظار الرد'], ['DECISION_PENDING', null, 'قرار معلّق']]
      .forEach(([k, o, d]) => insert('NotificationRules', { EventKey: k, OffsetDays: o, ChannelEmail: 1, ChannelInApp: 1, IsActive: 1, Description: d }));

    // cycle 2027
    const iso = (d) => d.toISOString().slice(0, 10);
    const base = new Date('2026-09-01');
    const add = (n) => iso(new Date(base.getTime() + n * 86400000));
    const cycleId = insert('PlanningCycles', { Name: 'التخطيط السنوي 2027', Year: 2027, StartDate: add(0), SubmissionDeadline: add(30), ReviewDeadline: add(50), OffsiteDate: add(70), FinalApprovalDate: add(85), Status: 'OPEN_SUBMISSION', IsDeleted: 0, CreatedBy: users.admin, CreatedAt: nowIso(), RowVersion: 1 });
    const plans = {};
    Object.values(sectors).forEach((s) => { insert('PlanningCycleSectors', { PlanningCycleId: cycleId, SectorId: s.id }); plans[s.code] = insert('SectorPlans', { PlanningCycleId: cycleId, SectorId: s.id, Status: 'DRAFT', CurrentRound: 0, CreatedAt: nowIso(), RowVersion: 1 }); });

    // Planning prepares indicators (Origin=PLANNING) for EVERY sector — the
    // sector then fills baseline/target and may add its own (Origin=SECTOR).
    const admin = users.planadmin;
    const prepared = {
      STRAT: [['نسبة تبني الخدمات الرقمية', 0], ['نضج التخطيط الاستراتيجي', 1]],
      COMM: [['تغطية شبكات الجيل الخامس', 2], ['رضا مستخدمي خدمات الاتصالات', 3]],
      SPACE: [['عدد المشاريع الفضائية الوطنية', 4], ['نمو الاستثمار في قطاع الفضاء', 4]],
      TECH: [['تبني حلول الذكاء الاصطناعي', 6], ['جاهزية البنية التقنية', 0]],
      CORP: [['كفاءة العمليات الداخلية', 7], ['رضا الموظفين', 6]],
    };
    Object.entries(prepared).forEach(([code, list]) => {
      list.forEach(([title, si]) => {
        const s = strat[si % strat.length];
        insert('AnnualObjectives', { SectorPlanId: plans[code], SectorId: sectors[code].id, Title: title, Description: 'مؤشر مُسند من فريق التخطيط — يرجى تعبئة خط الأساس والمستهدف السنوي.', OwnerUserId: null, StrategicObjectiveId: s.objectiveId, StrategicKpiId: s.kpiId, Baseline: null, AnnualTarget: null, Achieved: null, MeasurementUnit: '%', Unit: '%', Polarity: 'ASC', Cumulative: 0, Formula: null, TargetRationale: null, Q1Target: null, Q2Target: null, Q3Target: null, Q4Target: null, GeneralAdminId: null, AdminId: null, DueDate: '2027-12-31', Status: 'DRAFT', Origin: 'PLANNING', IsDeleted: 0, CreatedBy: admin, CreatedAt: nowIso(), RowVersion: 1 });
      });
    });

    // sample STRAT content: one fully-filled indicator + a challenge (no initiatives)
    const planId = plans.STRAT, sid = sectors.STRAT.id, coord = users.coord_strat, so = strat[0];
    const g1 = find('GeneralAdmins', (g) => g.SectorId === sid);
    const a1 = g1 && find('Admins', (a) => a.GeneralAdminId === g1.Id);
    insert('AnnualObjectives', { SectorPlanId: planId, SectorId: sid, Title: 'رفع نسبة تبني الخدمات الرقمية إلى 90%', Description: 'تحسين تجربة المستخدم وأتمتة الخدمات الأكثر طلبًا.', OwnerUserId: coord, StrategicObjectiveId: so.objectiveId, StrategicKpiId: so.kpiId, Baseline: '75%', AnnualTarget: '90%', Achieved: '82%', MeasurementUnit: '%', Unit: '%', Polarity: 'ASC', Cumulative: 0, Formula: '(عدد المعاملات الرقمية ÷ إجمالي المعاملات) × 100', TargetRationale: 'مواكبة مستهدف التحول الرقمي الوطني.', Q1Target: '80%', Q2Target: '84%', Q3Target: '87%', Q4Target: '90%', GeneralAdminId: g1 ? g1.Id : null, AdminId: a1 ? a1.Id : null, DueDate: '2027-12-31', BusinessRationale: 'رفع رضا المستفيدين.', ExpectedImpact: 'تحسين مؤشر التحول الرقمي.', Status: 'DRAFT', Origin: 'SECTOR', IsDeleted: 0, CreatedBy: coord, CreatedAt: nowIso(), RowVersion: 1 });
    const chId = insert('Challenges', { SectorPlanId: planId, SectorId: sid, Title: 'نقص الكوادر التقنية المتخصصة', Description: 'صعوبة استقطاب مطورين ذوي خبرة.', StrategicObjectiveId: so.objectiveId, Impact: 'تأخر تنفيذ المؤشرات.', RootCause: 'منافسة سوق العمل.', ProposedSolution: 'برنامج استقطاب وتأهيل.', SupportRequired: 'دعم التمكين المؤسسي', RequiresExecutiveDecision: 1, DiscussInOffsite: 0, Status: 'OPEN', IsDeleted: 0, CreatedBy: coord, CreatedAt: nowIso(), RowVersion: 1 });
    insert('ChallengeSectors', { ChallengeId: chId, SectorId: sid });
    insert('ChallengeSectors', { ChallengeId: chId, SectorId: sectors.CORP.id });
    insert('Dependencies', { PlanningCycleId: cycleId, RequestingSectorId: sid, SupportingSectorId: sectors.TECH.id, Description: 'الحاجة لفريق دعم تقني.', RequiredByDate: '2027-02-01', Status: 'PENDING', IsDeleted: 0, CreatedBy: coord, CreatedAt: nowIso(), RowVersion: 1 });
  }

  // ---------- helpers ----------
  let CURRENT = null; // current user id
  const roleCodes = (uid) => where('UserRoles', (ur) => ur.UserId === uid).map((ur) => find('Roles', (r) => r.Id === ur.RoleId).Code);
  function permSet(uid) {
    const s = new Set();
    where('UserRoles', (ur) => ur.UserId === uid).forEach((ur) => {
      where('RolePermissions', (rp) => rp.RoleId === ur.RoleId).forEach((rp) => { const p = find('Permissions', (x) => x.Id === rp.PermissionId); if (p) s.add(p.Code); });
    });
    return s;
  }
  function buildUser(uid) {
    const u = find('Users', (x) => x.Id === uid); if (!u) return null;
    const roles = where('UserRoles', (ur) => ur.UserId === uid).map((ur) => find('Roles', (r) => r.Id === ur.RoleId));
    const sector = u.SectorId ? find('Sectors', (s) => s.Id === u.SectorId) : null;
    return { id: u.Id, username: u.Username, nameAr: u.NameAr, nameEn: u.NameEn, email: u.Email, employeeId: u.EmployeeId, sectorId: u.SectorId, sector, departmentId: u.DepartmentId, roles: roles.map((r) => r.Code), roleNames: roles.map((r) => r.NameAr), permissions: [...permSet(uid)] };
  }
  const sectorName = (id) => { const s = find('Sectors', (x) => x.Id === id); return s ? s.NameAr : '#' + id; };
  const err = (status, message, code) => ({ __err: true, status, body: { error: message, code: code || null } });
  const planningTeam = () => where('Users', (u) => u.IsActive && roleCodes(u.Id).some((r) => ['PLANNING_ADMIN', 'PLANNING_REVIEWER'].includes(r)));
  const executives = () => where('Users', (u) => u.IsActive && roleCodes(u.Id).includes('EXECUTIVE'));
  const sectorUsers = (sid) => where('Users', (u) => u.IsActive && u.SectorId === sid);
  const sectorOwners = (sid) => where('Users', (u) => u.IsActive && u.SectorId === sid && roleCodes(u.Id).includes('SECTOR_OWNER'));
  const sectorCoordinators = (sid) => where('Users', (u) => u.IsActive && u.SectorId === sid && roleCodes(u.Id).includes('SECTOR_COORDINATOR'));
  const latestCycleId = () => { const cs = where('PlanningCycles', (c) => !c.IsDeleted).sort((a, b) => b.Id - a.Id); return cs.length ? cs[0].Id : null; };

  // audit / timeline / versions
  const audit = (uid, action, et, eid, oldV, newV) => insert('AuditLogs', { UserId: uid || null, Action: action, EntityType: et || null, EntityId: eid || null, OldValue: ser(oldV), NewValue: ser(newV), CreatedAt: nowIso() });
  const timeline = (et, eid, event, detail, uid) => insert('ActivityTimeline', { EntityType: et, EntityId: eid, Event: event, Detail: detail || null, UserId: uid || null, CreatedAt: nowIso() });
  function version(et, eid, field, oldV, newV, reason, by) { if (String(oldV == null ? '' : oldV) === String(newV == null ? '' : newV)) return; insert('EntityVersions', { EntityType: et, EntityId: eid, FieldName: field, OldValue: oldV == null ? null : String(oldV), NewValue: newV == null ? null : String(newV), Reason: reason || null, ChangedBy: by || null, ChangedAt: nowIso() }); }
  const ser = (v) => (v == null ? null : typeof v === 'string' ? v : JSON.stringify(v));

  // notifications
  const TMPL = {
    CYCLE_OPENED: (c) => ['فتح دورة تخطيط', 'تم فتح دورة التخطيط: ' + c.cycleName + '.'],
    SUBMISSION: (c) => ['استلام خطة قطاع للمراجعة', 'أرسل قطاع ' + c.sectorName + ' خطته للمراجعة.'],
    REVIEW_COMMENT: (c) => ['ملاحظة مراجعة جديدة', 'أضاف فريق التخطيط ملاحظة على: ' + c.subject + '.'],
    RETURNED: (c) => ['إعادة الخطة للتعديل', 'أُعيدت خطة قطاع ' + c.sectorName + ' للتعديل.'],
    RESPONSE_RECEIVED: (c) => ['رد على ملاحظة', 'رد قطاع ' + c.sectorName + ' على ملاحظة: ' + c.subject + '.'],
    APPROVAL: (c) => ['اعتماد', 'تم اعتماد: ' + c.subject + '.'],
    ESCALATION: (c) => ['تصعيد نقطة اختلاف', 'تم تصعيد الموضوع: ' + c.subject + '.'],
    EXECUTIVE_DECISION: (c) => ['قرار تنفيذي', 'صدر قرار تنفيذي بخصوص: ' + c.subject + '.'],
    OFFSITE: (c) => ['مواضيع الـOffsite', 'تمت إضافة موضوع للـOffsite: ' + c.subject + '.'],
    FINAL_APPROVAL: (c) => ['اعتماد الخطة النهائية', 'تم اعتماد الخطة النهائية لدورة ' + c.cycleName + '.'],
    DEADLINE_REMINDER: (c) => ['تذكير بموعد', c.subject],
    DECISION_REQUIRED: (c) => ['قرار مطلوب', 'يوجد قرار مطلوب: ' + c.subject + '.'],
    RAISED: (c) => ['خطة القطاع بانتظار اعتمادك', 'رفع منسق قطاع ' + c.sectorName + ' الخطة لاعتمادها وإرسالها للمراجعة.'],
    SHARED: (c) => ['تحديث على خطة قطاعكم', 'قام فريق التخطيط بتحديث/مشاركة خطة قطاع ' + c.sectorName + '. يرجى المراجعة والاستكمال.'],
  };
  function emit(event, opts) {
    const [title, body] = TMPL[event](opts.ctx || {});
    const seen = new Set();
    (opts.recipients || []).forEach((r) => {
      if (!r || !r.Id || seen.has(r.Id)) return; seen.add(r.Id);
      insert('Notifications', { UserId: r.Id, Type: event, Title: title, Body: body, EntityType: opts.entityType || null, EntityId: opts.entityId || null, Link: opts.link || null, IsRead: 0, CreatedAt: nowIso() });
      if (opts.sendEmail !== false && r.Email) insert('EmailQueue', { ToAddress: r.Email, ToName: r.NameAr, Subject: '[Annual Planning Hub] ' + title, Body: body, Status: 'PENDING', RetryCount: 0, CreatedAt: nowIso() });
    });
  }
  const mkTask = (uid, type, title, et, eid, priority) => { if (uid) insert('Tasks', { UserId: uid, Type: type, Title: title, EntityType: et || null, EntityId: eid || null, Priority: priority || 'MEDIUM', DueDate: null, Status: 'OPEN', CreatedAt: nowIso() }); };
  function doneTasks(et, eid, type) { where('Tasks', (t) => t.Status === 'OPEN' && t.EntityType === et && t.EntityId === eid && (!type || t.Type === type)).forEach((t) => { t.Status = 'DONE'; t.CompletedAt = nowIso(); }); }

  const ENTITY_LABEL = (et, eid) => { const map = { AnnualObjective: ['AnnualObjectives', 'Title'], Initiative: ['Initiatives', 'Name'], Challenge: ['Challenges', 'Title'], Dependency: ['Dependencies', 'Description'] }; const m = map[et]; if (!m) return et + '#' + eid; const row = find(m[0], (x) => x.Id === eid); return row ? row[m[1]] : et + '#' + eid; };

  // entity CRUD config
  const ENT = {
    objectives: { table: 'AnnualObjectives', type: 'AnnualObjective', scope: 'plan', fields: ['Title', 'Description', 'OwnerUserId', 'StrategicObjectiveId', 'StrategicKpiId', 'Baseline', 'AnnualTarget', 'Achieved', 'MeasurementUnit', 'Unit', 'Polarity', 'Cumulative', 'Formula', 'TargetRationale', 'Q1Target', 'Q2Target', 'Q3Target', 'Q4Target', 'GeneralAdminId', 'AdminId', 'DueDate', 'BusinessRationale', 'ExpectedImpact', 'Status', 'Origin'], versioned: ['Title', 'AnnualTarget', 'Achieved', 'Baseline', 'DueDate', 'Status', 'StrategicObjectiveId', 'Unit', 'Polarity', 'Cumulative'] },
    challenges: { table: 'Challenges', type: 'Challenge', scope: 'plan', fields: ['Title', 'Description', 'AnnualObjectiveId', 'StrategicObjectiveId', 'Impact', 'RootCause', 'ProposedSolution', 'SupportRequired', 'RequiresExecutiveDecision', 'DiscussInOffsite', 'Status'], versioned: ['Title', 'Status', 'RequiresExecutiveDecision'] },
    dependencies: { table: 'Dependencies', type: 'Dependency', scope: 'cycle', fields: ['PlanningCycleId', 'RequestingSectorId', 'SupportingSectorId', 'Description', 'RequiredByDate', 'Status', 'Comment'], versioned: ['Status', 'RequiredByDate'] },
  };
  const pick = (data, fields) => { const o = {}; fields.forEach((f) => { if (data[f] !== undefined) o[f] = data[f]; }); return o; };
  function assertEditable(planId, user) {
    const plan = find('SectorPlans', (p) => p.Id === planId);
    if (!plan) throw err(404, 'خطة القطاع غير موجودة');
    if (!['DRAFT', 'RETURNED'].includes(plan.Status)) throw err(409, 'لا يمكن التعديل بعد إرسال الخطة (يجب إعادتها أولًا)');
    if (!user.permissions.includes('plan.view.all') && plan.SectorId !== user.sectorId) throw err(403, 'لا تملك صلاحية التعديل على خطة قطاع آخر');
    return plan;
  }

  // ---------- request handling ----------
  function requireUser() { if (!CURRENT) throw err(401, 'يلزم تسجيل الدخول'); return buildUser(CURRENT); }
  function requirePerm(user, p) { if (!user.permissions.includes(p)) throw err(403, 'لا تملك الصلاحية المطلوبة'); }

  function handle(method, path, query, body) {
    const seg = path.replace(/^\/api\//, '').split('/').filter(Boolean);
    const user = CURRENT ? buildUser(CURRENT) : null;
    const P = (perm) => { const u = requireUser(); requirePerm(u, perm); return u; };

    // ---- auth ----
    if (path === '/api/auth/login' && method === 'POST') {
      const u = find('Users', (x) => x.Username === (body.username || '').trim() && x.IsActive);
      if (!u || u.Password !== body.password) throw err(401, 'بيانات الدخول غير صحيحة');
      CURRENT = u.Id; audit(u.Id, 'LOGIN', 'User', u.Id); return { user: buildUser(u.Id) };
    }
    if (path === '/api/auth/logout') { CURRENT = null; return { ok: true }; }
    if (path === '/api/auth/me') { if (!user) throw err(401, 'غير مسجل الدخول'); return { user, authMode: 'LOCAL' }; }
    if (path === '/api/auth/dev-users') {
      return { users: where('Users', (u) => u.IsActive).map((u) => ({ Username: u.Username, NameAr: u.NameAr, SectorName: u.SectorId ? sectorName(u.SectorId) : null, Roles: where('UserRoles', (ur) => ur.UserId === u.Id).map((ur) => find('Roles', (r) => r.Id === ur.RoleId).NameAr).join('، ') })), password: DEFAULT_PASSWORD };
    }

    // ---- meta ----
    if (path === '/api/meta') return { roles: all('Roles'), permissions: all('Permissions'), sectors: where('Sectors', (s) => !s.IsDeleted), authMode: 'LOCAL', emailMode: 'LOG', environment: 'Demo' };
    if (path === '/api/sectors' && method === 'GET') return { sectors: where('Sectors', (s) => !s.IsDeleted) };
    if (path === '/api/users/lookup') { requireUser(); return { users: where('Users', (u) => u.IsActive).map((u) => ({ Id: u.Id, NameAr: u.NameAr, SectorId: u.SectorId })) }; }

    // ---- strategy ----
    if (path === '/api/strategy') {
      const pillars = where('StrategicPillars', (p) => !p.IsDeleted).sort(byOrder);
      const objectives = where('StrategicObjectives', (o) => !o.IsDeleted).sort(byOrder);
      const kpis = where('StrategicKPIs', (k) => !k.IsDeleted);
      const tree = pillars.map((p) => Object.assign({}, p, { objectives: objectives.filter((o) => o.PillarId === p.Id).map((o) => Object.assign({}, o, { kpis: kpis.filter((k) => k.StrategicObjectiveId === o.Id) })) }));
      return { pillars, objectives, kpis, tree };
    }
    if (path === '/api/strategy/pillars' && method === 'POST') { P('strategy.manage'); const id = insert('StrategicPillars', { Code: body.Code || null, NameAr: body.NameAr, NameEn: body.NameEn || body.NameAr, Description: body.Description || null, SortOrder: body.SortOrder || 0, IsDeleted: 0 }); return find('StrategicPillars', (x) => x.Id === id); }
    if (path === '/api/strategy/objectives' && method === 'POST') { P('strategy.manage'); const id = insert('StrategicObjectives', { PillarId: body.PillarId, Code: body.Code || null, NameAr: body.NameAr, NameEn: body.NameEn || body.NameAr, SortOrder: body.SortOrder || 0, IsDeleted: 0 }); return find('StrategicObjectives', (x) => x.Id === id); }
    if (path === '/api/strategy/kpis' && method === 'POST') { P('strategy.manage'); const id = insert('StrategicKPIs', { StrategicObjectiveId: body.StrategicObjectiveId, Code: body.Code || null, NameAr: body.NameAr, NameEn: body.NameEn || body.NameAr, MeasurementUnit: body.MeasurementUnit || null, IsDeleted: 0 }); return find('StrategicKPIs', (x) => x.Id === id); }
    if (seg[0] === 'strategy' && seg[1] === 'pillars' && seg[2] && method === 'DELETE') { P('strategy.manage'); upd('StrategicPillars', Number(seg[2]), { IsDeleted: 1 }); where('StrategicObjectives', (o) => o.PillarId === Number(seg[2])).forEach((o) => { o.IsDeleted = 1; }); return { deleted: true }; }
    if (seg[0] === 'strategy' && seg[1] === 'objectives' && seg[2] && method === 'DELETE') { P('strategy.manage'); upd('StrategicObjectives', Number(seg[2]), { IsDeleted: 1 }); return { deleted: true }; }
    if (seg[0] === 'strategy' && seg[1] === 'kpis' && seg[2] && method === 'DELETE') { P('strategy.manage'); upd('StrategicKPIs', Number(seg[2]), { IsDeleted: 1 }); return { deleted: true }; }

    // ---- cycles ----
    if (path === '/api/cycles' && method === 'GET') return { cycles: where('PlanningCycles', (c) => !c.IsDeleted).sort((a, b) => b.Year - a.Year || b.Id - a.Id) };
    if (path === '/api/cycles' && method === 'POST') { const u = P('cycle.manage'); if (!body.Name || !body.Year) throw err(400, 'الاسم والسنة مطلوبان'); const id = insert('PlanningCycles', { Name: body.Name, Year: Number(body.Year), StartDate: body.StartDate || null, SubmissionDeadline: body.SubmissionDeadline || null, ReviewDeadline: body.ReviewDeadline || null, OffsiteDate: body.OffsiteDate || null, FinalApprovalDate: body.FinalApprovalDate || null, Status: 'DRAFT', IsDeleted: 0, CreatedBy: u.id, CreatedAt: nowIso(), RowVersion: 1 }); audit(u.id, 'CREATE', 'PlanningCycle', id); return find('PlanningCycles', (x) => x.Id === id); }
    if (seg[0] === 'cycles' && seg[1] && seg[2] === undefined && method === 'GET') {
      const id = Number(seg[1]); const cycle = find('PlanningCycles', (c) => c.Id === id && !c.IsDeleted); if (!cycle) throw err(404, 'دورة التخطيط غير موجودة');
      const sectors = where('SectorPlans', (sp) => sp.PlanningCycleId === id).map((sp) => { const s = find('Sectors', (x) => x.Id === sp.SectorId); return { PlanId: sp.Id, Status: sp.Status, CurrentRound: sp.CurrentRound, SubmittedAt: sp.SubmittedAt, ApprovedAt: sp.ApprovedAt, SectorId: s.Id, Code: s.Code, NameAr: s.NameAr, NameEn: s.NameEn }; }).sort((a, b) => a.SectorId - b.SectorId);
      return { cycle, sectors };
    }
    if (seg[0] === 'cycles' && seg[2] === 'sectors' && method === 'POST') { const u = P('cycle.manage'); const cycleId = Number(seg[1]); (body.sectorIds || []).forEach((sid) => { if (find('PlanningCycleSectors', (x) => x.PlanningCycleId === cycleId && x.SectorId === sid)) return; insert('PlanningCycleSectors', { PlanningCycleId: cycleId, SectorId: sid }); insert('SectorPlans', { PlanningCycleId: cycleId, SectorId: sid, Status: 'DRAFT', CurrentRound: 0, CreatedAt: nowIso(), RowVersion: 1 }); }); return { ok: true }; }
    if (seg[0] === 'cycles' && seg[2] === 'status' && method === 'POST') {
      const u = P('cycle.manage'); const id = Number(seg[1]); const CS = ['DRAFT', 'OPEN_SUBMISSION', 'UNDER_REVIEW', 'RESOLUTION', 'EXECUTIVE_REVIEW', 'OFFSITE', 'FINAL_APPROVAL', 'CLOSED'];
      if (!CS.includes(body.status)) throw err(400, 'حالة غير صحيحة'); const cycle = find('PlanningCycles', (c) => c.Id === id); if (!cycle) throw err(404, 'الدورة غير موجودة');
      if (body.status === 'CLOSED') { const pend = where('DecisionCases', (d) => d.PlanningCycleId === id && d.Status === 'ESCALATED').length; if (pend) throw err(422, 'لا يمكن إغلاق الدورة وبها ' + pend + ' قرار معلّق'); }
      const old = cycle.Status; cycle.Status = body.status; cycle.RowVersion = (cycle.RowVersion || 1) + 1; audit(u.id, 'CYCLE_STATUS', 'PlanningCycle', id, old, body.status);
      if (body.status === 'OPEN_SUBMISSION') emit('CYCLE_OPENED', { recipients: where('Users', (x) => x.IsActive && where('SectorPlans', (sp) => sp.PlanningCycleId === id).some((sp) => sp.SectorId === x.SectorId)), entityType: 'PlanningCycle', entityId: id, ctx: { cycleName: cycle.Name }, link: '/#/plan' });
      if (body.status === 'FINAL_APPROVAL') emit('FINAL_APPROVAL', { recipients: where('Users', (x) => x.IsActive), entityType: 'PlanningCycle', entityId: id, ctx: { cycleName: cycle.Name }, link: '/#/' });
      return cycle;
    }

    // ---- sector plan workspace ----
    if (seg[0] === 'plans' && seg[1] && seg[2] === undefined && method === 'GET') {
      const id = Number(seg[1]); const plan = find('SectorPlans', (p) => p.Id === id); if (!plan) throw err(404, 'خطة القطاع غير موجودة');
      if (!user) throw err(401, 'غير مسجل'); assertView(user, plan);
      const s = find('Sectors', (x) => x.Id === plan.SectorId); const c = find('PlanningCycles', (x) => x.Id === plan.PlanningCycleId);
      const full = Object.assign({}, plan, { SectorName: s.NameAr, SectorCode: s.Code, CycleName: c.Name, SubmissionDeadline: c.SubmissionDeadline });
      const objectives = where('AnnualObjectives', (o) => o.SectorPlanId === id && !o.IsDeleted).sort((a, b) => b.Id - a.Id);
      const initiatives = where('Initiatives', (o) => o.SectorPlanId === id && !o.IsDeleted).sort((a, b) => b.Id - a.Id);
      const challenges = where('Challenges', (o) => o.SectorPlanId === id && !o.IsDeleted).sort((a, b) => b.Id - a.Id);
      const comments = where('ReviewComments', (rc) => rc.SectorPlanId === id && !rc.IsDeleted);
      const openComments = comments.filter((x) => ['OPEN', 'DISPUTED', 'ESCALATED'].includes(x.Status)).length;
      const total = objectives.length + initiatives.length + challenges.length;
      let incomplete = 0; objectives.forEach((o) => { if (!o.AnnualTarget || !o.StrategicObjectiveId) incomplete++; }); initiatives.forEach((i) => { if (!i.Target || !i.StartDate) incomplete++; });
      const withNotes = new Set(comments.map((x) => x.EntityType + '#' + x.EntityId));
      return { plan: full, stats: { objectives: objectives.length, initiatives: initiatives.length, challenges: challenges.length, openComments, alignedObjectives: objectives.filter((o) => o.StrategicObjectiveId).length, totalItems: total, itemsWithNotes: withNotes.size, completion: total ? Math.round(((total - incomplete) / total) * 100) : 0, editable: ['DRAFT', 'RETURNED'].includes(plan.Status) }, objectives, initiatives, challenges };
    }
    if (seg[0] === 'plans' && seg[2] && method === 'POST') return planAction(seg[2], Number(seg[1]), body, user, P);

    // ---- entities CRUD ----
    if (ENT[seg[0]] && seg[1] === undefined && method === 'GET') return { items: listEntity(seg[0], query) };
    if (ENT[seg[0]] && seg[1] && seg[2] === undefined && method === 'GET') return getEntity(seg[0], Number(seg[1]));
    if (ENT[seg[0]] && seg[1] === undefined && method === 'POST') { const u = entUser(seg[0]); return createEntity(seg[0], body, u); }
    if (ENT[seg[0]] && seg[1] && seg[2] === undefined && method === 'PUT') { const u = entUser(seg[0]); return updateEntity(seg[0], Number(seg[1]), body, u); }
    if (ENT[seg[0]] && seg[1] && seg[2] === undefined && method === 'DELETE') { const u = entUser(seg[0]); return deleteEntity(seg[0], Number(seg[1]), u); }
    if ((seg[0] === 'initiatives' || seg[0] === 'challenges') && seg[2] === 'offsite-flag' && method === 'POST') { const u = P('offsite.manage'); const c = ENT[seg[0]]; const flag = body.flag ? 1 : 0; upd(c.table, Number(seg[1]), { DiscussInOffsite: flag }); timeline(c.type, Number(seg[1]), flag ? 'تحديد للمناقشة في الـOffsite' : 'إلغاء التحديد', null, u.id); return { ok: true, flag }; }

    // ---- comments ----
    if (path === '/api/comments' && method === 'GET') {
      let cs = where('ReviewComments', (rc) => !rc.IsDeleted);
      if (query.planId) cs = cs.filter((x) => x.SectorPlanId === Number(query.planId));
      if (query.entityType) cs = cs.filter((x) => x.EntityType === query.entityType);
      if (query.entityId) cs = cs.filter((x) => x.EntityId === Number(query.entityId));
      cs = cs.sort((a, b) => a.Id - b.Id).map((c) => Object.assign({}, c, { AuthorName: uname(c.CreatedBy), responses: where('CommentResponses', (r) => r.ReviewCommentId === c.Id).sort((a, b) => a.Id - b.Id).map((r) => Object.assign({}, r, { AuthorName: uname(r.CreatedBy) })) }));
      return { comments: cs };
    }
    if (path === '/api/comments' && method === 'POST') { const u = P('review.comment'); if (!body.planId || !body.entityType || !body.entityId || !body.body) throw err(400, 'بيانات الملاحظة ناقصة'); return addComment(body, u); }
    if (seg[0] === 'comments' && seg[2] === 'respond' && method === 'POST') { const u = P('plan.edit'); if (!body.body) throw err(400, 'أدخل نص الرد'); return respondComment(Number(seg[1]), body.body, u); }
    if (seg[0] === 'comments' && seg[2] === 'status' && method === 'POST') { const u = P('review.resolve'); return setCommentStatus(Number(seg[1]), body.status, u); }
    if (seg[0] === 'comments' && seg[2] === 'escalate' && method === 'POST') { const u = P('escalation.manage'); return escalate(Number(seg[1]), body, u); }
    if (path === '/api/comments-summary') {
      const cid = query.cycleId ? Number(query.cycleId) : null;
      let cs = where('ReviewComments', (rc) => !rc.IsDeleted);
      if (cid) cs = cs.filter((rc) => { const sp = find('SectorPlans', (x) => x.Id === rc.SectorPlanId); return sp && sp.PlanningCycleId === cid; });
      const by = {}; cs.forEach((c) => { by[c.Status] = (by[c.Status] || 0) + 1; });
      return { total: cs.length, resolved: by.RESOLVED || 0, pendingSectorResponse: by.OPEN || 0, pendingPlanningReview: by.RESPONDED || 0, disputed: by.DISPUTED || 0, escalated: by.ESCALATED || 0 };
    }

    // ---- decisions ----
    if (path === '/api/decisions' && method === 'GET') return { decisions: where('DecisionCases', () => true).map((d) => Object.assign({}, d, { SectorName: sectorName(d.SectorId) })).sort((a, b) => (a.Status === 'ESCALATED' ? 0 : 1) - (b.Status === 'ESCALATED' ? 0 : 1) || b.Id - a.Id) };
    if (seg[0] === 'decisions' && seg[1] && seg[2] === undefined && method === 'GET') { const id = Number(seg[1]); const dc = find('DecisionCases', (x) => x.Id === id); if (!dc) throw err(404, 'الحالة غير موجودة'); return { decisionCase: Object.assign({}, dc, { SectorName: sectorName(dc.SectorId) }), decisions: where('ExecutiveDecisions', (e) => e.DecisionCaseId === id).map((e) => Object.assign({}, e, { DecidedByName: uname(e.DecidedBy) })), timeline: getTimeline('DecisionCase', id) }; }
    if (seg[0] === 'decisions' && seg[2] === 'decide' && method === 'POST') { const u = P('executive.decide'); return decide(Number(seg[1]), body, u); }
    if (path === '/api/exec/summary') {
      const u = P('reports.view'); const cid = query.cycleId ? Number(query.cycleId) : latestCycleId();
      const plans = where('SectorPlans', (sp) => sp.PlanningCycleId === cid); const by = {}; plans.forEach((p) => { by[p.Status] = (by[p.Status] || 0) + 1; });
      const cards = where('DecisionCases', (d) => d.PlanningCycleId === cid && d.Status === 'ESCALATED').map((d) => ({ Id: d.Id, Topic: d.Topic, SectorPosition: d.SectorPosition, PlanningPosition: d.PlanningPosition, Recommendation: d.Recommendation, Impact: d.Impact, SectorName: sectorName(d.SectorId) }));
      return { cycleId: cid, overallCompletion: plans.length ? Math.round(((by.APPROVED || 0) / plans.length) * 100) : 0, sectorsApproved: by.APPROVED || 0, sectorsUnderReview: (by.SUBMITTED || 0) + (by.UNDER_REVIEW || 0), decisionsRequired: cards.length, cards };
    }

    // ---- dashboards ----
    if (path === '/api/dashboard/planning') return dashPlanning(P, query);
    if (path === '/api/dashboard/alignment') return dashAlignment(P, query);

    // ---- offsite ----
    if (path === '/api/offsite' && method === 'GET') { P('reports.view'); const cid = query.cycleId ? Number(query.cycleId) : latestCycleId(); return offsiteView(cid); }
    if (path === '/api/offsite' && method === 'POST') { const u = P('offsite.manage'); if (!body.PlanningCycleId || !body.Topic) throw err(400, 'الدورة والموضوع مطلوبان'); const id = insert('OffsiteTopics', { PlanningCycleId: Number(body.PlanningCycleId), Topic: body.Topic, Background: body.Background || null, StrategicObjectiveId: body.StrategicObjectiveId || null, SectorId: body.SectorId || null, InitiativeId: body.InitiativeId || null, ChallengeId: body.ChallengeId || null, Issue: body.Issue || null, Options: body.Options || null, Recommendation: body.Recommendation || null, Source: body.Source || 'MANUAL', Status: 'PROPOSED', CreatedBy: u.id, CreatedAt: nowIso(), RowVersion: 1 }); emit('OFFSITE', { recipients: executives(), entityType: 'OffsiteTopic', entityId: id, ctx: { subject: body.Topic }, link: '/#/offsite' }); return find('OffsiteTopics', (x) => x.Id === id); }
    if (path === '/api/offsite/collect' && method === 'POST') {
      const u = P('offsite.manage'); const cid = Number(body.cycleId || latestCycleId()); let created = 0;
      where('Initiatives', (i) => !i.IsDeleted && i.DiscussInOffsite && spInCycle(i.SectorPlanId, cid)).forEach((i) => { if (find('OffsiteTopics', (t) => t.PlanningCycleId === cid && t.InitiativeId === i.Id)) return; insert('OffsiteTopics', { PlanningCycleId: cid, Topic: 'مبادرة: ' + i.Name, Background: i.Description, InitiativeId: i.Id, SectorId: i.SectorId, StrategicObjectiveId: i.StrategicObjectiveId, Source: 'INITIATIVE', Status: 'PROPOSED', CreatedBy: u.id, CreatedAt: nowIso(), RowVersion: 1 }); created++; });
      where('Challenges', (c) => !c.IsDeleted && c.DiscussInOffsite && spInCycle(c.SectorPlanId, cid)).forEach((c) => { if (find('OffsiteTopics', (t) => t.PlanningCycleId === cid && t.ChallengeId === c.Id)) return; insert('OffsiteTopics', { PlanningCycleId: cid, Topic: 'تحدٍّ: ' + c.Title, Background: c.Description, ChallengeId: c.Id, SectorId: c.SectorId, StrategicObjectiveId: c.StrategicObjectiveId, Issue: c.Impact, Recommendation: c.ProposedSolution, Source: 'CHALLENGE', Status: 'PROPOSED', CreatedBy: u.id, CreatedAt: nowIso(), RowVersion: 1 }); created++; });
      return { created };
    }
    if (seg[0] === 'offsite' && seg[1] && method === 'POST') { const u = P('offsite.manage'); const id = Number(seg[1]); const t = find('OffsiteTopics', (x) => x.Id === id); if (!t) throw err(404, 'الموضوع غير موجود'); Object.assign(t, { DiscussionNotes: body.DiscussionNotes != null ? body.DiscussionNotes : t.DiscussionNotes, FinalDecision: body.FinalDecision != null ? body.FinalDecision : t.FinalDecision, ActionOwnerUserId: body.ActionOwnerUserId != null ? body.ActionOwnerUserId : t.ActionOwnerUserId, DueDate: body.DueDate != null ? body.DueDate : t.DueDate, Status: body.Status != null ? body.Status : t.Status, RowVersion: (t.RowVersion || 1) + 1 }); if (body.FinalDecision && body.createAction) insert('Actions', { OffsiteTopicId: id, Title: body.FinalDecision, OwnerUserId: body.ActionOwnerUserId || null, DueDate: body.DueDate || null, Status: 'OPEN', CreatedAt: nowIso() }); timeline('OffsiteTopic', id, 'تحديث موضوع الـOffsite', body.FinalDecision || null, u.id); return t; }

    // ---- my tasks / notifications ----
    if (path === '/api/my/tasks') { const u = requireUser(); const order = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 }; return { tasks: where('Tasks', (t) => t.UserId === u.id && t.Status === 'OPEN').sort((a, b) => order[a.Priority] - order[b.Priority]) }; }
    if (seg[0] === 'my' && seg[1] === 'tasks' && seg[3] === 'done' && method === 'POST') { const u = requireUser(); const t = find('Tasks', (x) => x.Id === Number(seg[2]) && x.UserId === u.id); if (t) { t.Status = 'DONE'; t.CompletedAt = nowIso(); } return { ok: true }; }
    if (path === '/api/my/notifications') { const u = requireUser(); const ns = where('Notifications', (n) => n.UserId === u.id).sort((a, b) => b.Id - a.Id).slice(0, 50); return { notifications: ns, unread: where('Notifications', (n) => n.UserId === u.id && !n.IsRead).length }; }
    if (seg[0] === 'my' && seg[1] === 'notifications' && seg[3] === 'read' && method === 'POST') { const u = requireUser(); const n = find('Notifications', (x) => x.Id === Number(seg[2]) && x.UserId === u.id); if (n) n.IsRead = 1; return { ok: true }; }
    if (path === '/api/my/notifications/read-all' && method === 'POST') { const u = requireUser(); where('Notifications', (n) => n.UserId === u.id).forEach((n) => { n.IsRead = 1; }); return { ok: true }; }

    // ---- timeline/versions/audit ----
    if (path === '/api/timeline') return { timeline: getTimeline(query.entityType, Number(query.entityId)) };
    if (path === '/api/versions') return { versions: where('EntityVersions', (v) => v.EntityType === query.entityType && v.EntityId === Number(query.entityId)).sort((a, b) => a.Id - b.Id).map((v) => Object.assign({}, v, { ChangedByName: uname(v.ChangedBy) })) };
    if (path === '/api/audit') { P('system.admin'); return { logs: where('AuditLogs', () => true).sort((a, b) => b.Id - a.Id).slice(0, 200).map((a) => Object.assign({}, a, { UserName: uname(a.UserId) })) }; }

    // ---- search ----
    if (path === '/api/search') {
      const q = (query.q || '').trim(); if (q.length < 1) return { results: [] }; const like = (s) => (s || '').includes(q); const out = [];
      where('AnnualObjectives', (o) => !o.IsDeleted && like(o.Title)).slice(0, 10).forEach((o) => out.push({ type: 'objective', id: o.Id, label: o.Title, sectorId: o.SectorId }));
      where('Initiatives', (o) => !o.IsDeleted && like(o.Name)).slice(0, 10).forEach((o) => out.push({ type: 'initiative', id: o.Id, label: o.Name, sectorId: o.SectorId }));
      where('Challenges', (o) => !o.IsDeleted && like(o.Title)).slice(0, 10).forEach((o) => out.push({ type: 'challenge', id: o.Id, label: o.Title, sectorId: o.SectorId }));
      where('DecisionCases', (o) => like(o.Topic)).slice(0, 10).forEach((o) => out.push({ type: 'decision', id: o.Id, label: o.Topic }));
      where('StrategicObjectives', (o) => !o.IsDeleted && like(o.NameAr)).slice(0, 10).forEach((o) => out.push({ type: 'strategy', id: o.Id, label: o.NameAr }));
      return { results: out };
    }

    // ---- export ----
    if (path === '/api/export/offsite') { P('reports.view'); const cid = query.cycleId ? Number(query.cycleId) : latestCycleId(); const cyc = find('PlanningCycles', (c) => c.Id === cid); return { generatedAt: nowIso(), executiveSummary: { cycle: cyc && cyc.Name, sectors: where('SectorPlans', (sp) => sp.PlanningCycleId === cid).length, approved: where('SectorPlans', (sp) => sp.PlanningCycleId === cid && sp.Status === 'APPROVED').length }, strategicAlignment: where('StrategicObjectives', (o) => !o.IsDeleted).map((o) => ({ NameAr: o.NameAr })), sectorPlans: where('SectorPlans', (sp) => sp.PlanningCycleId === cid).map((sp) => ({ Sector: sectorName(sp.SectorId), Status: sp.Status })), majorInitiatives: where('Initiatives', (i) => !i.IsDeleted && spInCycle(i.SectorPlanId, cid) && ['HIGH', 'CRITICAL'].includes(i.Priority)).map((i) => ({ Name: i.Name, Priority: i.Priority, BudgetEstimate: i.BudgetEstimate })), challenges: where('Challenges', (c) => !c.IsDeleted && spInCycle(c.SectorPlanId, cid)).map((c) => ({ Title: c.Title, Impact: c.Impact })), dependencies: where('Dependencies', (d) => d.PlanningCycleId === cid && !d.IsDeleted).map((d) => ({ Description: d.Description, Status: d.Status })), decisionsRequired: where('DecisionCases', (d) => d.PlanningCycleId === cid).map((d) => ({ Topic: d.Topic, Status: d.Status })), offsiteDiscussions: where('OffsiteTopics', (o) => o.PlanningCycleId === cid).map((o) => ({ Topic: o.Topic, FinalDecision: o.FinalDecision })) }; }

    // ---- admin ----
    if (path === '/api/admin/users') { P('user.manage'); return { users: all('Users').map((u) => ({ Id: u.Id, Username: u.Username, NameAr: u.NameAr, Email: u.Email, IsActive: u.IsActive, SectorName: u.SectorId ? sectorName(u.SectorId) : null, Roles: where('UserRoles', (ur) => ur.UserId === u.Id).map((ur) => find('Roles', (r) => r.Id === ur.RoleId).NameAr).join('، ') })) }; }
    if (path === '/api/admin/emails') { P('system.admin'); return { emails: where('EmailQueue', () => true).sort((a, b) => b.Id - a.Id).slice(0, 100) }; }
    if (path === '/api/admin/reminders/run' && method === 'POST') { P('system.admin'); return { summary: runReminders() }; }
    if (path === '/api/admin/emails/flush' && method === 'POST') { P('system.admin'); where('EmailQueue', (e) => e.Status === 'PENDING').forEach((e) => { e.Status = 'SENT'; e.SentAt = nowIso(); }); return { ok: true }; }

    // ---- settings (admin-controlled) ----
    if (path === '/api/settings' && method === 'GET') { return { settings: SETTINGS }; }
    if (path === '/api/settings' && method === 'PUT') {
      P('system.admin');
      if (body.maxReviewRounds !== undefined) SETTINGS.maxReviewRounds = Math.max(1, Number(body.maxReviewRounds) || 1);
      if (Array.isArray(body.units)) SETTINGS.units = body.units.filter(Boolean);
      if (Array.isArray(body.polarities)) SETTINGS.polarities = body.polarities;
      if (Array.isArray(body.steps)) SETTINGS.steps = body.steps.filter(Boolean);
      audit(user && user.id, 'SETTINGS', 'Settings', 0, null, body);
      return { settings: SETTINGS };
    }

    // ---- org (sectors + two-level departments) ----
    if (path === '/api/org' && method === 'GET') {
      const sid = query.sectorId ? Number(query.sectorId) : null;
      const generals = where('GeneralAdmins', (g) => !g.IsDeleted && (!sid || g.SectorId === sid));
      const admins = where('Admins', (a) => !a.IsDeleted);
      return { generals, admins };
    }
    if (path === '/api/org/general' && method === 'POST') { P('system.admin'); if (!body.SectorId || !body.NameAr) throw err(400, 'القطاع والاسم مطلوبان'); const id = insert('GeneralAdmins', { SectorId: Number(body.SectorId), NameAr: body.NameAr, IsDeleted: 0 }); return find('GeneralAdmins', (x) => x.Id === id); }
    if (seg[0] === 'org' && seg[1] === 'general' && seg[2] && method === 'DELETE') { P('system.admin'); upd('GeneralAdmins', Number(seg[2]), { IsDeleted: 1 }); where('Admins', (a) => a.GeneralAdminId === Number(seg[2])).forEach((a) => { a.IsDeleted = 1; }); return { deleted: true }; }
    if (path === '/api/org/admin' && method === 'POST') { P('system.admin'); if (!body.GeneralAdminId || !body.NameAr) throw err(400, 'الإدارة العامة والاسم مطلوبان'); const id = insert('Admins', { GeneralAdminId: Number(body.GeneralAdminId), NameAr: body.NameAr, IsDeleted: 0 }); return find('Admins', (x) => x.Id === id); }
    if (seg[0] === 'org' && seg[1] === 'admin' && seg[2] && method === 'DELETE') { P('system.admin'); upd('Admins', Number(seg[2]), { IsDeleted: 1 }); return { deleted: true }; }

    // ---- sectors add/delete ----
    if (path === '/api/sectors' && method === 'POST') {
      P('system.admin'); if (!body.Code || !body.NameAr) throw err(400, 'الرمز والاسم مطلوبان');
      const id = insert('Sectors', { Code: body.Code, NameAr: body.NameAr, NameEn: body.NameEn || body.Code, IsDeleted: 0 });
      const cid = latestCycleId();
      if (cid) { insert('PlanningCycleSectors', { PlanningCycleId: cid, SectorId: id }); insert('SectorPlans', { PlanningCycleId: cid, SectorId: id, Status: 'DRAFT', CurrentRound: 0, CreatedAt: nowIso(), RowVersion: 1 }); }
      audit(user && user.id, 'CREATE', 'Sector', id); return find('Sectors', (x) => x.Id === id);
    }
    if (seg[0] === 'sectors' && seg[1] && method === 'DELETE') { P('system.admin'); upd('Sectors', Number(seg[1]), { IsDeleted: 1 }); audit(user && user.id, 'DELETE', 'Sector', Number(seg[1])); return { deleted: true }; }

    // ---- roles & permissions (full RBAC control) ----
    if (path === '/api/admin/roles' && method === 'GET') {
      P('system.admin');
      const roles = all('Roles').map((r) => ({ Id: r.Id, Code: r.Code, NameAr: r.NameAr, permissions: where('RolePermissions', (rp) => rp.RoleId === r.Id).map((rp) => { const p = find('Permissions', (x) => x.Id === rp.PermissionId); return p && p.Code; }).filter(Boolean) }));
      return { roles, permissions: all('Permissions') };
    }
    if (seg[0] === 'admin' && seg[1] === 'roles' && seg[3] === 'perm' && method === 'POST') {
      P('system.admin'); const roleId = Number(seg[2]); const perm = find('Permissions', (p) => p.Code === body.code); if (!perm) throw err(404, 'صلاحية غير معروفة');
      const existing = find('RolePermissions', (rp) => rp.RoleId === roleId && rp.PermissionId === perm.Id);
      if (body.enabled && !existing) insert('RolePermissions', { RoleId: roleId, PermissionId: perm.Id });
      if (!body.enabled && existing) { DB.RolePermissions = DB.RolePermissions.filter((rp) => !(rp.RoleId === roleId && rp.PermissionId === perm.Id)); }
      audit(user && user.id, 'CHANGE_PERMISSION', 'Role', roleId, null, body); return { ok: true };
    }

    throw err(404, 'المسار غير موجود');
  }

  // ---------- workflow ----------
  function planAction(action, planId, body, user, P) {
    const plan = find('SectorPlans', (p) => p.Id === planId); if (!plan) throw err(404, 'خطة القطاع غير موجودة');
    if (action === 'submit') { requirePerm(P('plan.submit'), 'plan.submit');
      if (!['DRAFT', 'RETURNED'].includes(plan.Status)) throw err(409, 'لا يمكن إرسال الخطة إلا وهي مسودة أو مُعادة');
      if (where('AnnualObjectives', (o) => o.SectorPlanId === planId && !o.IsDeleted).length === 0) throw err(422, 'لا يمكن إرسال خطة بدون مؤشرات');
      const round = plan.CurrentRound + 1;
      if (round > SETTINGS.maxReviewRounds) throw err(422, 'تم بلوغ الحد المسموح لجولات المراجعة (' + SETTINGS.maxReviewRounds + ') — يتطلب قرارًا من الإدارة');
      // clear per-indicator revision flags on (re)submission
      where('AnnualObjectives', (o) => o.SectorPlanId === planId).forEach((o) => { o.NeedsRevision = 0; });
      Object.assign(plan, { Status: 'SUBMITTED', CurrentRound: round, SubmittedAt: nowIso(), SubmittedBy: user.id, RaisedToOwner: 0, RowVersion: (plan.RowVersion || 1) + 1 });
      insert('ReviewRounds', { SectorPlanId: planId, RoundNumber: round, Status: 'OPEN', OpenedAt: nowIso() });
      audit(user.id, 'SUBMIT', 'SectorPlan', planId); timeline('SectorPlan', planId, 'تم إرسال الخطة للمراجعة (جولة ' + round + ')', null, user.id);
      const t = planningTeam(); emit('SUBMISSION', { recipients: t, entityType: 'SectorPlan', entityId: planId, ctx: { sectorName: sectorName(plan.SectorId) }, link: '/#/review/' + planId }); t.forEach((r) => mkTask(r.Id, 'REVIEW', 'مراجعة خطة قطاع ' + sectorName(plan.SectorId), 'SectorPlan', planId, 'HIGH')); return plan; }
    if (action === 'start-review') { requirePerm(P('review.resolve'), 'review.resolve'); if (plan.Status !== 'SUBMITTED') throw err(409, 'الخطة ليست في حالة مُرسلة'); Object.assign(plan, { Status: 'UNDER_REVIEW', RowVersion: (plan.RowVersion || 1) + 1 }); audit(user.id, 'REVIEW_START', 'SectorPlan', planId); timeline('SectorPlan', planId, 'بدأت المراجعة', null, user.id); return plan; }
    if (action === 'return') {
      requirePerm(P('review.return'), 'review.return');
      if (!['SUBMITTED', 'UNDER_REVIEW'].includes(plan.Status)) throw err(409, 'لا يمكن إعادة الخطة في حالتها الحالية');
      // Partial return: only the selected indicators are unlocked for the sector.
      let ids = Array.isArray(body.objectiveIds) ? body.objectiveIds.map(Number) : [];
      if (!ids.length) {
        // default: indicators that carry unresolved comments
        const flagged = new Set(where('ReviewComments', (rc) => rc.SectorPlanId === planId && !rc.IsDeleted && rc.EntityType === 'AnnualObjective' && ['OPEN', 'RESPONDED', 'DISPUTED'].includes(rc.Status)).map((rc) => rc.EntityId));
        ids = [...flagged];
      }
      where('AnnualObjectives', (o) => o.SectorPlanId === planId).forEach((o) => { o.NeedsRevision = ids.includes(o.Id) ? 1 : 0; });
      Object.assign(plan, { Status: 'RETURNED', RaisedToOwner: 0, RowVersion: (plan.RowVersion || 1) + 1 });
      where('ReviewRounds', (r) => r.SectorPlanId === planId && r.Status === 'OPEN').forEach((r) => { r.Status = 'CLOSED'; r.ClosedAt = nowIso(); });
      audit(user.id, 'RETURN', 'SectorPlan', planId, null, { reason: body.reason, objectiveIds: ids });
      timeline('SectorPlan', planId, 'أُعيدت المؤشرات المحددة للتعديل (' + ids.length + ')', body.reason, user.id);
      const su = sectorUsers(plan.SectorId); emit('RETURNED', { recipients: su, entityType: 'SectorPlan', entityId: planId, ctx: { sectorName: sectorName(plan.SectorId) }, link: '/#/myplan' });
      su.forEach((r) => mkTask(r.Id, 'MODIFY', 'تعديل المؤشرات المطلوبة (' + ids.length + ')', 'SectorPlan', planId, 'HIGH'));
      return plan;
    }
    if (action === 'recall') {
      P('plan.view.all'); if (!['DRAFT', 'RETURNED', 'SUBMITTED'].includes(plan.Status)) throw err(409, 'لا يمكن سحب الخطة في حالتها الحالية');
      let round = where('ReviewRounds', (r) => r.SectorPlanId === planId && r.Status === 'OPEN').sort((a, b) => b.RoundNumber - a.RoundNumber)[0];
      if (!round) { const rn = plan.CurrentRound + 1; insert('ReviewRounds', { SectorPlanId: planId, RoundNumber: rn, Status: 'OPEN', OpenedAt: nowIso() }); Object.assign(plan, { CurrentRound: rn }); }
      Object.assign(plan, { Status: 'UNDER_REVIEW', RaisedToOwner: 0, RowVersion: (plan.RowVersion || 1) + 1 });
      audit(user.id, 'RECALL', 'SectorPlan', planId, null, body.reason); timeline('SectorPlan', planId, 'سحب فريق التخطيط الخطة من القطاع للمراجعة', body.reason, user.id);
      emit('SHARED', { recipients: sectorUsers(plan.SectorId), sendEmail: false, entityType: 'SectorPlan', entityId: planId, ctx: { sectorName: sectorName(plan.SectorId) } });
      return plan;
    }
    if (action === 'approve') { requirePerm(P('plan.approve'), 'plan.approve'); if (!['SUBMITTED', 'UNDER_REVIEW'].includes(plan.Status)) throw err(409, 'لا يمكن اعتماد خطة لم تُرسل للمراجعة'); const blocking = where('ReviewComments', (rc) => rc.SectorPlanId === planId && !rc.IsDeleted && ['OPEN', 'DISPUTED', 'ESCALATED'].includes(rc.Status)).length; if (blocking) throw err(422, 'لا يمكن الاعتماد وهناك ' + blocking + ' ملاحظة غير محلولة/مُصعّدة'); Object.assign(plan, { Status: 'APPROVED', ApprovedAt: nowIso(), ApprovedBy: user.id, RowVersion: (plan.RowVersion || 1) + 1 }); where('ReviewRounds', (r) => r.SectorPlanId === planId && r.Status === 'OPEN').forEach((r) => { r.Status = 'CLOSED'; r.ClosedAt = nowIso(); }); doneTasks('SectorPlan', planId); audit(user.id, 'APPROVE', 'SectorPlan', planId); timeline('SectorPlan', planId, 'تم اعتماد خطة القطاع', null, user.id); emit('APPROVAL', { recipients: sectorUsers(plan.SectorId), entityType: 'SectorPlan', entityId: planId, ctx: { subject: 'خطة قطاع ' + sectorName(plan.SectorId) }, link: '/#/plan/' + planId }); return plan; }
    if (action === 'reopen') { requirePerm(P('plan.approve'), 'plan.approve'); if (plan.Status !== 'APPROVED') throw err(409, 'لا يمكن إعادة الفتح إلا لخطة معتمدة'); Object.assign(plan, { Status: 'RETURNED', RowVersion: (plan.RowVersion || 1) + 1 }); audit(user.id, 'REOPEN', 'SectorPlan', planId, null, body.reason); timeline('SectorPlan', planId, 'إعادة فتح رسمية للخطة', body.reason, user.id); return plan; }
    if (action === 'raise') {
      P('plan.edit'); if (plan.SectorId !== user.sectorId && !user.permissions.includes('plan.view.all')) throw err(403, 'لا تملك صلاحية رفع خطة قطاع آخر');
      if (!['DRAFT', 'RETURNED'].includes(plan.Status)) throw err(409, 'لا يمكن الرفع في حالة الخطة الحالية');
      if (where('AnnualObjectives', (o) => o.SectorPlanId === planId && !o.IsDeleted).length === 0) throw err(422, 'لا يمكن الرفع بدون مؤشرات في الخطة');
      Object.assign(plan, { RaisedToOwner: 1, RowVersion: (plan.RowVersion || 1) + 1 });
      audit(user.id, 'RAISE', 'SectorPlan', planId); timeline('SectorPlan', planId, 'رفع المنسق الخطة لمسؤول القطاع للاعتماد', null, user.id);
      const owners = sectorOwners(plan.SectorId); emit('RAISED', { recipients: owners, entityType: 'SectorPlan', entityId: planId, ctx: { sectorName: sectorName(plan.SectorId) }, link: '/#/myplan' });
      owners.forEach((r) => mkTask(r.Id, 'APPROVE_PLAN', 'اعتماد وإرسال خطة القطاع (مرفوعة من المنسق)', 'SectorPlan', planId, 'HIGH')); return plan;
    }
    if (action === 'share') {
      P('plan.view.all'); const su = sectorUsers(plan.SectorId);
      emit('SHARED', { recipients: su, entityType: 'SectorPlan', entityId: planId, ctx: { sectorName: sectorName(plan.SectorId) }, link: '/#/myplan' });
      su.forEach((r) => mkTask(r.Id, 'MODIFY', 'مراجعة واستكمال خطة القطاع (مشاركة من فريق التخطيط)', 'SectorPlan', planId, 'MEDIUM'));
      audit(user.id, 'SHARE', 'SectorPlan', planId); timeline('SectorPlan', planId, 'شارك فريق التخطيط الخطة مع القطاع', null, user.id); return { ok: true, shared: su.length };
    }
    throw err(404, 'إجراء غير معروف');
  }

  function addComment(body, user) {
    const planId = Number(body.planId); const plan = find('SectorPlans', (p) => p.Id === planId); if (!plan) throw err(404, 'خطة القطاع غير موجودة');
    const round = where('ReviewRounds', (r) => r.SectorPlanId === planId && r.Status === 'OPEN').sort((a, b) => b.RoundNumber - a.RoundNumber)[0]; if (!round) throw err(409, 'لا توجد جولة مراجعة مفتوحة');
    const id = insert('ReviewComments', { ReviewRoundId: round.Id, SectorPlanId: planId, EntityType: body.entityType, EntityId: Number(body.entityId), FieldRef: body.fieldRef || null, Body: body.body, Status: 'OPEN', CreatedBy: user.id, CreatedAt: nowIso(), IsDeleted: 0 });
    audit(user.id, 'COMMENT', 'ReviewComment', id, null, body.body); timeline(body.entityType, Number(body.entityId), 'ملاحظة مراجعة', body.body, user.id);
    const su = sectorUsers(plan.SectorId); emit('REVIEW_COMMENT', { recipients: su, entityType: 'ReviewComment', entityId: id, ctx: { subject: ENTITY_LABEL(body.entityType, Number(body.entityId)) }, link: '/#/plan/' + planId }); su.forEach((r) => mkTask(r.Id, 'RESPOND_COMMENT', 'الرد على ملاحظة: ' + ENTITY_LABEL(body.entityType, Number(body.entityId)), 'ReviewComment', id, 'MEDIUM'));
    return find('ReviewComments', (x) => x.Id === id);
  }
  function respondComment(id, text, user) { const c = find('ReviewComments', (x) => x.Id === id && !x.IsDeleted); if (!c) throw err(404, 'الملاحظة غير موجودة'); insert('CommentResponses', { ReviewCommentId: id, Body: text, CreatedBy: user.id, CreatedAt: nowIso() }); c.Status = 'RESPONDED'; doneTasks('ReviewComment', id, 'RESPOND_COMMENT'); audit(user.id, 'RESPOND', 'ReviewComment', id, null, text); timeline(c.EntityType, c.EntityId, 'رد القطاع على الملاحظة', text, user.id); const plan = find('SectorPlans', (p) => p.Id === c.SectorPlanId); emit('RESPONSE_RECEIVED', { recipients: planningTeam(), entityType: 'ReviewComment', entityId: id, ctx: { sectorName: sectorName(plan.SectorId), subject: ENTITY_LABEL(c.EntityType, c.EntityId) }, link: '/#/review/' + plan.Id }); return { comment: c }; }
  function setCommentStatus(id, status, user) { if (!['OPEN', 'RESPONDED', 'RESOLVED', 'DISPUTED', 'ESCALATED'].includes(status)) throw err(400, 'حالة ملاحظة غير صحيحة'); const c = find('ReviewComments', (x) => x.Id === id && !x.IsDeleted); if (!c) throw err(404, 'الملاحظة غير موجودة'); const old = c.Status; c.Status = status; if (status === 'RESOLVED') doneTasks('ReviewComment', id); audit(user.id, 'COMMENT_STATUS', 'ReviewComment', id, old, status); timeline(c.EntityType, c.EntityId, 'تحديث حالة الملاحظة إلى ' + status, null, user.id); return c; }
  function escalate(commentId, payload, user) { const c = find('ReviewComments', (x) => x.Id === commentId && !x.IsDeleted); if (!c) throw err(404, 'الملاحظة غير موجودة'); const plan = find('SectorPlans', (p) => p.Id === c.SectorPlanId); const caseId = insert('DecisionCases', { PlanningCycleId: plan.PlanningCycleId, SectorId: plan.SectorId, ReviewCommentId: commentId, EntityType: c.EntityType, EntityId: c.EntityId, Topic: payload.topic || ENTITY_LABEL(c.EntityType, c.EntityId), SectorPosition: payload.sectorPosition || null, PlanningPosition: payload.planningPosition || null, SectorJustification: payload.sectorJustification || null, PlanningJustification: payload.planningJustification || null, Impact: payload.impact || null, Recommendation: payload.recommendation || null, Status: 'ESCALATED', CreatedBy: user.id, CreatedAt: nowIso(), RowVersion: 1 }); c.Status = 'ESCALATED'; audit(user.id, 'ESCALATE', 'DecisionCase', caseId); timeline(c.EntityType, c.EntityId, 'تم تصعيد الموضوع للإدارة العليا', null, user.id); const ex = executives(); emit('ESCALATION', { recipients: ex, entityType: 'DecisionCase', entityId: caseId, ctx: { subject: payload.topic || ENTITY_LABEL(c.EntityType, c.EntityId) }, link: '/#/decisions/' + caseId }); ex.forEach((r) => mkTask(r.Id, 'EXEC_DECISION', 'قرار مطلوب: ' + (payload.topic || ENTITY_LABEL(c.EntityType, c.EntityId)), 'DecisionCase', caseId, 'CRITICAL')); return find('DecisionCases', (x) => x.Id === caseId); }
  function decide(caseId, body, user) { if (!['APPROVE_SECTOR', 'APPROVE_PLANNING', 'REQUEST_MODIFICATION', 'OTHER'].includes(body.decision)) throw err(400, 'نوع قرار غير صحيح'); const dc = find('DecisionCases', (x) => x.Id === caseId); if (!dc) throw err(404, 'حالة القرار غير موجودة'); if (dc.Status === 'DECIDED') throw err(409, 'تم إصدار القرار مسبقًا'); insert('ExecutiveDecisions', { DecisionCaseId: caseId, Decision: body.decision, Comment: body.comment || null, DecidedBy: user.id, DecidedAt: nowIso() }); dc.Status = 'DECIDED'; dc.RowVersion = (dc.RowVersion || 1) + 1; if (dc.ReviewCommentId) { const rc = find('ReviewComments', (x) => x.Id === dc.ReviewCommentId); if (rc) rc.Status = body.decision === 'REQUEST_MODIFICATION' ? 'RESPONDED' : 'RESOLVED'; } doneTasks('DecisionCase', caseId, 'EXEC_DECISION'); audit(user.id, 'EXECUTIVE_DECISION', 'DecisionCase', caseId, null, body.decision); timeline('DecisionCase', caseId, 'قرار تنفيذي: ' + body.decision, body.comment, user.id); if (dc.EntityType) timeline(dc.EntityType, dc.EntityId, 'قرار تنفيذي: ' + body.decision, body.comment, user.id); emit('EXECUTIVE_DECISION', { recipients: planningTeam().concat(sectorUsers(dc.SectorId)), entityType: 'DecisionCase', entityId: caseId, ctx: { subject: dc.Topic }, link: '/#/decisions/' + caseId }); return dc; }

  // ---------- entity crud ----------
  const canPrepare = (u) => u.permissions.includes('strategy.manage');
  // permission wrapper for entity routes: objectives are editable by the sector
  // (plan.edit) OR by planning during preparation (strategy.manage).
  function entUser(name) { const u = requireUser(); if (name === 'objectives') { if (!u.permissions.includes('plan.edit') && !canPrepare(u)) throw err(403, 'لا تملك الصلاحية المطلوبة'); } else { requirePerm(u, 'plan.edit'); } return u; }
  // Access rule for an indicator (AnnualObjective) on a plan.
  // `before` is the existing row (for update/delete); null for create.
  function assertObj(plan, user, mode, before) {
    if (!['DRAFT', 'RETURNED'].includes(plan.Status)) throw err(409, 'لا يمكن التعديل بعد إرسال الخطة (يجب إعادتها أولًا)');
    const owns = user.permissions.includes('plan.edit') && plan.SectorId === user.sectorId;
    const prep = canPrepare(user);
    if (!owns && !prep) throw err(403, 'لا تملك صلاحية التعديل على هذه الخطة');
    // Partial return: the sector may only touch the flagged indicators.
    if (owns && !prep && plan.Status === 'RETURNED') {
      if (mode === 'create') throw err(409, 'أثناء المعالجة عدّل المؤشرات المطلوبة فقط — لا يمكن إضافة مؤشرات جديدة الآن');
      if (before && !before.NeedsRevision) throw err(403, 'هذا المؤشر ليس ضمن المطلوب تعديله في هذه الجولة');
    }
    if (mode === 'delete' && before && before.Origin === 'PLANNING' && !prep) throw err(403, 'لا يمكن حذف مؤشر مُسند من فريق التخطيط — يمكنك تعبئة مستهدفه فقط.');
    return { owns, prep };
  }
  function listEntity(name, query) { const c = ENT[name]; let rows = where(c.table, (r) => !r.IsDeleted); if (query.planId) rows = rows.filter((r) => r.SectorPlanId === Number(query.planId)); if (query.sectorId) rows = rows.filter((r) => r.SectorId === Number(query.sectorId)); if (query.cycleId && c.scope === 'cycle') rows = rows.filter((r) => r.PlanningCycleId === Number(query.cycleId)); if (query.status) rows = rows.filter((r) => r.Status === query.status); return rows.sort((a, b) => b.Id - a.Id); }
  function getEntity(name, id) { const c = ENT[name]; const r = find(c.table, (x) => x.Id === id && !x.IsDeleted); if (!r) throw err(404, 'العنصر غير موجود'); return r; }
  function createEntity(name, data, user) {
    const c = ENT[name]; const payload = pick(data, c.fields);
    if (c.scope === 'plan') {
      const planId = Number(data.SectorPlanId); const plan = find('SectorPlans', (p) => p.Id === planId); if (!plan) throw err(404, 'خطة القطاع غير موجودة');
      if (name === 'objectives') { assertObj(plan, user, 'create'); payload.Origin = (canPrepare(user) && data.Origin === 'PLANNING') ? 'PLANNING' : 'SECTOR'; }
      else assertEditable(planId, user);
      payload.SectorPlanId = planId; payload.SectorId = plan.SectorId;
    } else { payload.PlanningCycleId = Number(data.PlanningCycleId); }
    payload.CreatedBy = user.id; payload.IsDeleted = 0; payload.CreatedAt = nowIso(); payload.RowVersion = 1;
    const id = insert(c.table, payload); audit(user.id, 'CREATE', c.type, id, null, payload); timeline(c.type, id, 'تم الإنشاء', null, user.id); return getEntity(name, id);
  }
  function updateEntity(name, id, data, user) {
    const c = ENT[name]; const before = getEntity(name, id);
    if (c.scope === 'plan') { const plan = find('SectorPlans', (p) => p.Id === before.SectorPlanId); if (name === 'objectives') assertObj(plan, user, 'update', before); else assertEditable(before.SectorPlanId, user); }
    const payload = pick(data, c.fields); delete payload.Origin; if (Object.keys(payload).length === 0) return before;
    if (data.RowVersion !== undefined && before.RowVersion !== undefined && Number(data.RowVersion) !== before.RowVersion) throw err(409, 'تم تعديل العنصر من مستخدم آخر. حدّث الصفحة وأعد المحاولة.', 'CONCURRENCY');
    const snap = Object.assign({}, before); payload.UpdatedBy = user.id; payload.UpdatedAt = nowIso(); payload.RowVersion = (before.RowVersion || 1) + 1; upd(c.table, id, payload);
    const after = getEntity(name, id); c.versioned.forEach((f) => version(c.type, id, f, snap[f], after[f], data.Reason, user.id)); audit(user.id, 'EDIT', c.type, id, pick(snap, c.versioned), pick(after, c.versioned)); timeline(c.type, id, 'تم التعديل', data.Reason || null, user.id); return after;
  }
  function deleteEntity(name, id, user) {
    const c = ENT[name]; const before = getEntity(name, id);
    if (c.scope === 'plan') { const plan = find('SectorPlans', (p) => p.Id === before.SectorPlanId); if (name === 'objectives') assertObj(plan, user, 'delete', before); else assertEditable(before.SectorPlanId, user); }
    upd(c.table, id, { IsDeleted: 1, UpdatedBy: user.id, UpdatedAt: nowIso() }); audit(user.id, 'DELETE', c.type, id); timeline(c.type, id, 'تم الحذف', null, user.id); return { deleted: true };
  }

  // ---------- dashboards ----------
  function dashPlanning(P, query) {
    P('reports.view'); const cid = query.cycleId ? Number(query.cycleId) : latestCycleId();
    const sectors = where('SectorPlans', (sp) => sp.PlanningCycleId === cid).map((sp) => { const s = find('Sectors', (x) => x.Id === sp.SectorId); return { PlanId: sp.Id, Status: sp.Status, SectorName: s.NameAr, Code: s.Code, Objectives: where('AnnualObjectives', (o) => o.SectorPlanId === sp.Id && !o.IsDeleted).length, Initiatives: where('Initiatives', (i) => i.SectorPlanId === sp.Id && !i.IsDeleted).length, OpenComments: where('ReviewComments', (rc) => rc.SectorPlanId === sp.Id && !rc.IsDeleted && ['OPEN', 'DISPUTED', 'ESCALATED'].includes(rc.Status)).length }; }).sort((a, b) => a.PlanId - b.PlanId);
    const cm = {}; where('ReviewComments', (rc) => !rc.IsDeleted && spInCycle(rc.SectorPlanId, cid)).forEach((rc) => { cm[rc.Status] = (cm[rc.Status] || 0) + 1; });
    const approved = sectors.filter((s) => s.Status === 'APPROVED').length;
    const cyc = find('PlanningCycles', (c) => c.Id === cid); const today = nowIso().slice(0, 10);
    const overdue = where('SectorPlans', (sp) => sp.PlanningCycleId === cid && ['DRAFT', 'RETURNED'].includes(sp.Status) && cyc.SubmissionDeadline && cyc.SubmissionDeadline < today).map((sp) => ({ Id: sp.Id, SectorName: sectorName(sp.SectorId), SubmissionDeadline: cyc.SubmissionDeadline }));
    return { cycleId: cid, overallProgress: sectors.length ? Math.round((approved / sectors.length) * 100) : 0, sectors, openComments: cm.OPEN || 0, respondedComments: cm.RESPONDED || 0, resolvedComments: cm.RESOLVED || 0, disputedItems: cm.DISPUTED || 0, escalatedDecisions: where('DecisionCases', (d) => d.PlanningCycleId === cid && d.Status === 'ESCALATED').length, overdue, challenges: where('Challenges', (c) => !c.IsDeleted && spInCycle(c.SectorPlanId, cid)).length, dependencies: where('Dependencies', (d) => d.PlanningCycleId === cid && !d.IsDeleted).length };
  }
  function dashAlignment(P, query) {
    P('reports.view'); const cid = query.cycleId ? Number(query.cycleId) : latestCycleId();
    const objectives = where('StrategicObjectives', (o) => !o.IsDeleted).sort(byOrder).map((so) => {
      const inds = where('AnnualObjectives', (o) => !o.IsDeleted && spInCycle(o.SectorPlanId, cid) && o.StrategicObjectiveId === so.Id);
      const secs = new Set(inds.map((i) => find('SectorPlans', (x) => x.Id === i.SectorPlanId).SectorId));
      return Object.assign({}, so, { initiatives: inds.length, annualObjectives: inds.length, sectors: secs.size });
    });
    const total = where('AnnualObjectives', (i) => !i.IsDeleted && spInCycle(i.SectorPlanId, cid)).length;
    const aligned = where('AnnualObjectives', (i) => !i.IsDeleted && spInCycle(i.SectorPlanId, cid) && i.StrategicObjectiveId).length;
    return { cycleId: cid, objectives, objectivesWithoutInitiatives: objectives.filter((r) => r.initiatives === 0), unalignedInitiatives: total - aligned, alignmentPercentage: total ? Math.round((aligned / total) * 100) : 0 };
  }
  function offsiteView(cid) {
    return { cycleId: cid, topics: where('OffsiteTopics', (o) => o.PlanningCycleId === cid).sort((a, b) => a.Id - b.Id).map((o) => Object.assign({}, o, { SectorName: o.SectorId ? sectorName(o.SectorId) : null, ActionOwnerName: o.ActionOwnerUserId ? uname(o.ActionOwnerUserId) : null })), flaggedInitiatives: where('Initiatives', (i) => !i.IsDeleted && i.DiscussInOffsite && spInCycle(i.SectorPlanId, cid)).map((i) => Object.assign({}, i, { SectorName: sectorName(i.SectorId) })), flaggedChallenges: where('Challenges', (c) => !c.IsDeleted && c.DiscussInOffsite && spInCycle(c.SectorPlanId, cid)).map((c) => Object.assign({}, c, { SectorName: sectorName(c.SectorId) })), decisions: where('DecisionCases', (d) => d.PlanningCycleId === cid).map((d) => Object.assign({}, d, { SectorName: sectorName(d.SectorId) })) };
  }
  function runReminders() {
    const s = { deadlines: 0, pendingResponses: 0, pendingApprovals: 0, pendingDecisions: 0 };
    where('ReviewComments', (rc) => !rc.IsDeleted && rc.Status === 'OPEN').forEach(() => s.pendingResponses++);
    where('SectorPlans', (sp) => ['SUBMITTED', 'UNDER_REVIEW'].includes(sp.Status)).forEach(() => s.pendingApprovals++);
    where('DecisionCases', (d) => d.Status === 'ESCALATED').forEach(() => s.pendingDecisions++);
    return s;
  }

  // ---------- small utils ----------
  function assertView(user, plan) { if (user.permissions.includes('plan.view.all')) return; if (user.permissions.includes('plan.view.own') && plan.SectorId === user.sectorId) return; throw err(403, 'لا تملك صلاحية عرض هذه الخطة'); }
  const byOrder = (a, b) => (a.SortOrder || 0) - (b.SortOrder || 0) || a.Id - b.Id;
  const uname = (id) => { const u = id && find('Users', (x) => x.Id === id); return u ? u.NameAr : ''; };
  const spInCycle = (planId, cid) => { const sp = find('SectorPlans', (x) => x.Id === planId); return sp && sp.PlanningCycleId === cid; };
  const getTimeline = (et, eid) => where('ActivityTimeline', (t) => t.EntityType === et && t.EntityId === eid).sort((a, b) => a.Id - b.Id).map((t) => Object.assign({}, t, { UserName: uname(t.UserId) }));

  // ---------- fetch shim ----------
  seed();
  const origFetch = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = function (url, opts) {
    opts = opts || {};
    let path = String(url);
    if (!path.startsWith('/api/')) { if (origFetch) return origFetch(url, opts); return Promise.reject(new Error('offline')); }
    let query = {}; const qi = path.indexOf('?');
    if (qi > -1) { new URLSearchParams(path.slice(qi + 1)).forEach((v, k) => { query[k] = v; }); path = path.slice(0, qi); }
    const method = (opts.method || 'GET').toUpperCase();
    let body = {}; if (opts.body) { try { body = JSON.parse(opts.body); } catch { body = {}; } }
    return new Promise((resolve) => {
      let status = 200, payload;
      try { payload = handle(method, path, query, body); if (payload === undefined) payload = { ok: true }; }
      catch (e) { if (e && e.__err) { status = e.status; payload = e.body; } else { status = 500; payload = { error: 'خطأ غير متوقع في النسخة التجريبية' }; console.error(e); } }
      resolve({ ok: status < 400, status, json: () => Promise.resolve(payload), headers: { get: () => null } });
    });
  };
})();
