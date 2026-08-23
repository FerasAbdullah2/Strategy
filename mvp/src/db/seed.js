'use strict';

/**
 * Development seed data (section 40).
 *
 * Idempotent: only seeds when the database is empty. Creates roles,
 * permissions, sectors, users (one per role + sector owners/coordinators),
 * a full strategy tree, an "Annual Planning 2027" cycle, sector plans and
 * sample objectives / initiatives / challenges / dependencies so every screen
 * and the end-to-end acceptance scenario can be exercised immediately.
 *
 * Default password for ALL seed users: Cst@1234
 */

const db = require('./db');
const rbac = require('../lib/rbac');
const util = require('../lib/util');

const DEFAULT_PASSWORD = 'Cst@1234';

function isSeeded() {
  const r = db.one('SELECT COUNT(*) AS n FROM Users', []);
  return r && r.n > 0;
}

function seed({ force = false } = {}) {
  if (isSeeded() && !force) return { skipped: true };

  db.transaction(() => {
    seedRolesAndPermissions();
    const sectors = seedSectors();
    const users = seedUsers(sectors);
    seedOrg(sectors);
    const strategy = seedStrategy();
    seedNotificationRules();
    const cycle = seedCycle(sectors, users);
    seedPreparedIndicators({ sectors, users, strategy, cycle });
    seedSamplePlan({ sectors, users, strategy, cycle });
  });
  return { skipped: false };
}

// ---- Roles & permissions -------------------------------------------
function seedRolesAndPermissions() {
  const roleMeta = {
    SYSTEM_ADMIN:       { ar: 'مدير النظام', en: 'System Admin', sys: 1 },
    PLANNING_ADMIN:     { ar: 'مدير التخطيط', en: 'Planning Admin', sys: 1 },
    PLANNING_REVIEWER:  { ar: 'مراجع التخطيط', en: 'Planning Reviewer', sys: 1 },
    SECTOR_OWNER:       { ar: 'مسؤول القطاع', en: 'Sector Owner', sys: 1 },
    SECTOR_COORDINATOR: { ar: 'منسق القطاع', en: 'Sector Coordinator', sys: 1 },
    EXECUTIVE:          { ar: 'الإدارة العليا', en: 'Executive', sys: 1 },
    VIEWER:             { ar: 'مشاهد', en: 'Viewer', sys: 1 },
  };
  const roleIds = {};
  for (const [code, m] of Object.entries(roleMeta)) {
    roleIds[code] = db.insert('Roles', { Code: code, NameAr: m.ar, NameEn: m.en, IsSystem: m.sys });
  }
  const permIds = {};
  for (const [code, m] of Object.entries(rbac.PERMISSIONS)) {
    permIds[code] = db.insert('Permissions', { Code: code, NameAr: m.ar, NameEn: m.en, Category: m.category });
  }
  for (const [roleCode, perms] of Object.entries(rbac.ROLE_DEFAULTS)) {
    for (const p of perms) {
      db.insert('RolePermissions', { RoleId: roleIds[roleCode], PermissionId: permIds[p] });
    }
  }
  return roleIds;
}

// ---- Sectors & departments -----------------------------------------
function seedSectors() {
  const defs = [
    { code: 'STRAT', ar: 'قطاع الاستراتيجية والتخطيط', en: 'Strategy & Planning' },
    { code: 'COMM',  ar: 'قطاع الاتصالات', en: 'Communications' },
    { code: 'SPACE', ar: 'قطاع الفضاء', en: 'Space' },
    { code: 'TECH',  ar: 'قطاع التقنية والذكاء الاصطناعي', en: 'Technology & AI' },
    { code: 'CORP',  ar: 'قطاع التمكين المؤسسي', en: 'Corporate Enablement' },
  ];
  const sectors = {};
  for (const d of defs) {
    const id = db.insert('Sectors', { Code: d.code, NameAr: d.ar, NameEn: d.en });
    sectors[d.code] = { id, ...d };
    db.insert('Departments', { SectorId: id, NameAr: 'إدارة عامة - ' + d.ar, NameEn: 'General Dept' });
  }
  return sectors;
}

