'use strict';

/**
 * Generic CRUD for the four planning-item types (objectives, initiatives,
 * challenges, dependencies) with:
 *   - workflow guard: a plan can only be edited while DRAFT or RETURNED (s.12)
 *   - sector isolation: you edit your own sector unless you have plan.view.all
 *   - field-level version history + activity timeline + audit (s.14,27,34)
 */

const db = require('../db/db');
const audit = require('../services/auditService');
const { HttpError } = require('../lib/http');

const ENTITIES = {
  objectives: {
    table: 'AnnualObjectives', type: 'AnnualObjective', labelCol: 'Title', scope: 'plan',
    fields: ['Title', 'Description', 'OwnerUserId', 'StrategicObjectiveId', 'StrategicKpiId',
      'Baseline', 'AnnualTarget', 'Achieved', 'MeasurementUnit', 'Unit', 'Polarity', 'Cumulative',
      'Formula', 'TargetRationale', 'Q1Target', 'Q2Target', 'Q3Target', 'Q4Target',
      'GeneralAdminId', 'AdminId', 'DueDate', 'BusinessRationale', 'ExpectedImpact', 'Status', 'Origin'],
    versioned: ['Title', 'AnnualTarget', 'Achieved', 'Baseline', 'DueDate', 'Status', 'StrategicObjectiveId', 'Unit', 'Polarity', 'Cumulative'],
  },
  initiatives: {
    table: 'Initiatives', type: 'Initiative', labelCol: 'Name', scope: 'plan',
    fields: ['AnnualObjectiveId', 'Name', 'Description', 'OwnerUserId', 'StrategicObjectiveId',
      'StrategicKpiId', 'StartDate', 'EndDate', 'ExpectedOutcome', 'Kpi', 'Target',
      'BudgetEstimate', 'Priority', 'Dependency', 'Risk', 'SupportRequired', 'Status',
      'DiscussInOffsite'],
    versioned: ['Name', 'Target', 'BudgetEstimate', 'Priority', 'EndDate', 'Status'],
  },
  challenges: {
    table: 'Challenges', type: 'Challenge', labelCol: 'Title', scope: 'plan',
    fields: ['Title', 'Description', 'AnnualObjectiveId', 'InitiativeId', 'StrategicObjectiveId',
      'Impact', 'RootCause', 'ProposedSolution', 'SupportRequired', 'RequiresExecutiveDecision',
      'DiscussInOffsite', 'Status'],
    versioned: ['Title', 'Status', 'RequiresExecutiveDecision'],
  },
  dependencies: {
    table: 'Dependencies', type: 'Dependency', labelCol: 'Description', scope: 'cycle',
    fields: ['PlanningCycleId', 'RequestingSectorId', 'SupportingSectorId', 'InitiativeId',
      'Description', 'RequiredByDate', 'Status', 'Comment'],
    versioned: ['Status', 'RequiredByDate'],
  },
};

function config(name) {
  const c = ENTITIES[name];
  if (!c) throw new HttpError(404, 'نوع عنصر غير معروف');
  return c;
}

// Guard: is this sector plan editable by this user right now?
function assertPlanEditable(planId, user) {
  const plan = db.one('SELECT * FROM SectorPlans WHERE Id = ?', [planId]);
  if (!plan) throw new HttpError(404, 'خطة القطاع غير موجودة');
  if (!['DRAFT', 'RETURNED'].includes(plan.Status)) {
    throw new HttpError(409, 'لا يمكن التعديل بعد إرسال الخطة (يجب إعادتها أولًا)');
  }
  const crossSector = user.permissions.includes('plan.view.all');
  if (!crossSector && plan.SectorId !== user.sectorId) {
    throw new HttpError(403, 'لا تملك صلاحية التعديل على خطة قطاع آخر');
  }
  return plan;
}

const canPrepare = (user) => user.permissions.includes('strategy.manage');

// Access rule for an indicator (AnnualObjective). `before` is the existing row
// for update/delete (null for create). Enforces partial-return locking.
function assertObjectiveAccess(plan, user, mode, before) {
  if (!['DRAFT', 'RETURNED'].includes(plan.Status)) {
    throw new HttpError(409, 'لا يمكن التعديل بعد إرسال الخطة (يجب إعادتها أولًا)');
  }
  const owns = user.permissions.includes('plan.edit') && plan.SectorId === user.sectorId;
  const prep = canPrepare(user);
  if (!owns && !prep) throw new HttpError(403, 'لا تملك صلاحية التعديل على هذه الخطة');
  if (owns && !prep && plan.Status === 'RETURNED') {
    if (mode === 'create') throw new HttpError(409, 'أثناء المعالجة عدّل المؤشرات المطلوبة فقط — لا يمكن إضافة مؤشرات جديدة الآن');
    if (before && !before.NeedsRevision) throw new HttpError(403, 'هذا المؤشر ليس ضمن المطلوب تعديله في هذه الجولة');
  }
  if (mode === 'delete' && before && before.Origin === 'PLANNING' && !prep) {
    throw new HttpError(403, 'لا يمكن حذف مؤشر مُسند من فريق التخطيط — يمكنك تعبئة مستهدفه فقط.');
  }
  return { owns, prep };
}

