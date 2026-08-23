'use strict';

/**
 * REST API router (no framework). Maps HTTP verbs + paths to handlers,
 * enforcing authentication and RBAC permission checks per route.
 *
 * Frontend -> API -> SQLite. The frontend never touches the DB directly.
 */

const db = require('../db/db');
const config = require('../config');
const auth = require('../services/authService');
const workflow = require('../services/workflowService');
const notify = require('../services/notificationService');
const audit = require('../services/auditService');
const reminder = require('../services/reminderJob');
const email = require('../services/emailService');
const settings = require('../services/settingsService');
const rbac = require('../lib/rbac');
const entities = require('./entities');
const { HttpError } = require('../lib/http');

// ---- Route table ----------------------------------------------------
const routes = [];
function on(method, path, opts, handler) {
  if (typeof opts === 'function') { handler = opts; opts = {}; }
  const keys = [];
  const regex = new RegExp('^' + path.replace(/:([A-Za-z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, regex, keys, permission: opts.permission, handler });
}

async function dispatch(ctx) {
  for (const r of routes) {
    if (r.method !== ctx.method) continue;
    const m = ctx.pathname.match(r.regex);
    if (!m) continue;
    ctx.params = {};
    r.keys.forEach((k, i) => { ctx.params[k] = decodeURIComponent(m[i + 1]); });
    if (r.permission) {
      if (!ctx.user) throw new HttpError(401, 'يلزم تسجيل الدخول');
      if (!rbac.can(ctx.user, r.permission)) throw new HttpError(403, 'لا تملك الصلاحية المطلوبة');
    }
    return { handled: true, result: await r.handler(ctx) };
  }
  return { handled: false };
}

// ==================== AUTH ====================
on('POST', '/api/auth/login', async (ctx) => {
  const { username, password } = ctx.body || {};
  if (!username || !password) throw new HttpError(400, 'أدخل اسم المستخدم وكلمة المرور');
  const res = auth.login(String(username).trim(), String(password), ctx.ip);
  if (!res) throw new HttpError(401, 'بيانات الدخول غير صحيحة');
  ctx.setSession(res.token);
  return { user: res.user };
});

on('POST', '/api/auth/logout', async (ctx) => {
  auth.logout(ctx.token);
  ctx.clearSession();
  return { ok: true };
});

on('GET', '/api/auth/me', async (ctx) => {
  if (!ctx.user) throw new HttpError(401, 'غير مسجل الدخول');
  return { user: ctx.user, authMode: config.auth.mode };
});

// Convenience for the dev login screen (only in LOCAL mode).
on('GET', '/api/auth/dev-users', async () => {
  if (config.auth.mode !== 'LOCAL') return { users: [] };
  const users = db.all(
    `SELECT u.Username, u.NameAr, s.NameAr AS SectorName,
            (SELECT GROUP_CONCAT(r.NameAr, '، ') FROM UserRoles ur JOIN Roles r ON r.Id=ur.RoleId WHERE ur.UserId=u.Id) AS Roles
       FROM Users u LEFT JOIN Sectors s ON s.Id=u.SectorId WHERE u.IsActive=1 ORDER BY u.Id`
  );
  return { users, password: require('../db/seed').DEFAULT_PASSWORD };
});

// ==================== META / REFERENCE ====================
on('GET', '/api/meta', async () => ({
  roles: db.all('SELECT Id, Code, NameAr, NameEn FROM Roles ORDER BY Id'),
  permissions: db.all('SELECT Id, Code, NameAr, NameEn, Category FROM Permissions ORDER BY Category, Id'),
  sectors: db.all('SELECT Id, Code, NameAr, NameEn FROM Sectors WHERE IsDeleted=0 ORDER BY Id'),
  authMode: config.auth.mode, emailMode: config.email.mode, environment: config.environment,
}));

on('GET', '/api/sectors', async () => ({ sectors: db.all('SELECT * FROM Sectors WHERE IsDeleted=0 ORDER BY Id') }));

// Lightweight people lookup for owner/action-owner selects (any signed-in user).
on('GET', '/api/users/lookup', async (ctx) => {
  if (!ctx.user) throw new HttpError(401, 'غير مسجل');
  return { users: db.all('SELECT Id, NameAr, SectorId FROM Users WHERE IsActive=1 ORDER BY NameAr') };
});

// ==================== PLANNING CYCLES ====================
const CYCLE_STATUSES = ['DRAFT', 'OPEN_SUBMISSION', 'UNDER_REVIEW', 'RESOLUTION', 'EXECUTIVE_REVIEW', 'OFFSITE', 'FINAL_APPROVAL', 'CLOSED'];

on('GET', '/api/cycles', async () => ({
  cycles: db.all('SELECT * FROM PlanningCycles WHERE IsDeleted=0 ORDER BY Year DESC, Id DESC'),
}));

on('GET', '/api/cycles/:id', async (ctx) => {
  const id = Number(ctx.params.id);
  const cycle = db.one('SELECT * FROM PlanningCycles WHERE Id=? AND IsDeleted=0', [id]);
  if (!cycle) throw new HttpError(404, 'دورة التخطيط غير موجودة');
  const sectors = db.all(
    `SELECT sp.Id AS PlanId, sp.Status, sp.CurrentRound, sp.SubmittedAt, sp.ApprovedAt,
            s.Id AS SectorId, s.Code, s.NameAr, s.NameEn
       FROM SectorPlans sp JOIN Sectors s ON s.Id=sp.SectorId
      WHERE sp.PlanningCycleId=? ORDER BY s.Id`, [id]);
  return { cycle, sectors };
});

on('POST', '/api/cycles', { permission: 'cycle.manage' }, async (ctx) => {
  const b = ctx.body || {};
  if (!b.Name || !b.Year) throw new HttpError(400, 'الاسم والسنة مطلوبان');
  const id = db.insert('PlanningCycles', {
    Name: b.Name, Year: Number(b.Year), StartDate: b.StartDate || null,
    SubmissionDeadline: b.SubmissionDeadline || null, ReviewDeadline: b.ReviewDeadline || null,
    OffsiteDate: b.OffsiteDate || null, FinalApprovalDate: b.FinalApprovalDate || null,
    Status: 'DRAFT', CreatedBy: ctx.user.id,
  });
  audit.log({ userId: ctx.user.id, action: 'CREATE', entityType: 'PlanningCycle', entityId: id, newValue: b, ip: ctx.ip });
  return db.one('SELECT * FROM PlanningCycles WHERE Id=?', [id]);
});

// Add sectors to a cycle (creates their sector plans).
on('POST', '/api/cycles/:id/sectors', { permission: 'cycle.manage' }, async (ctx) => {
  const cycleId = Number(ctx.params.id);
  const ids = (ctx.body && ctx.body.sectorIds) || [];
  db.transaction(() => {
    for (const sid of ids) {
      const exists = db.one('SELECT 1 AS x FROM PlanningCycleSectors WHERE PlanningCycleId=? AND SectorId=?', [cycleId, sid]);
      if (exists) continue;
      db.insert('PlanningCycleSectors', { PlanningCycleId: cycleId, SectorId: sid });
      db.insert('SectorPlans', { PlanningCycleId: cycleId, SectorId: sid, Status: 'DRAFT' });
    }
  });
  audit.log({ userId: ctx.user.id, action: 'EDIT', entityType: 'PlanningCycle', entityId: cycleId, newValue: { addSectors: ids }, ip: ctx.ip });
  return { ok: true };
});

on('POST', '/api/cycles/:id/status', { permission: 'cycle.manage' }, async (ctx) => {
  const id = Number(ctx.params.id);
  const status = ctx.body && ctx.body.status;
  if (!CYCLE_STATUSES.includes(status)) throw new HttpError(400, 'حالة غير صحيحة');
  const cycle = db.one('SELECT * FROM PlanningCycles WHERE Id=?', [id]);
  if (!cycle) throw new HttpError(404, 'الدورة غير موجودة');

  // Validation (section 45): cannot close with pending decisions.
  if (status === 'CLOSED') {
    const pending = db.one(`SELECT COUNT(*) AS n FROM DecisionCases WHERE PlanningCycleId=? AND Status='ESCALATED'`, [id]).n;
    if (pending > 0) throw new HttpError(422, `لا يمكن إغلاق الدورة وبها ${pending} قرار معلّق`);
  }
  db.update('PlanningCycles', id, { Status: status, UpdatedAt: new Date().toISOString(), UpdatedBy: ctx.user.id, RowVersion: cycle.RowVersion + 1 });
  audit.log({ userId: ctx.user.id, action: 'CYCLE_STATUS', entityType: 'PlanningCycle', entityId: id, oldValue: cycle.Status, newValue: status, ip: ctx.ip });

  if (status === 'OPEN_SUBMISSION') {
    const recips = db.all(`SELECT DISTINCT u.Id, u.Email, u.NameAr FROM Users u JOIN SectorPlans sp ON sp.SectorId=u.SectorId WHERE sp.PlanningCycleId=? AND u.IsActive=1`, [id]);
    notify.emit('CYCLE_OPENED', { recipients: recips, entityType: 'PlanningCycle', entityId: id, ctx: { cycleName: cycle.Name }, link: '/#/plan' });
  }
  if (status === 'FINAL_APPROVAL') {
    const all = db.all('SELECT Id, Email, NameAr FROM Users WHERE IsActive=1', []);
    notify.emit('FINAL_APPROVAL', { recipients: all, entityType: 'PlanningCycle', entityId: id, ctx: { cycleName: cycle.Name }, link: '/#/' });
  }
  return db.one('SELECT * FROM PlanningCycles WHERE Id=?', [id]);
});

// ==================== STRATEGY ====================
on('GET', '/api/strategy', async () => {
  const pillars = db.all('SELECT * FROM StrategicPillars WHERE IsDeleted=0 ORDER BY SortOrder, Id');
  const objectives = db.all('SELECT * FROM StrategicObjectives WHERE IsDeleted=0 ORDER BY SortOrder, Id');
  const kpis = db.all('SELECT * FROM StrategicKPIs WHERE IsDeleted=0 ORDER BY Id');
  const tree = pillars.map((p) => ({
    ...p,
    objectives: objectives.filter((o) => o.PillarId === p.Id).map((o) => ({
      ...o, kpis: kpis.filter((k) => k.StrategicObjectiveId === o.Id),
    })),
  }));
  return { pillars, objectives, kpis, tree };
});

on('POST', '/api/strategy/pillars', { permission: 'strategy.manage' }, async (ctx) => {
  const b = ctx.body || {};
  const id = db.insert('StrategicPillars', { Code: b.Code || null, NameAr: b.NameAr, NameEn: b.NameEn || b.NameAr, Description: b.Description || null, SortOrder: b.SortOrder || 0 });
  return db.one('SELECT * FROM StrategicPillars WHERE Id=?', [id]);
});
on('POST', '/api/strategy/objectives', { permission: 'strategy.manage' }, async (ctx) => {
  const b = ctx.body || {};
  const id = db.insert('StrategicObjectives', { PillarId: b.PillarId, Code: b.Code || null, NameAr: b.NameAr, NameEn: b.NameEn || b.NameAr, Description: b.Description || null, SortOrder: b.SortOrder || 0 });
  return db.one('SELECT * FROM StrategicObjectives WHERE Id=?', [id]);
});
on('POST', '/api/strategy/kpis', { permission: 'strategy.manage' }, async (ctx) => {
  const b = ctx.body || {};
  const id = db.insert('StrategicKPIs', { StrategicObjectiveId: b.StrategicObjectiveId, Code: b.Code || null, NameAr: b.NameAr, NameEn: b.NameEn || b.NameAr, MeasurementUnit: b.MeasurementUnit || null });
  return db.one('SELECT * FROM StrategicKPIs WHERE Id=?', [id]);
});
on('DELETE', '/api/strategy/pillars/:id', { permission: 'strategy.manage' }, async (ctx) => {
  const id = Number(ctx.params.id);
  db.update('StrategicPillars', id, { IsDeleted: 1 });
  db.run('UPDATE StrategicObjectives SET IsDeleted=1 WHERE PillarId=?', [id]);
  return { deleted: true };
});
on('DELETE', '/api/strategy/objectives/:id', { permission: 'strategy.manage' }, async (ctx) => { db.update('StrategicObjectives', Number(ctx.params.id), { IsDeleted: 1 }); return { deleted: true }; });
on('DELETE', '/api/strategy/kpis/:id', { permission: 'strategy.manage' }, async (ctx) => { db.update('StrategicKPIs', Number(ctx.params.id), { IsDeleted: 1 }); return { deleted: true }; });

// ==================== SETTINGS (admin-controlled) ====================
on('GET', '/api/settings', async () => ({ settings: settings.all() }));
on('PUT', '/api/settings', { permission: 'system.admin' }, async (ctx) => {
  const b = ctx.body || {};
  if (b.maxReviewRounds !== undefined) settings.set('maxReviewRounds', Math.max(1, Number(b.maxReviewRounds) || 1));
  if (Array.isArray(b.units)) settings.set('units', b.units.filter(Boolean));
  if (Array.isArray(b.polarities)) settings.set('polarities', b.polarities);
  if (Array.isArray(b.steps)) settings.set('steps', b.steps.filter(Boolean));
  audit.log({ userId: ctx.user.id, action: 'SETTINGS', entityType: 'Settings', entityId: 0, newValue: b, ip: ctx.ip });
  return { settings: settings.all() };
});

// ==================== ORG (two-level departments) ====================
on('GET', '/api/org', async (ctx) => {
  const sid = ctx.query.sectorId ? Number(ctx.query.sectorId) : null;
  const generals = sid
    ? db.all('SELECT * FROM GeneralAdmins WHERE IsDeleted=0 AND SectorId=?', [sid])
    : db.all('SELECT * FROM GeneralAdmins WHERE IsDeleted=0');
  const admins = db.all('SELECT * FROM Admins WHERE IsDeleted=0');
  return { generals, admins };
});
on('POST', '/api/org/general', { permission: 'system.admin' }, async (ctx) => {
  const b = ctx.body || {}; if (!b.SectorId || !b.NameAr) throw new HttpError(400, 'القطاع والاسم مطلوبان');
  const id = db.insert('GeneralAdmins', { SectorId: Number(b.SectorId), NameAr: b.NameAr, IsDeleted: 0 });
  return db.one('SELECT * FROM GeneralAdmins WHERE Id=?', [id]);
});
on('DELETE', '/api/org/general/:id', { permission: 'system.admin' }, async (ctx) => {
  const id = Number(ctx.params.id); db.update('GeneralAdmins', id, { IsDeleted: 1 });
  db.run('UPDATE Admins SET IsDeleted=1 WHERE GeneralAdminId=?', [id]); return { deleted: true };
});
on('POST', '/api/org/admin', { permission: 'system.admin' }, async (ctx) => {
  const b = ctx.body || {}; if (!b.GeneralAdminId || !b.NameAr) throw new HttpError(400, 'الإدارة العامة والاسم مطلوبان');
  const id = db.insert('Admins', { GeneralAdminId: Number(b.GeneralAdminId), NameAr: b.NameAr, IsDeleted: 0 });
  return db.one('SELECT * FROM Admins WHERE Id=?', [id]);
});
on('DELETE', '/api/org/admin/:id', { permission: 'system.admin' }, async (ctx) => { db.update('Admins', Number(ctx.params.id), { IsDeleted: 1 }); return { deleted: true }; });

// ==================== SECTORS (add / delete) ====================
on('POST', '/api/sectors', { permission: 'system.admin' }, async (ctx) => {
  const b = ctx.body || {}; if (!b.Code || !b.NameAr) throw new HttpError(400, 'الرمز والاسم مطلوبان');
  const id = db.insert('Sectors', { Code: b.Code, NameAr: b.NameAr, NameEn: b.NameEn || b.Code, IsDeleted: 0 });
  const cyc = db.one('SELECT Id FROM PlanningCycles WHERE IsDeleted=0 ORDER BY Year DESC, Id DESC LIMIT 1');
  if (cyc) { db.insert('PlanningCycleSectors', { PlanningCycleId: cyc.Id, SectorId: id }); db.insert('SectorPlans', { PlanningCycleId: cyc.Id, SectorId: id, Status: 'DRAFT' }); }
  audit.log({ userId: ctx.user.id, action: 'CREATE', entityType: 'Sector', entityId: id, ip: ctx.ip });
  return db.one('SELECT * FROM Sectors WHERE Id=?', [id]);
});
on('DELETE', '/api/sectors/:id', { permission: 'system.admin' }, async (ctx) => {
  db.update('Sectors', Number(ctx.params.id), { IsDeleted: 1 });
  audit.log({ userId: ctx.user.id, action: 'DELETE', entityType: 'Sector', entityId: Number(ctx.params.id), ip: ctx.ip });
  return { deleted: true };
});

// ==================== ROLES & PERMISSIONS (full RBAC control) =========
on('GET', '/api/admin/roles', { permission: 'system.admin' }, async () => {
  const roles = db.all('SELECT Id, Code, NameAr FROM Roles ORDER BY Id').map((r) => ({
    ...r,
    permissions: db.all('SELECT p.Code AS c FROM RolePermissions rp JOIN Permissions p ON p.Id=rp.PermissionId WHERE rp.RoleId=?', [r.Id]).map((x) => x.c),
  }));
  return { roles, permissions: db.all('SELECT Id, Code, NameAr, Category FROM Permissions ORDER BY Category, Id') };
});
on('POST', '/api/admin/roles/:id/perm', { permission: 'system.admin' }, async (ctx) => {
  const roleId = Number(ctx.params.id); const b = ctx.body || {};
  const perm = db.one('SELECT Id FROM Permissions WHERE Code=?', [b.code]);
  if (!perm) throw new HttpError(404, 'صلاحية غير معروفة');
  const exists = db.one('SELECT 1 AS x FROM RolePermissions WHERE RoleId=? AND PermissionId=?', [roleId, perm.Id]);
  if (b.enabled && !exists) db.run('INSERT INTO RolePermissions (RoleId, PermissionId) VALUES (?, ?)', [roleId, perm.Id]);
  if (!b.enabled && exists) db.run('DELETE FROM RolePermissions WHERE RoleId=? AND PermissionId=?', [roleId, perm.Id]);
  audit.log({ userId: ctx.user.id, action: 'CHANGE_PERMISSION', entityType: 'Role', entityId: roleId, newValue: b, ip: ctx.ip });
  return { ok: true };
});

// ==================== SECTOR PLAN WORKSPACE ====================
on('GET', '/api/plans/:id', async (ctx) => {
  const id = Number(ctx.params.id);
  const plan = db.one(
    `SELECT sp.*, s.NameAr AS SectorName, s.Code AS SectorCode, c.Name AS CycleName, c.SubmissionDeadline
       FROM SectorPlans sp JOIN Sectors s ON s.Id=sp.SectorId JOIN PlanningCycles c ON c.Id=sp.PlanningCycleId
      WHERE sp.Id=?`, [id]);
  if (!plan) throw new HttpError(404, 'خطة القطاع غير موجودة');
  assertCanViewPlan(ctx.user, plan);

  const objectives = entities.list('objectives', { planId: id });
  const initiatives = entities.list('initiatives', { planId: id });
  const challenges = entities.list('challenges', { planId: id });
  const comments = db.all(`SELECT * FROM ReviewComments WHERE SectorPlanId=? AND IsDeleted=0 ORDER BY Id`, [id]);

  const openComments = comments.filter((c) => ['OPEN', 'DISPUTED', 'ESCALATED'].includes(c.Status)).length;
  const alignedObj = objectives.filter((o) => o.StrategicObjectiveId).length;
  const total = objectives.length + initiatives.length + challenges.length;
  const withNotes = new Set(comments.map((c) => `${c.EntityType}#${c.EntityId}`));
  const completion = total === 0 ? 0 : Math.round(((total - countIncomplete(objectives, initiatives)) / total) * 100);

  return {
    plan,
    stats: {
      objectives: objectives.length, initiatives: initiatives.length, challenges: challenges.length,
      openComments, alignedObjectives: alignedObj, totalItems: total,
      itemsWithNotes: withNotes.size, completion,
      editable: ['DRAFT', 'RETURNED'].includes(plan.Status),
    },
    objectives, initiatives, challenges,
  };
});

function countIncomplete(objectives, initiatives) {
  let n = 0;
  objectives.forEach((o) => { if (!o.AnnualTarget || !o.StrategicObjectiveId) n += 1; });
  initiatives.forEach((i) => { if (!i.Target || !i.StartDate) n += 1; });
  return n;
}

function assertCanViewPlan(user, plan) {
  if (user.permissions.includes('plan.view.all')) return;
  if (user.permissions.includes('plan.view.own') && plan.SectorId === user.sectorId) return;
  throw new HttpError(403, 'لا تملك صلاحية عرض هذه الخطة');
}

// Workflow transitions
on('POST', '/api/plans/:id/submit', { permission: 'plan.submit' }, async (ctx) =>
  workflow.submitPlan(Number(ctx.params.id), ctx.user, ctx.ip));
on('POST', '/api/plans/:id/start-review', { permission: 'review.resolve' }, async (ctx) =>
  workflow.startReview(Number(ctx.params.id), ctx.user, ctx.ip));
on('POST', '/api/plans/:id/return', { permission: 'review.return' }, async (ctx) =>
  workflow.returnPlan(Number(ctx.params.id), ctx.user, ctx.ip, ctx.body && ctx.body.reason, ctx.body && ctx.body.objectiveIds));
on('POST', '/api/plans/:id/recall', { permission: 'plan.view.all' }, async (ctx) =>
  workflow.recallPlan(Number(ctx.params.id), ctx.user, ctx.ip, ctx.body && ctx.body.reason));
on('POST', '/api/plans/:id/approve', { permission: 'plan.approve' }, async (ctx) =>
  workflow.approvePlan(Number(ctx.params.id), ctx.user, ctx.ip));
on('POST', '/api/plans/:id/reopen', { permission: 'plan.approve' }, async (ctx) =>
  workflow.reopenPlan(Number(ctx.params.id), ctx.user, ctx.ip, ctx.body && ctx.body.reason));
on('POST', '/api/plans/:id/raise', { permission: 'plan.edit' }, async (ctx) =>
  workflow.raisePlan(Number(ctx.params.id), ctx.user, ctx.ip));
on('POST', '/api/plans/:id/share', { permission: 'plan.view.all' }, async (ctx) =>
  workflow.sharePlan(Number(ctx.params.id), ctx.user, ctx.ip));

// ==================== PLANNING ITEMS (CRUD) ====================
// Objectives may be edited by the sector (plan.edit) OR prepared by planning
// (strategy.manage); the finer origin-based rules live in entities.js.
function assertEntityPermission(ctx, name) {
  if (!ctx.user) throw new HttpError(401, 'يلزم تسجيل الدخول');
  const ok = name === 'objectives'
    ? (rbac.can(ctx.user, 'plan.edit') || rbac.can(ctx.user, 'strategy.manage'))
    : rbac.can(ctx.user, 'plan.edit');
  if (!ok) throw new HttpError(403, 'لا تملك الصلاحية المطلوبة');
}
for (const name of Object.keys(entities.ENTITIES)) {
  on('GET', `/api/${name}`, async (ctx) => ({ items: entities.list(name, ctx.query) }));
  on('GET', `/api/${name}/:id`, async (ctx) => entities.getOne(name, Number(ctx.params.id)));
  on('POST', `/api/${name}`, async (ctx) => { assertEntityPermission(ctx, name); return entities.create(name, ctx.body || {}, ctx.user, ctx.ip); });
  on('PUT', `/api/${name}/:id`, async (ctx) => { assertEntityPermission(ctx, name); return entities.updateEntity(name, Number(ctx.params.id), ctx.body || {}, ctx.user, ctx.ip); });
  on('DELETE', `/api/${name}/:id`, async (ctx) => { assertEntityPermission(ctx, name); return entities.softDelete(name, Number(ctx.params.id), ctx.user, ctx.ip); });
}

// Toggle "discuss in offsite" flag (section 20). Planning/offsite owners curate
// the offsite agenda, so this is gated on offsite.manage rather than plan.edit.
on('POST', '/api/:name/:id/offsite-flag', { permission: 'offsite.manage' }, async (ctx) => {
  const name = ctx.params.name;
  if (!['initiatives', 'challenges'].includes(name)) throw new HttpError(400, 'غير مدعوم');
  const c = entities.config(name);
  const flag = ctx.body && ctx.body.flag ? 1 : 0;
  db.update(c.table, Number(ctx.params.id), { DiscussInOffsite: flag });
  audit.timeline({ entityType: c.type, entityId: Number(ctx.params.id), event: flag ? 'تحديد للمناقشة في الـOffsite' : 'إلغاء التحديد للـOffsite', userId: ctx.user.id });
  return { ok: true, flag };
});

// ==================== REVIEW COMMENTS ====================
on('GET', '/api/comments', async (ctx) => {
  const q = ctx.query;
  const where = ['IsDeleted=0'];
  const params = [];
  if (q.planId) { where.push('SectorPlanId=?'); params.push(Number(q.planId)); }
  if (q.entityType) { where.push('EntityType=?'); params.push(q.entityType); }
  if (q.entityId) { where.push('EntityId=?'); params.push(Number(q.entityId)); }
  const comments = db.all(
    `SELECT rc.*, u.NameAr AS AuthorName FROM ReviewComments rc LEFT JOIN Users u ON u.Id=rc.CreatedBy
      WHERE ${where.join(' AND ')} ORDER BY rc.Id`, params);
  const ids = comments.map((c) => c.Id);
  const responses = ids.length
    ? db.all(`SELECT cr.*, u.NameAr AS AuthorName FROM CommentResponses cr LEFT JOIN Users u ON u.Id=cr.CreatedBy WHERE cr.ReviewCommentId IN (${ids.map(() => '?').join(',')}) ORDER BY cr.Id`, ids)
    : [];
  return { comments: comments.map((c) => ({ ...c, responses: responses.filter((r) => r.ReviewCommentId === c.Id) })) };
});

on('POST', '/api/comments', { permission: 'review.comment' }, async (ctx) => {
  const b = ctx.body || {};
  if (!b.planId || !b.entityType || !b.entityId || !b.body) throw new HttpError(400, 'بيانات الملاحظة ناقصة');
  return workflow.addComment({ planId: Number(b.planId), entityType: b.entityType, entityId: Number(b.entityId), fieldRef: b.fieldRef, body: b.body }, ctx.user, ctx.ip);
});

on('POST', '/api/comments/:id/respond', { permission: 'plan.edit' }, async (ctx) => {
  const b = ctx.body || {};
  if (!b.body) throw new HttpError(400, 'أدخل نص الرد');
  return workflow.respondComment(Number(ctx.params.id), b.body, ctx.user, ctx.ip);
});

on('POST', '/api/comments/:id/status', { permission: 'review.resolve' }, async (ctx) =>
  workflow.setCommentStatus(Number(ctx.params.id), ctx.body && ctx.body.status, ctx.user, ctx.ip));

on('POST', '/api/comments/:id/escalate', { permission: 'escalation.manage' }, async (ctx) =>
  workflow.escalateComment(Number(ctx.params.id), ctx.body || {}, ctx.user, ctx.ip));

// Comment resolution dashboard (section 15).
on('GET', '/api/comments-summary', async (ctx) => {
  const cycleId = ctx.query.cycleId ? Number(ctx.query.cycleId) : null;
  const filter = cycleId ? 'WHERE sp.PlanningCycleId=?' : '';
  const params = cycleId ? [cycleId] : [];
  const rows = db.all(
    `SELECT rc.Status AS s, COUNT(*) AS n FROM ReviewComments rc
       JOIN SectorPlans sp ON sp.Id=rc.SectorPlanId ${filter}
      ${filter ? 'AND' : 'WHERE'} rc.IsDeleted=0 GROUP BY rc.Status`, params);
  const byStatus = {};
  rows.forEach((r) => { byStatus[r.s] = r.n; });
  const total = rows.reduce((a, r) => a + r.n, 0);
  return {
    total,
    resolved: byStatus.RESOLVED || 0,
    pendingSectorResponse: byStatus.OPEN || 0,
    pendingPlanningReview: byStatus.RESPONDED || 0,
    disputed: byStatus.DISPUTED || 0,
    escalated: byStatus.ESCALATED || 0,
  };
});

// ==================== DECISION CASES / EXECUTIVE ====================
on('GET', '/api/decisions', async (ctx) => {
  const rows = db.all(
    `SELECT dc.*, s.NameAr AS SectorName FROM DecisionCases dc JOIN Sectors s ON s.Id=dc.SectorId
      ORDER BY CASE dc.Status WHEN 'ESCALATED' THEN 0 ELSE 1 END, dc.Id DESC`);
  return { decisions: rows };
});

on('GET', '/api/decisions/:id', async (ctx) => {
  const id = Number(ctx.params.id);
  const dc = db.one('SELECT dc.*, s.NameAr AS SectorName FROM DecisionCases dc JOIN Sectors s ON s.Id=dc.SectorId WHERE dc.Id=?', [id]);
  if (!dc) throw new HttpError(404, 'الحالة غير موجودة');
  const decisions = db.all('SELECT ed.*, u.NameAr AS DecidedByName FROM ExecutiveDecisions ed LEFT JOIN Users u ON u.Id=ed.DecidedBy WHERE ed.DecisionCaseId=? ORDER BY ed.Id', [id]);
  return { decisionCase: dc, decisions, timeline: audit.getTimeline('DecisionCase', id) };
});

on('POST', '/api/decisions/:id/decide', { permission: 'executive.decide' }, async (ctx) =>
  workflow.decide(Number(ctx.params.id), ctx.body || {}, ctx.user, ctx.ip));

// Executive summary (section 17).
on('GET', '/api/exec/summary', { permission: 'reports.view' }, async (ctx) => {
  const cycleId = ctx.query.cycleId ? Number(ctx.query.cycleId) : latestCycleId();
  const plans = db.all('SELECT Status, COUNT(*) AS n FROM SectorPlans WHERE PlanningCycleId=? GROUP BY Status', [cycleId]);
  const byStatus = {}; plans.forEach((p) => { byStatus[p.Status] = p.n; });
  const totalPlans = plans.reduce((a, p) => a + p.n, 0);
  const approved = byStatus.APPROVED || 0;
  const decisionsRequired = db.one(`SELECT COUNT(*) AS n FROM DecisionCases WHERE PlanningCycleId=? AND Status='ESCALATED'`, [cycleId]).n;
  const cards = db.all(
    `SELECT dc.Id, dc.Topic, dc.SectorPosition, dc.PlanningPosition, dc.Recommendation, dc.Impact, s.NameAr AS SectorName
       FROM DecisionCases dc JOIN Sectors s ON s.Id=dc.SectorId WHERE dc.PlanningCycleId=? AND dc.Status='ESCALATED' ORDER BY dc.Id`, [cycleId]);
  return {
    cycleId,
    overallCompletion: totalPlans ? Math.round((approved / totalPlans) * 100) : 0,
    sectorsApproved: approved,
    sectorsUnderReview: (byStatus.SUBMITTED || 0) + (byStatus.UNDER_REVIEW || 0),
    decisionsRequired, cards,
  };
});

// ==================== DASHBOARDS ====================
on('GET', '/api/dashboard/planning', { permission: 'reports.view' }, async (ctx) => {
  const cycleId = ctx.query.cycleId ? Number(ctx.query.cycleId) : latestCycleId();
  const sectors = db.all(
    `SELECT sp.Id AS PlanId, sp.Status, s.NameAr AS SectorName, s.Code,
            (SELECT COUNT(*) FROM AnnualObjectives o WHERE o.SectorPlanId=sp.Id AND o.IsDeleted=0) AS Objectives,
            (SELECT COUNT(*) FROM Initiatives i WHERE i.SectorPlanId=sp.Id AND i.IsDeleted=0) AS Initiatives,
            (SELECT COUNT(*) FROM ReviewComments rc WHERE rc.SectorPlanId=sp.Id AND rc.IsDeleted=0 AND rc.Status IN ('OPEN','DISPUTED','ESCALATED')) AS OpenComments
       FROM SectorPlans sp JOIN Sectors s ON s.Id=sp.SectorId WHERE sp.PlanningCycleId=? ORDER BY s.Id`, [cycleId]);
  const commentAgg = db.all(
    `SELECT rc.Status AS s, COUNT(*) AS n FROM ReviewComments rc JOIN SectorPlans sp ON sp.Id=rc.SectorPlanId
      WHERE sp.PlanningCycleId=? AND rc.IsDeleted=0 GROUP BY rc.Status`, [cycleId]);
  const cm = {}; commentAgg.forEach((r) => { cm[r.s] = r.n; });
  const approved = sectors.filter((s) => s.Status === 'APPROVED').length;
  const overdue = db.all(
    `SELECT sp.Id, s.NameAr AS SectorName, c.SubmissionDeadline FROM SectorPlans sp
       JOIN Sectors s ON s.Id=sp.SectorId JOIN PlanningCycles c ON c.Id=sp.PlanningCycleId
      WHERE sp.PlanningCycleId=? AND sp.Status IN ('DRAFT','RETURNED') AND c.SubmissionDeadline < date('now')`, [cycleId]);
  return {
    cycleId,
    overallProgress: sectors.length ? Math.round((approved / sectors.length) * 100) : 0,
    sectors,
    openComments: cm.OPEN || 0, respondedComments: cm.RESPONDED || 0, resolvedComments: cm.RESOLVED || 0,
    disputedItems: cm.DISPUTED || 0,
    escalatedDecisions: db.one(`SELECT COUNT(*) AS n FROM DecisionCases WHERE PlanningCycleId=? AND Status='ESCALATED'`, [cycleId]).n,
    overdue,
    challenges: db.one(`SELECT COUNT(*) AS n FROM Challenges ch JOIN SectorPlans sp ON sp.Id=ch.SectorPlanId WHERE sp.PlanningCycleId=? AND ch.IsDeleted=0`, [cycleId]).n,
    dependencies: db.one(`SELECT COUNT(*) AS n FROM Dependencies WHERE PlanningCycleId=? AND IsDeleted=0`, [cycleId]).n,
  };
});

// Strategic alignment (section 19).
on('GET', '/api/dashboard/alignment', { permission: 'reports.view' }, async (ctx) => {
  const cycleId = ctx.query.cycleId ? Number(ctx.query.cycleId) : latestCycleId();
  const objectives = db.all('SELECT * FROM StrategicObjectives WHERE IsDeleted=0 ORDER BY SortOrder, Id');
  const rows = objectives.map((so) => {
    const initiatives = db.one(`SELECT COUNT(*) AS n FROM Initiatives i JOIN SectorPlans sp ON sp.Id=i.SectorPlanId WHERE sp.PlanningCycleId=? AND i.StrategicObjectiveId=? AND i.IsDeleted=0`, [cycleId, so.Id]).n;
    const annualObjectives = db.one(`SELECT COUNT(*) AS n FROM AnnualObjectives o JOIN SectorPlans sp ON sp.Id=o.SectorPlanId WHERE sp.PlanningCycleId=? AND o.StrategicObjectiveId=? AND o.IsDeleted=0`, [cycleId, so.Id]).n;
    const sectors = db.one(`SELECT COUNT(DISTINCT sp.SectorId) AS n FROM Initiatives i JOIN SectorPlans sp ON sp.Id=i.SectorPlanId WHERE sp.PlanningCycleId=? AND i.StrategicObjectiveId=? AND i.IsDeleted=0`, [cycleId, so.Id]).n;
    return { ...so, initiatives, annualObjectives, sectors };
  });
  const totalInit = db.one(`SELECT COUNT(*) AS n FROM Initiatives i JOIN SectorPlans sp ON sp.Id=i.SectorPlanId WHERE sp.PlanningCycleId=? AND i.IsDeleted=0`, [cycleId]).n;
  const alignedInit = db.one(`SELECT COUNT(*) AS n FROM Initiatives i JOIN SectorPlans sp ON sp.Id=i.SectorPlanId WHERE sp.PlanningCycleId=? AND i.IsDeleted=0 AND i.StrategicObjectiveId IS NOT NULL`, [cycleId]).n;
  return {
    cycleId,
    objectives: rows,
    objectivesWithoutInitiatives: rows.filter((r) => r.initiatives === 0),
    unalignedInitiatives: totalInit - alignedInit,
    alignmentPercentage: totalInit ? Math.round((alignedInit / totalInit) * 100) : 0,
  };
});

// ==================== OFFSITE ====================
on('GET', '/api/offsite', { permission: 'reports.view' }, async (ctx) => {
  const cycleId = ctx.query.cycleId ? Number(ctx.query.cycleId) : latestCycleId();
  const topics = db.all(`SELECT o.*, s.NameAr AS SectorName, u.NameAr AS ActionOwnerName FROM OffsiteTopics o LEFT JOIN Sectors s ON s.Id=o.SectorId LEFT JOIN Users u ON u.Id=o.ActionOwnerUserId WHERE o.PlanningCycleId=? ORDER BY o.Id`, [cycleId]);
  const flaggedInitiatives = db.all(`SELECT i.*, s.NameAr AS SectorName FROM Initiatives i JOIN SectorPlans sp ON sp.Id=i.SectorPlanId JOIN Sectors s ON s.Id=i.SectorId WHERE sp.PlanningCycleId=? AND i.DiscussInOffsite=1 AND i.IsDeleted=0`, [cycleId]);
  const flaggedChallenges = db.all(`SELECT ch.*, s.NameAr AS SectorName FROM Challenges ch JOIN SectorPlans sp ON sp.Id=ch.SectorPlanId JOIN Sectors s ON s.Id=ch.SectorId WHERE sp.PlanningCycleId=? AND ch.DiscussInOffsite=1 AND ch.IsDeleted=0`, [cycleId]);
  const decisions = db.all(`SELECT dc.*, s.NameAr AS SectorName FROM DecisionCases dc JOIN Sectors s ON s.Id=dc.SectorId WHERE dc.PlanningCycleId=? ORDER BY dc.Id`, [cycleId]);
  return { cycleId, topics, flaggedInitiatives, flaggedChallenges, decisions };
});

on('POST', '/api/offsite', { permission: 'offsite.manage' }, async (ctx) => {
  const b = ctx.body || {};
  if (!b.PlanningCycleId || !b.Topic) throw new HttpError(400, 'الدورة والموضوع مطلوبان');
  const id = db.insert('OffsiteTopics', {
    PlanningCycleId: Number(b.PlanningCycleId), Topic: b.Topic, Background: b.Background || null,
    StrategicObjectiveId: b.StrategicObjectiveId || null, SectorId: b.SectorId || null,
    InitiativeId: b.InitiativeId || null, ChallengeId: b.ChallengeId || null,
    Issue: b.Issue || null, Options: b.Options || null, Recommendation: b.Recommendation || null,
    Source: b.Source || 'MANUAL', Status: 'PROPOSED', CreatedBy: ctx.user.id,
  });
  notify.emit('OFFSITE', { recipients: workflow.executives(), entityType: 'OffsiteTopic', entityId: id, ctx: { subject: b.Topic }, link: '/#/offsite' });
  audit.log({ userId: ctx.user.id, action: 'CREATE', entityType: 'OffsiteTopic', entityId: id, ip: ctx.ip });
  return db.one('SELECT * FROM OffsiteTopics WHERE Id=?', [id]);
});

// Auto-collect flagged items into offsite topics (section 20).
on('POST', '/api/offsite/collect', { permission: 'offsite.manage' }, async (ctx) => {
  const cycleId = Number((ctx.body && ctx.body.cycleId) || latestCycleId());
  let created = 0;
  db.transaction(() => {
    const inits = db.all(`SELECT i.* FROM Initiatives i JOIN SectorPlans sp ON sp.Id=i.SectorPlanId WHERE sp.PlanningCycleId=? AND i.DiscussInOffsite=1 AND i.IsDeleted=0`, [cycleId]);
    for (const i of inits) {
      const exists = db.one(`SELECT 1 AS x FROM OffsiteTopics WHERE PlanningCycleId=? AND InitiativeId=?`, [cycleId, i.Id]);
      if (exists) continue;
      db.insert('OffsiteTopics', { PlanningCycleId: cycleId, Topic: 'مبادرة: ' + i.Name, Background: i.Description, InitiativeId: i.Id, SectorId: i.SectorId, StrategicObjectiveId: i.StrategicObjectiveId, Source: 'INITIATIVE', Status: 'PROPOSED', CreatedBy: ctx.user.id });
      created += 1;
    }
    const chs = db.all(`SELECT ch.* FROM Challenges ch JOIN SectorPlans sp ON sp.Id=ch.SectorPlanId WHERE sp.PlanningCycleId=? AND ch.DiscussInOffsite=1 AND ch.IsDeleted=0`, [cycleId]);
    for (const ch of chs) {
      const exists = db.one(`SELECT 1 AS x FROM OffsiteTopics WHERE PlanningCycleId=? AND ChallengeId=?`, [cycleId, ch.Id]);
      if (exists) continue;
      db.insert('OffsiteTopics', { PlanningCycleId: cycleId, Topic: 'تحدٍّ: ' + ch.Title, Background: ch.Description, ChallengeId: ch.Id, SectorId: ch.SectorId, StrategicObjectiveId: ch.StrategicObjectiveId, Issue: ch.Impact, Recommendation: ch.ProposedSolution, Source: 'CHALLENGE', Status: 'PROPOSED', CreatedBy: ctx.user.id });
      created += 1;
    }
  });
  return { created };
});

on('POST', '/api/offsite/:id', { permission: 'offsite.manage' }, async (ctx) => {
  const id = Number(ctx.params.id);
  const b = ctx.body || {};
  const topic = db.one('SELECT * FROM OffsiteTopics WHERE Id=?', [id]);
  if (!topic) throw new HttpError(404, 'الموضوع غير موجود');
  db.update('OffsiteTopics', id, {
    DiscussionNotes: b.DiscussionNotes ?? topic.DiscussionNotes,
    FinalDecision: b.FinalDecision ?? topic.FinalDecision,
    ActionOwnerUserId: b.ActionOwnerUserId ?? topic.ActionOwnerUserId,
    DueDate: b.DueDate ?? topic.DueDate,
    Status: b.Status ?? topic.Status, UpdatedAt: new Date().toISOString(), RowVersion: topic.RowVersion + 1,
  });
  // Turn a final decision into a trackable action (section 21).
  if (b.FinalDecision && b.createAction) {
    db.insert('Actions', { OffsiteTopicId: id, Title: b.FinalDecision, OwnerUserId: b.ActionOwnerUserId || null, DueDate: b.DueDate || null, Status: 'OPEN' });
  }
  audit.log({ userId: ctx.user.id, action: 'EDIT', entityType: 'OffsiteTopic', entityId: id, newValue: b, ip: ctx.ip });
  audit.timeline({ entityType: 'OffsiteTopic', entityId: id, event: 'تحديث موضوع الـOffsite', detail: b.FinalDecision || null, userId: ctx.user.id });
  return db.one('SELECT * FROM OffsiteTopics WHERE Id=?', [id]);
});

// ==================== MY TASKS / NOTIFICATIONS ====================
on('GET', '/api/my/tasks', async (ctx) => {
  if (!ctx.user) throw new HttpError(401, 'غير مسجل');
  const tasks = db.all(`SELECT * FROM Tasks WHERE UserId=? AND Status='OPEN' ORDER BY CASE Priority WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END, DueDate IS NULL, DueDate`, [ctx.user.id]);
  return { tasks };
});

on('POST', '/api/my/tasks/:id/done', async (ctx) => {
  db.run(`UPDATE Tasks SET Status='DONE', CompletedAt=datetime('now') WHERE Id=? AND UserId=?`, [Number(ctx.params.id), ctx.user.id]);
  return { ok: true };
});

on('GET', '/api/my/notifications', async (ctx) => {
  if (!ctx.user) throw new HttpError(401, 'غير مسجل');
  const notifications = db.all('SELECT * FROM Notifications WHERE UserId=? ORDER BY Id DESC LIMIT 50', [ctx.user.id]);
  const unread = db.one('SELECT COUNT(*) AS n FROM Notifications WHERE UserId=? AND IsRead=0', [ctx.user.id]).n;
  return { notifications, unread };
});

on('POST', '/api/my/notifications/:id/read', async (ctx) => {
  db.run('UPDATE Notifications SET IsRead=1 WHERE Id=? AND UserId=?', [Number(ctx.params.id), ctx.user.id]);
  return { ok: true };
});
on('POST', '/api/my/notifications/read-all', async (ctx) => {
  db.run('UPDATE Notifications SET IsRead=1 WHERE UserId=?', [ctx.user.id]);
  return { ok: true };
});

// ==================== TIMELINE / VERSIONS / AUDIT ====================
on('GET', '/api/timeline', async (ctx) => ({ timeline: audit.getTimeline(ctx.query.entityType, Number(ctx.query.entityId)) }));
on('GET', '/api/versions', async (ctx) => ({ versions: audit.getVersions(ctx.query.entityType, Number(ctx.query.entityId)) }));
on('GET', '/api/audit', { permission: 'system.admin' }, async (ctx) => ({
  logs: db.all('SELECT a.*, u.NameAr AS UserName FROM AuditLogs a LEFT JOIN Users u ON u.Id=a.UserId ORDER BY a.Id DESC LIMIT 200'),
}));

// ==================== SEARCH (section 29) ====================
on('GET', '/api/search', async (ctx) => {
  const q = `%${(ctx.query.q || '').trim()}%`;
  if (q === '%%') return { results: [] };
  const results = [];
  const push = (rows, type, labelCol) => rows.forEach((r) => results.push({ type, id: r.Id, label: r[labelCol], sectorId: r.SectorId }));
  push(db.all(`SELECT Id, Title, SectorId FROM AnnualObjectives WHERE IsDeleted=0 AND Title LIKE ? LIMIT 10`, [q]), 'objective', 'Title');
  push(db.all(`SELECT Id, Name AS Title, SectorId FROM Initiatives WHERE IsDeleted=0 AND Name LIKE ? LIMIT 10`, [q]), 'initiative', 'Title');
  push(db.all(`SELECT Id, Title, SectorId FROM Challenges WHERE IsDeleted=0 AND Title LIKE ? LIMIT 10`, [q]), 'challenge', 'Title');
  push(db.all(`SELECT Id, Topic AS Title, SectorId FROM DecisionCases WHERE Topic LIKE ? LIMIT 10`, [q]), 'decision', 'Title');
  push(db.all(`SELECT Id, NameAr AS Title FROM StrategicObjectives WHERE IsDeleted=0 AND NameAr LIKE ? LIMIT 10`, [q]), 'strategy', 'Title');
  return { results };
});

// ==================== EXPORT (section 31) ====================
on('GET', '/api/export/offsite', { permission: 'reports.view' }, async (ctx) => {
  const cycleId = ctx.query.cycleId ? Number(ctx.query.cycleId) : latestCycleId();
  const cycle = db.one('SELECT * FROM PlanningCycles WHERE Id=?', [cycleId]);
  return {
    generatedAt: new Date().toISOString(),
    executiveSummary: {
      cycle: cycle && cycle.Name,
      sectors: db.one('SELECT COUNT(*) AS n FROM SectorPlans WHERE PlanningCycleId=?', [cycleId]).n,
      approved: db.one(`SELECT COUNT(*) AS n FROM SectorPlans WHERE PlanningCycleId=? AND Status='APPROVED'`, [cycleId]).n,
    },
    strategicAlignment: db.all('SELECT NameAr FROM StrategicObjectives WHERE IsDeleted=0'),
    sectorPlans: db.all(`SELECT s.NameAr AS Sector, sp.Status FROM SectorPlans sp JOIN Sectors s ON s.Id=sp.SectorId WHERE sp.PlanningCycleId=?`, [cycleId]),
    majorInitiatives: db.all(`SELECT i.Name, i.Priority, i.BudgetEstimate FROM Initiatives i JOIN SectorPlans sp ON sp.Id=i.SectorPlanId WHERE sp.PlanningCycleId=? AND i.IsDeleted=0 AND i.Priority IN ('HIGH','CRITICAL')`, [cycleId]),
    challenges: db.all(`SELECT ch.Title, ch.Impact FROM Challenges ch JOIN SectorPlans sp ON sp.Id=ch.SectorPlanId WHERE sp.PlanningCycleId=? AND ch.IsDeleted=0`, [cycleId]),
    dependencies: db.all(`SELECT Description, Status FROM Dependencies WHERE PlanningCycleId=? AND IsDeleted=0`, [cycleId]),
    decisionsRequired: db.all(`SELECT Topic, Status FROM DecisionCases WHERE PlanningCycleId=?`, [cycleId]),
    offsiteDiscussions: db.all(`SELECT Topic, FinalDecision FROM OffsiteTopics WHERE PlanningCycleId=?`, [cycleId]),
  };
});

// ==================== ADMIN ====================
on('GET', '/api/admin/users', { permission: 'user.manage' }, async () => ({
  users: db.all(`SELECT u.Id, u.Username, u.NameAr, u.Email, u.IsActive, s.NameAr AS SectorName,
    (SELECT GROUP_CONCAT(r.NameAr, '، ') FROM UserRoles ur JOIN Roles r ON r.Id=ur.RoleId WHERE ur.UserId=u.Id) AS Roles
    FROM Users u LEFT JOIN Sectors s ON s.Id=u.SectorId ORDER BY u.Id`),
}));

on('GET', '/api/admin/emails', { permission: 'system.admin' }, async () => ({
  emails: db.all('SELECT * FROM EmailQueue ORDER BY Id DESC LIMIT 100'),
}));

on('POST', '/api/admin/reminders/run', { permission: 'system.admin' }, async () => ({ summary: reminder.runOnce() }));
on('POST', '/api/admin/emails/flush', { permission: 'system.admin' }, async () => { await email.processBatch(); return { ok: true }; });

// ---- helpers --------------------------------------------------------
function latestCycleId() {
  const c = db.one('SELECT Id FROM PlanningCycles WHERE IsDeleted=0 ORDER BY Year DESC, Id DESC LIMIT 1');
  return c ? c.Id : null;
}

module.exports = { dispatch };