// ---- Users ----------------------------------------------------------
function seedUsers(sectors) {
  const hash = util.hashPassword(DEFAULT_PASSWORD);
  const roleId = (code) => db.one('SELECT Id FROM Roles WHERE Code=?', [code]).Id;

  const users = {};
  function make(username, nameAr, nameEn, email, sectorId, roles, employeeId) {
    const id = db.insert('Users', {
      EmployeeId: employeeId, Username: username, NameAr: nameAr, NameEn: nameEn,
      Email: email, PasswordHash: hash, SectorId: sectorId || null, IsActive: 1,
    });
    roles.forEach((r) => db.insert('UserRoles', { UserId: id, RoleId: roleId(r) }));
    users[username] = { id, username, nameAr, sectorId, roles };
    return id;
  }

  make('admin', 'مدير النظام', 'System Admin', 'admin@cst.gov.sa', null, ['SYSTEM_ADMIN'], 'E1000');
  make('planadmin', 'سارة التخطيط', 'Sara Planning', 'planadmin@cst.gov.sa', sectors.STRAT.id, ['PLANNING_ADMIN'], 'E1001');
  make('reviewer', 'خالد المراجع', 'Khalid Reviewer', 'reviewer@cst.gov.sa', sectors.STRAT.id, ['PLANNING_REVIEWER'], 'E1002');
  make('exec', 'أحمد التنفيذي', 'Ahmed Executive', 'exec@cst.gov.sa', null, ['EXECUTIVE'], 'E1003');
  make('viewer', 'نورة المشاهدة', 'Noura Viewer', 'viewer@cst.gov.sa', sectors.STRAT.id, ['VIEWER'], 'E1004');

  // ONE account per sector: "منسق القطاع" (fills + submits).
  Object.values(sectors).forEach((s, i) => {
    make(`coord_${s.code.toLowerCase()}`, `منسق ${s.ar}`, `Coordinator ${s.en}`, `coord.${s.code.toLowerCase()}@cst.gov.sa`, s.id, ['SECTOR_COORDINATOR'], `E20${i}1`);
  });
  return users;
}

// ---- Two-level org (General Administration -> Administration) --------
function seedOrg(sectors) {
  Object.values(sectors).forEach((s) => {
    const g1 = db.insert('GeneralAdmins', { SectorId: s.id, NameAr: 'الإدارة العامة الأولى - ' + s.ar, IsDeleted: 0 });
    const g2 = db.insert('GeneralAdmins', { SectorId: s.id, NameAr: 'الإدارة العامة الثانية - ' + s.ar, IsDeleted: 0 });
    db.insert('Admins', { GeneralAdminId: g1, NameAr: 'إدارة التخطيط', IsDeleted: 0 });
    db.insert('Admins', { GeneralAdminId: g1, NameAr: 'إدارة التشغيل', IsDeleted: 0 });
    db.insert('Admins', { GeneralAdminId: g2, NameAr: 'إدارة المشاريع', IsDeleted: 0 });
  });
}

// ---- Strategy tree --------------------------------------------------
function seedStrategy() {
  const pillars = [
    { ar: 'تمكين الاقتصاد الرقمي', en: 'Enabling the Digital Economy' },
    { ar: 'ريادة الفضاء والتقنيات الناشئة', en: 'Space & Emerging Tech Leadership' },
    { ar: 'بيئة تنظيمية محفزة', en: 'Enabling Regulatory Environment' },
    { ar: 'التميز المؤسسي', en: 'Corporate Excellence' },
  ];
  const objectivesByPillar = [
    [ 'رفع جاهزية البنية التحتية الرقمية', 'زيادة تبني الخدمات الرقمية' ],
    [ 'تطوير القطاع الفضائي الوطني', 'دعم الابتكار في التقنيات الناشئة' ],
    [ 'تحديث الأطر التنظيمية', 'تعزيز حماية المستهلك' ],
    [ 'تطوير القدرات المؤسسية', 'رفع كفاءة العمليات الداخلية' ],
  ];
  const objs = [];
  pillars.forEach((p, pi) => {
    const pid = db.insert('StrategicPillars', { Code: `SP${pi + 1}`, NameAr: p.ar, NameEn: p.en, SortOrder: pi });
    objectivesByPillar[pi].forEach((oAr, oi) => {
      const oid = db.insert('StrategicObjectives', { PillarId: pid, Code: `SO${pi + 1}.${oi + 1}`, NameAr: oAr, NameEn: oAr, SortOrder: oi });
      const kid = db.insert('StrategicKPIs', { StrategicObjectiveId: oid, Code: `KPI${pi + 1}.${oi + 1}`, NameAr: 'مؤشر ' + oAr, NameEn: 'KPI ' + oAr, MeasurementUnit: '%' });
      objs.push({ pillarId: pid, objectiveId: oid, kpiId: kid, nameAr: oAr });
    });
  });
  return { objectives: objs };
}