function pick(data, fields) {
  const out = {};
  for (const f of fields) if (data[f] !== undefined) out[f] = data[f];
  return out;
}

function list(name, query) {
  const c = config(name);
  const where = ['IsDeleted = 0'];
  const params = [];
  if (query.planId) { where.push('SectorPlanId = ?'); params.push(Number(query.planId)); }
  if (query.sectorId) { where.push('SectorId = ?'); params.push(Number(query.sectorId)); }
  if (query.cycleId && c.scope === 'cycle') { where.push('PlanningCycleId = ?'); params.push(Number(query.cycleId)); }
  if (query.status) { where.push('Status = ?'); params.push(query.status); }
  const rows = db.all(`SELECT * FROM ${c.table} WHERE ${where.join(' AND ')} ORDER BY Id DESC`, params);
  return rows;
}

function getOne(name, id) {
  const c = config(name);
  const row = db.one(`SELECT * FROM ${c.table} WHERE Id = ? AND IsDeleted = 0`, [id]);
  if (!row) throw new HttpError(404, 'العنصر غير موجود');
  return row;
}

function create(name, data, user, ip) {
  const c = config(name);
  const payload = pick(data, c.fields);

  if (c.scope === 'plan') {
    const planId = Number(data.SectorPlanId);
    const plan = db.one('SELECT * FROM SectorPlans WHERE Id = ?', [planId]);
    if (!plan) throw new HttpError(404, 'خطة القطاع غير موجودة');
    if (name === 'objectives') {
      assertObjectiveAccess(plan, user, 'create');
      // Planning explicitly assigns (Origin=PLANNING); anything else is sector-added.
      payload.Origin = (canPrepare(user) && data.Origin === 'PLANNING') ? 'PLANNING' : 'SECTOR';
    } else {
      assertPlanEditable(planId, user);
    }
    payload.SectorPlanId = planId;
    payload.SectorId = plan.SectorId;
  } else {
    payload.PlanningCycleId = Number(data.PlanningCycleId);
  }
  payload.CreatedBy = user.id;
  const id = db.insert(c.table, payload);

  audit.log({ userId: user.id, action: 'CREATE', entityType: c.type, entityId: id, newValue: payload, ip });
  audit.timeline({ entityType: c.type, entityId: id, event: 'تم الإنشاء', userId: user.id });
  return getOne(name, id);
}

function updateEntity(name, id, data, user, ip) {
  const c = config(name);
  const before = getOne(name, id);
  if (c.scope === 'plan') {
    if (name === 'objectives') {
      const plan = db.one('SELECT * FROM SectorPlans WHERE Id = ?', [before.SectorPlanId]);
      assertObjectiveAccess(plan, user, 'update', before);
    } else {
      assertPlanEditable(before.SectorPlanId, user);
    }
  }

  const payload = pick(data, c.fields);
  delete payload.Origin; // origin is set at creation, never changed on update
  if (Object.keys(payload).length === 0) return before;

  // Optimistic concurrency (section 35).
  if (data.RowVersion !== undefined && before.RowVersion !== undefined) {
    if (Number(data.RowVersion) !== before.RowVersion) {
      throw new HttpError(409, 'تم تعديل العنصر من مستخدم آخر. حدّث الصفحة وأعد المحاولة.', 'CONCURRENCY');
    }
  }
  payload.UpdatedBy = user.id;
  payload.UpdatedAt = new Date().toISOString();
  if (before.RowVersion !== undefined) payload.RowVersion = before.RowVersion + 1;

  const changed = db.update(c.table, id, payload, before.RowVersion !== undefined ? { expectedRowVersion: before.RowVersion } : {});
  if (changed === 0) throw new HttpError(409, 'تعذّر الحفظ بسبب تعارض في النسخة.', 'CONCURRENCY');

  const after = getOne(name, id);
  audit.trackChanges({ entityType: c.type, entityId: id, before, after, fields: c.versioned, reason: data.Reason, changedBy: user.id });
  audit.log({ userId: user.id, action: 'EDIT', entityType: c.type, entityId: id, oldValue: pick(before, c.versioned), newValue: pick(after, c.versioned), ip });
  audit.timeline({ entityType: c.type, entityId: id, event: 'تم التعديل', detail: data.Reason || null, userId: user.id });
  return after;
}

function softDelete(name, id, user, ip) {
  const c = config(name);
  const before = getOne(name, id);
  if (c.scope === 'plan') {
    if (name === 'objectives') {
      const plan = db.one('SELECT * FROM SectorPlans WHERE Id = ?', [before.SectorPlanId]);
      assertObjectiveAccess(plan, user, 'delete', before);
    } else {
      assertPlanEditable(before.SectorPlanId, user);
    }
  }
  db.update(c.table, id, { IsDeleted: 1, UpdatedBy: user.id, UpdatedAt: new Date().toISOString() });
  audit.log({ userId: user.id, action: 'DELETE', entityType: c.type, entityId: id, ip });
  audit.timeline({ entityType: c.type, entityId: id, event: 'تم الحذف', userId: user.id });
  return { deleted: true };
}

module.exports = { ENTITIES, config, list, getOne, create, updateEntity, softDelete, assertPlanEditable };