// ---- Notification rules --------------------------------------------
function seedNotificationRules() {
  const rules = [
    { EventKey: 'DEADLINE', OffsetDays: 7, Description: 'قبل الموعد بـ 7 أيام' },
    { EventKey: 'DEADLINE', OffsetDays: 3, Description: 'قبل الموعد بـ 3 أيام' },
    { EventKey: 'DEADLINE', OffsetDays: 1, Description: 'قبل الموعد بيوم' },
    { EventKey: 'DEADLINE', OffsetDays: 0, Description: 'يوم الاستحقاق' },
    { EventKey: 'DEADLINE', OffsetDays: -1, Description: 'بعد تجاوز الموعد' },
    { EventKey: 'COMMENT_PENDING', OffsetDays: null, Description: 'ملاحظة بانتظار الرد' },
    { EventKey: 'DECISION_PENDING', OffsetDays: null, Description: 'قرار تنفيذي معلّق' },
  ];
  rules.forEach((r) => db.insert('NotificationRules', { ...r, ChannelEmail: 1, ChannelInApp: 1, IsActive: 1 }));
}

// ---- Planning cycle 2027 -------------------------------------------
function seedCycle(sectors, users) {
  const year = 2027;
  const iso = (d) => d.toISOString().slice(0, 10);
  const base = new Date('2026-09-01');
  const add = (days) => iso(new Date(base.getTime() + days * 86400000));

  const cycleId = db.insert('PlanningCycles', {
    Name: 'التخطيط السنوي 2027', Year: year,
    StartDate: add(0), SubmissionDeadline: add(30), ReviewDeadline: add(50),
    OffsiteDate: add(70), FinalApprovalDate: add(85),
    Status: 'OPEN_SUBMISSION', CreatedBy: users.admin.id,
  });

  const plans = {};
  Object.values(sectors).forEach((s) => {
    db.insert('PlanningCycleSectors', { PlanningCycleId: cycleId, SectorId: s.id });
    const planId = db.insert('SectorPlans', { PlanningCycleId: cycleId, SectorId: s.id, Status: 'DRAFT' });
    plans[s.code] = planId;
  });
  return { cycleId, plans, year };
}

// ---- Planning-prepared indicators, assigned to each sector ----------
function seedPreparedIndicators({ sectors, users, strategy, cycle }) {
  const admin = users.planadmin.id;
  const objs = strategy.objectives;
  const prepared = {
    STRAT: [['نسبة تبني الخدمات الرقمية', 0], ['نضج التخطيط الاستراتيجي', 1]],
    COMM: [['تغطية شبكات الجيل الخامس', 2], ['رضا مستخدمي خدمات الاتصالات', 3]],
    SPACE: [['عدد المشاريع الفضائية الوطنية', 4], ['نمو الاستثمار في قطاع الفضاء', 4]],
    TECH: [['تبني حلول الذكاء الاصطناعي', 6], ['جاهزية البنية التقنية', 0]],
    CORP: [['كفاءة العمليات الداخلية', 7], ['رضا الموظفين', 6]],
  };
  Object.entries(prepared).forEach(([code, list]) => {
    list.forEach(([title, si]) => {
      const so = objs[si % objs.length];
      db.insert('AnnualObjectives', {
        SectorPlanId: cycle.plans[code], SectorId: sectors[code].id, Title: title,
        Description: 'مؤشر مُسند من فريق التخطيط — يرجى تعبئة خط الأساس والمستهدف السنوي.',
        StrategicObjectiveId: so.objectiveId, StrategicKpiId: so.kpiId, MeasurementUnit: '%',
        Unit: '%', Polarity: 'ASC', Cumulative: 0, DueDate: '2027-12-31',
        Status: 'DRAFT', Origin: 'PLANNING', CreatedBy: admin,
      });
    });
  });
}

// ---- Sample content for the STRAT sector ---------------------------
function seedSamplePlan({ sectors, users, strategy, cycle }) {
  const planId = cycle.plans.STRAT;
  const sectorId = sectors.STRAT.id;
  const coord = users.coord_strat.id;
  const so = strategy.objectives[0];
  const g1 = db.one('SELECT Id FROM GeneralAdmins WHERE SectorId = ? LIMIT 1', [sectorId]);
  const a1 = g1 && db.one('SELECT Id FROM Admins WHERE GeneralAdminId = ? LIMIT 1', [g1.Id]);

  db.insert('AnnualObjectives', {
    SectorPlanId: planId, SectorId: sectorId, Title: 'رفع نسبة تبني الخدمات الرقمية إلى 90%',
    Description: 'تحسين تجربة المستخدم وأتمتة الخدمات الأكثر طلبًا.', OwnerUserId: coord,
    StrategicObjectiveId: so.objectiveId, StrategicKpiId: so.kpiId,
    Baseline: '75%', AnnualTarget: '90%', Achieved: '82%', MeasurementUnit: '%', Unit: '%',
    Polarity: 'ASC', Cumulative: 0, Formula: '(المعاملات الرقمية ÷ إجمالي المعاملات) × 100',
    TargetRationale: 'مواكبة مستهدف التحول الرقمي الوطني.',
    Q1Target: '80%', Q2Target: '84%', Q3Target: '87%', Q4Target: '90%',
    GeneralAdminId: g1 ? g1.Id : null, AdminId: a1 ? a1.Id : null,
    DueDate: '2027-12-31', BusinessRationale: 'رفع رضا المستفيدين.',
    ExpectedImpact: 'تحسين مؤشر التحول الرقمي.', Status: 'DRAFT', Origin: 'SECTOR', CreatedBy: coord,
  });

  const chId = db.insert('Challenges', {
    SectorPlanId: planId, SectorId: sectorId, Title: 'نقص الكوادر التقنية المتخصصة',
    Description: 'صعوبة استقطاب مطورين ذوي خبرة.', StrategicObjectiveId: so.objectiveId,
    Impact: 'تأخر تنفيذ المؤشرات الرقمية.', RootCause: 'منافسة سوق العمل.',
    ProposedSolution: 'برنامج استقطاب وتأهيل داخلي.', SupportRequired: 'دعم من التمكين المؤسسي',
    RequiresExecutiveDecision: 1, Status: 'OPEN', CreatedBy: coord,
  });
  db.insert('ChallengeSectors', { ChallengeId: chId, SectorId: sectorId });
  db.insert('ChallengeSectors', { ChallengeId: chId, SectorId: sectors.CORP.id });

  db.insert('Dependencies', {
    PlanningCycleId: cycle.cycleId, RequestingSectorId: sectorId, SupportingSectorId: sectors.TECH.id,
    Description: 'الحاجة لفريق دعم تقني.', RequiredByDate: '2027-02-01',
    Status: 'PENDING', CreatedBy: coord,
  });
}

module.exports = { seed, isSeeded, DEFAULT_PASSWORD };

// Allow running directly: `node src/db/seed.js`
if (require.main === module) {
  db.init();
  const res = seed({ force: process.argv.includes('--force') });
  // eslint-disable-next-line no-console
  console.log(res.skipped ? 'Database already seeded (use --force to reseed).' : 'Seed complete.');
}
