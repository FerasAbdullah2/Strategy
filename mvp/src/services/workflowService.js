'use strict';

/**
 * The planning workflow engine (sections 12-17, 45).
 *
 *   Planning Cycle -> Sector Submission -> Review -> Feedback ->
 *   Resubmission -> Agreement / Escalation -> Approval -> Offsite -> Final
 *
 * All state transitions and their validation rules live here so the workflow
 * cannot be bypassed by editing a status directly through a CRUD endpoint.
 */

const db = require('../db/db');
const audit = require('./auditService');
const notify = require('./notificationService');
const settings = require('./settingsService');
const { HttpError } = require('../lib/http');

// ---- Recipient helpers ---------------------------------------------
function planningTeam() {
  return db.all(
    `SELECT DISTINCT u.Id, u.Email, u.NameAr FROM Users u
       JOIN UserRoles ur ON ur.UserId = u.Id
       JOIN Roles r ON r.Id = ur.RoleId
      WHERE u.IsActive = 1 AND r.Code IN ('PLANNING_ADMIN','PLANNING_REVIEWER')`
  );
}
function executives() {
  return db.all(
    `SELECT DISTINCT u.Id, u.Email, u.NameAr FROM Users u
       JOIN UserRoles ur ON ur.UserId = u.Id
       JOIN Roles r ON r.Id = ur.RoleId
      WHERE u.IsActive = 1 AND r.Code = 'EXECUTIVE'`
  );
}
function sectorOwners(sectorId) {
  return db.all(
    `SELECT DISTINCT u.Id, u.Email, u.NameAr FROM Users u
       JOIN UserRoles ur ON ur.UserId = u.Id JOIN Roles r ON r.Id = ur.RoleId
      WHERE u.IsActive = 1 AND u.SectorId = ? AND r.Code = 'SECTOR_OWNER'`,
    [sectorId]
  );
}
function sectorUsers(sectorId) {
  return db.all(
    `SELECT DISTINCT u.Id, u.Email, u.NameAr FROM Users u
      WHERE u.IsActive = 1 AND u.SectorId = ?`,
    [sectorId]
  );
}
function sectorName(sectorId) {
  const s = db.one('SELECT NameAr FROM Sectors WHERE Id = ?', [sectorId]);
  return s ? s.NameAr : `#${sectorId}`;
}

// ---- Sector plan lifecycle -----------------------------------------

/** Sector Owner submits the plan for review (section 12). */
function submitPlan(planId, actor, ip) {
  const plan = db.one('SELECT * FROM SectorPlans WHERE Id = ?', [planId]);
  if (!plan) throw new HttpError(404, 'خطة القطاع غير موجودة');
  if (!['DRAFT', 'RETURNED'].includes(plan.Status)) {
    throw new HttpError(409, 'لا يمكن إرسال الخطة إلا وهي في حالة مسودة أو مُعادة');
  }
  // Validation (section 45): must contain at least one objective.
  const objCount = db.one(
    'SELECT COUNT(*) AS n FROM AnnualObjectives WHERE SectorPlanId = ? AND IsDeleted = 0',
    [planId]
  ).n;
  if (objCount === 0) throw new HttpError(422, 'لا يمكن إرسال خطة بدون مؤشرات');

  const round = plan.CurrentRound + 1;
  const maxRounds = settings.get('maxReviewRounds');
  if (round > maxRounds) throw new HttpError(422, `تم بلوغ الحد المسموح لجولات المراجعة (${maxRounds}) — يتطلب قرارًا من الإدارة`);
  db.run('UPDATE AnnualObjectives SET NeedsRevision = 0 WHERE SectorPlanId = ?', [planId]);
  db.transaction(() => {
    db.update('SectorPlans', planId, {
      Status: 'SUBMITTED',
      CurrentRound: round,
      RaisedToOwner: 0,
      SubmittedAt: new Date().toISOString(),
      SubmittedBy: actor.id,
      UpdatedAt: new Date().toISOString(),
      UpdatedBy: actor.id,
      RowVersion: plan.RowVersion + 1,
    });
    db.insert('ReviewRounds', { SectorPlanId: planId, RoundNumber: round, Status: 'OPEN' });
  });

  audit.log({ userId: actor.id, action: 'SUBMIT', entityType: 'SectorPlan', entityId: planId, ip });
  audit.timeline({ entityType: 'SectorPlan', entityId: planId, event: 'تم إرسال الخطة للمراجعة (جولة ' + round + ')', userId: actor.id });

  // Notify + task planning team.
  const recips = planningTeam();
  notify.emit('SUBMISSION', {
    recipients: recips, entityType: 'SectorPlan', entityId: planId,
    ctx: { sectorName: sectorName(plan.SectorId) }, link: `/#/review/${planId}`,
  });
  recips.forEach((r) => notify.createTask({
    userId: r.Id, type: 'REVIEW', title: `مراجعة خطة قطاع ${sectorName(plan.SectorId)}`,
    entityType: 'SectorPlan', entityId: planId, priority: 'HIGH',
  }));
  return db.one('SELECT * FROM SectorPlans WHERE Id = ?', [planId]);
}

/** Planning starts/continues the review. */
function startReview(planId, actor, ip) {
  const plan = requirePlan(planId);
  if (plan.Status !== 'SUBMITTED') throw new HttpError(409, 'الخطة ليست في حالة مُرسلة');
  db.update('SectorPlans', planId, { Status: 'UNDER_REVIEW', UpdatedAt: new Date().toISOString(), UpdatedBy: actor.id, RowVersion: plan.RowVersion + 1 });
  audit.log({ userId: actor.id, action: 'REVIEW_START', entityType: 'SectorPlan', entityId: planId, ip });
  audit.timeline({ entityType: 'SectorPlan', entityId: planId, event: 'بدأت المراجعة', userId: actor.id });
  return db.one('SELECT * FROM SectorPlans WHERE Id = ?', [planId]);
}

/** Partial return: only the selected indicators are unlocked for the sector. */
function returnPlan(planId, actor, ip, reason, objectiveIds) {
  const plan = requirePlan(planId);
  if (!['SUBMITTED', 'UNDER_REVIEW'].includes(plan.Status)) {
    throw new HttpError(409, 'لا يمكن إعادة الخطة في حالتها الحالية');
  }
  let ids = Array.isArray(objectiveIds) ? objectiveIds.map(Number) : [];
  if (!ids.length) {
    ids = db.all(
      `SELECT DISTINCT EntityId AS id FROM ReviewComments
        WHERE SectorPlanId=? AND IsDeleted=0 AND EntityType='AnnualObjective' AND Status IN ('OPEN','RESPONDED','DISPUTED')`,
      [planId]
    ).map((r) => r.id);
  }
  db.transaction(() => {
    db.run('UPDATE AnnualObjectives SET NeedsRevision = 0 WHERE SectorPlanId = ?', [planId]);
    ids.forEach((oid) => db.run('UPDATE AnnualObjectives SET NeedsRevision = 1 WHERE Id = ? AND SectorPlanId = ?', [oid, planId]));
    db.update('SectorPlans', planId, { Status: 'RETURNED', RaisedToOwner: 0, UpdatedAt: new Date().toISOString(), UpdatedBy: actor.id, RowVersion: plan.RowVersion + 1 });
    db.run(`UPDATE ReviewRounds SET Status='CLOSED', ClosedAt=datetime('now') WHERE SectorPlanId=? AND Status='OPEN'`, [planId]);
  });
  audit.log({ userId: actor.id, action: 'RETURN', entityType: 'SectorPlan', entityId: planId, newValue: { reason, objectiveIds: ids }, ip });
  audit.timeline({ entityType: 'SectorPlan', entityId: planId, event: `أُعيد ${ids.length} مؤشر للتعديل`, detail: reason, userId: actor.id });

  const recips = sectorUsers(plan.SectorId);
  notify.emit('RETURNED', { recipients: recips, entityType: 'SectorPlan', entityId: planId, ctx: { sectorName: sectorName(plan.SectorId) }, link: `/#/myplan` });
  recips.forEach((r) => notify.createTask({ userId: r.Id, type: 'MODIFY', title: `تعديل المؤشرات المطلوبة (${ids.length})`, entityType: 'SectorPlan', entityId: planId, priority: 'HIGH' }));
  return db.one('SELECT * FROM SectorPlans WHERE Id = ?', [planId]);
}

/** Planning recalls a plan that is sitting with the sector, into review. */
function recallPlan(planId, actor, ip, reason) {
  const plan = requirePlan(planId);
  if (!['DRAFT', 'RETURNED', 'SUBMITTED'].includes(plan.Status)) throw new HttpError(409, 'لا يمكن سحب الخطة في حالتها الحالية');
  db.transaction(() => {
    const open = db.one(`SELECT * FROM ReviewRounds WHERE SectorPlanId=? AND Status='OPEN' ORDER BY RoundNumber DESC LIMIT 1`, [planId]);
    let rv = plan.RowVersion;
    if (!open) {
      const rn = plan.CurrentRound + 1;
      db.insert('ReviewRounds', { SectorPlanId: planId, RoundNumber: rn, Status: 'OPEN' });
      db.update('SectorPlans', planId, { CurrentRound: rn });
    }
    db.update('SectorPlans', planId, { Status: 'UNDER_REVIEW', RaisedToOwner: 0, UpdatedAt: new Date().toISOString(), UpdatedBy: actor.id, RowVersion: rv + 1 });
  });
  audit.log({ userId: actor.id, action: 'RECALL', entityType: 'SectorPlan', entityId: planId, newValue: reason, ip });
  audit.timeline({ entityType: 'SectorPlan', entityId: planId, event: 'سحب فريق التخطيط الخطة من القطاع للمراجعة', detail: reason, userId: actor.id });
  return db.one('SELECT * FROM SectorPlans WHERE Id = ?', [planId]);
}

/** Planning approves the sector plan (section 45: only submitted/under review). */
function approvePlan(planId, actor, ip) {
  const plan = requirePlan(planId);
  if (!['SUBMITTED', 'UNDER_REVIEW'].includes(plan.Status)) {
    throw new HttpError(409, 'لا يمكن اعتماد خطة لم تُرسل للمراجعة');
  }
  // Validation (section 45): no open/disputed/escalated comments remaining.
  const blocking = db.one(
    `SELECT COUNT(*) AS n FROM ReviewComments
      WHERE SectorPlanId = ? AND IsDeleted = 0 AND Status IN ('OPEN','DISPUTED','ESCALATED')`,
    [planId]
  ).n;
  if (blocking > 0) throw new HttpError(422, `لا يمكن الاعتماد وهناك ${blocking} ملاحظة غير محلولة/مُصعّدة`);

  db.transaction(() => {
    db.update('SectorPlans', planId, {
      Status: 'APPROVED', ApprovedAt: new Date().toISOString(), ApprovedBy: actor.id,
      UpdatedAt: new Date().toISOString(), UpdatedBy: actor.id, RowVersion: plan.RowVersion + 1,
    });
    db.run(`UPDATE ReviewRounds SET Status='CLOSED', ClosedAt=datetime('now') WHERE SectorPlanId=? AND Status='OPEN'`, [planId]);
    notify.completeTasks({ entityType: 'SectorPlan', entityId: planId });
  });
  audit.log({ userId: actor.id, action: 'APPROVE', entityType: 'SectorPlan', entityId: planId, ip });
  audit.timeline({ entityType: 'SectorPlan', entityId: planId, event: 'تم اعتماد خطة القطاع', userId: actor.id });
  notify.emit('APPROVAL', { recipients: sectorUsers(plan.SectorId), entityType: 'SectorPlan', entityId: planId, ctx: { subject: `خطة قطاع ${sectorName(plan.SectorId)}` }, link: `/#/plan/${planId}` });
  return db.one('SELECT * FROM SectorPlans WHERE Id = ?', [planId]);
}

/** Coordinator raises the plan to the sector owner for approval. */
function raisePlan(planId, actor, ip) {
  const plan = requirePlan(planId);
  if (plan.SectorId !== actor.sectorId && !actor.permissions.includes('plan.view.all')) {
    throw new HttpError(403, 'لا تملك صلاحية رفع خطة قطاع آخر');
  }
  if (!['DRAFT', 'RETURNED'].includes(plan.Status)) throw new HttpError(409, 'لا يمكن الرفع في حالة الخطة الحالية');
  const objCount = db.one('SELECT COUNT(*) AS n FROM AnnualObjectives WHERE SectorPlanId = ? AND IsDeleted = 0', [planId]).n;
  if (objCount === 0) throw new HttpError(422, 'لا يمكن الرفع بدون مؤشرات في الخطة');

  db.update('SectorPlans', planId, { RaisedToOwner: 1, UpdatedAt: new Date().toISOString(), UpdatedBy: actor.id, RowVersion: plan.RowVersion + 1 });
  audit.log({ userId: actor.id, action: 'RAISE', entityType: 'SectorPlan', entityId: planId, ip });
  audit.timeline({ entityType: 'SectorPlan', entityId: planId, event: 'رفع المنسق الخطة لمسؤول القطاع للاعتماد', userId: actor.id });
  const owners = sectorOwners(plan.SectorId);
  notify.emit('RAISED', { recipients: owners, entityType: 'SectorPlan', entityId: planId, ctx: { sectorName: sectorName(plan.SectorId) }, link: `/#/myplan` });
  owners.forEach((r) => notify.createTask({ userId: r.Id, type: 'APPROVE_PLAN', title: 'اعتماد وإرسال خطة القطاع (مرفوعة من المنسق)', entityType: 'SectorPlan', entityId: planId, priority: 'HIGH' }));
  return db.one('SELECT * FROM SectorPlans WHERE Id = ?', [planId]);
}

/** Planning shares/hands the plan to the sector to complete it. */
function sharePlan(planId, actor, ip) {
  const plan = requirePlan(planId);
  const recips = sectorUsers(plan.SectorId);
  notify.emit('SHARED', { recipients: recips, entityType: 'SectorPlan', entityId: planId, ctx: { sectorName: sectorName(plan.SectorId) }, link: `/#/myplan` });
  recips.forEach((r) => notify.createTask({ userId: r.Id, type: 'MODIFY', title: 'مراجعة واستكمال خطة القطاع (مشاركة من فريق التخطيط)', entityType: 'SectorPlan', entityId: planId, priority: 'MEDIUM' }));
  audit.log({ userId: actor.id, action: 'SHARE', entityType: 'SectorPlan', entityId: planId, ip });
  audit.timeline({ entityType: 'SectorPlan', entityId: planId, event: 'شارك فريق التخطيط الخطة مع القطاع', userId: actor.id });
  return { ok: true, shared: recips.length };
}

/** Reopen an approved plan through an official action (section 45). */
function reopenPlan(planId, actor, ip, reason) {
  const plan = requirePlan(planId);
  if (plan.Status !== 'APPROVED') throw new HttpError(409, 'لا يمكن إعادة الفتح إلا لخطة معتمدة');
  db.update('SectorPlans', planId, { Status: 'RETURNED', UpdatedAt: new Date().toISOString(), UpdatedBy: actor.id, RowVersion: plan.RowVersion + 1 });
  audit.log({ userId: actor.id, action: 'REOPEN', entityType: 'SectorPlan', entityId: planId, newValue: reason, ip });
  audit.timeline({ entityType: 'SectorPlan', entityId: planId, event: 'إعادة فتح رسمية للخطة', detail: reason, userId: actor.id });
  return db.one('SELECT * FROM SectorPlans WHERE Id = ?', [planId]);
}

// ---- Comment thread lifecycle --------------------------------------

/** Planning adds a comment tied to a specific planning item (section 12). */
function addComment({ planId, entityType, entityId, fieldRef, body }, actor, ip) {
  const plan = requirePlan(planId);
  const round = db.one(`SELECT * FROM ReviewRounds WHERE SectorPlanId=? AND Status='OPEN' ORDER BY RoundNumber DESC LIMIT 1`, [planId]);
  if (!round) throw new HttpError(409, 'لا توجد جولة مراجعة مفتوحة');
  const id = db.insert('ReviewComments', {
    ReviewRoundId: round.Id, SectorPlanId: planId, EntityType: entityType, EntityId: entityId,
    FieldRef: fieldRef || null, Body: body, Status: 'OPEN', CreatedBy: actor.id,
  });
  audit.log({ userId: actor.id, action: 'COMMENT', entityType: 'ReviewComment', entityId: id, newValue: body, ip });
  audit.timeline({ entityType, entityId, event: 'ملاحظة مراجعة', detail: body, userId: actor.id });

  const recips = sectorUsers(plan.SectorId);
  notify.emit('REVIEW_COMMENT', { recipients: recips, entityType: 'ReviewComment', entityId: id, ctx: { subject: shortEntity(entityType, entityId) }, link: `/#/plan/${planId}` });
  recips.forEach((r) => notify.createTask({ userId: r.Id, type: 'RESPOND_COMMENT', title: `الرد على ملاحظة: ${shortEntity(entityType, entityId)}`, entityType: 'ReviewComment', entityId: id, priority: 'MEDIUM' }));
  return db.one('SELECT * FROM ReviewComments WHERE Id = ?', [id]);
}

/** Sector responds to a comment (section 12, 23). */
function respondComment(commentId, body, actor, ip) {
  const c = requireComment(commentId);
  const id = db.insert('CommentResponses', { ReviewCommentId: commentId, Body: body, CreatedBy: actor.id });
  db.update('ReviewComments', commentId, { Status: 'RESPONDED', UpdatedAt: new Date().toISOString(), UpdatedBy: actor.id });
  notify.completeTasks({ entityType: 'ReviewComment', entityId: commentId, type: 'RESPOND_COMMENT' });
  audit.log({ userId: actor.id, action: 'RESPOND', entityType: 'ReviewComment', entityId: commentId, newValue: body, ip });
  audit.timeline({ entityType: c.EntityType, entityId: c.EntityId, event: 'رد القطاع على الملاحظة', detail: body, userId: actor.id });

  const plan = db.one('SELECT * FROM SectorPlans WHERE Id = ?', [c.SectorPlanId]);
  notify.emit('RESPONSE_RECEIVED', { recipients: planningTeam(), entityType: 'ReviewComment', entityId: commentId, ctx: { sectorName: sectorName(plan.SectorId), subject: shortEntity(c.EntityType, c.EntityId) }, link: `/#/review/${plan.Id}` });
  return { responseId: id, comment: db.one('SELECT * FROM ReviewComments WHERE Id = ?', [commentId]) };
}

/** Planning changes a comment status: RESOLVED / DISPUTED (section 15). */
function setCommentStatus(commentId, status, actor, ip) {
  const allowed = ['OPEN', 'RESPONDED', 'RESOLVED', 'DISPUTED', 'ESCALATED'];
  if (!allowed.includes(status)) throw new HttpError(400, 'حالة ملاحظة غير صحيحة');
  const c = requireComment(commentId);
  db.update('ReviewComments', commentId, { Status: status, UpdatedAt: new Date().toISOString(), UpdatedBy: actor.id });
  if (status === 'RESOLVED') notify.completeTasks({ entityType: 'ReviewComment', entityId: commentId });
  audit.log({ userId: actor.id, action: 'COMMENT_STATUS', entityType: 'ReviewComment', entityId: commentId, oldValue: c.Status, newValue: status, ip });
  audit.timeline({ entityType: c.EntityType, entityId: c.EntityId, event: `تحديث حالة الملاحظة إلى ${status}`, userId: actor.id });
  return db.one('SELECT * FROM ReviewComments WHERE Id = ?', [commentId]);
}

// ---- Escalation & executive decision (sections 16, 17) --------------

/** Turn a disputed comment into an escalated Decision Case. */
function escalateComment(commentId, payload, actor, ip) {
  const c = requireComment(commentId);
  const plan = db.one('SELECT * FROM SectorPlans WHERE Id = ?', [c.SectorPlanId]);
  let caseId;
  db.transaction(() => {
    caseId = db.insert('DecisionCases', {
      PlanningCycleId: plan.PlanningCycleId, SectorId: plan.SectorId, ReviewCommentId: commentId,
      EntityType: c.EntityType, EntityId: c.EntityId,
      Topic: payload.topic || shortEntity(c.EntityType, c.EntityId),
      SectorPosition: payload.sectorPosition || null,
      PlanningPosition: payload.planningPosition || null,
      SectorJustification: payload.sectorJustification || null,
      PlanningJustification: payload.planningJustification || null,
      Impact: payload.impact || null,
      Recommendation: payload.recommendation || null,
      Status: 'ESCALATED', CreatedBy: actor.id,
    });
    db.update('ReviewComments', commentId, { Status: 'ESCALATED', UpdatedAt: new Date().toISOString(), UpdatedBy: actor.id });
  });
  audit.log({ userId: actor.id, action: 'ESCALATE', entityType: 'DecisionCase', entityId: caseId, ip });
  audit.timeline({ entityType: c.EntityType, entityId: c.EntityId, event: 'تم تصعيد الموضوع للإدارة العليا', userId: actor.id });

  const execs = executives();
  notify.emit('ESCALATION', { recipients: execs, entityType: 'DecisionCase', entityId: caseId, ctx: { subject: payload.topic || shortEntity(c.EntityType, c.EntityId) }, link: `/#/decisions/${caseId}` });
  execs.forEach((r) => notify.createTask({ userId: r.Id, type: 'EXEC_DECISION', title: `قرار مطلوب: ${payload.topic || shortEntity(c.EntityType, c.EntityId)}`, entityType: 'DecisionCase', entityId: caseId, priority: 'CRITICAL' }));
  return db.one('SELECT * FROM DecisionCases WHERE Id = ?', [caseId]);
}

/** Executive issues a decision on a case (section 17). */
function decide(caseId, { decision, comment }, actor, ip) {
  const allowed = ['APPROVE_SECTOR', 'APPROVE_PLANNING', 'REQUEST_MODIFICATION', 'OTHER'];
  if (!allowed.includes(decision)) throw new HttpError(400, 'نوع قرار غير صحيح');
  const dc = db.one('SELECT * FROM DecisionCases WHERE Id = ?', [caseId]);
  if (!dc) throw new HttpError(404, 'حالة القرار غير موجودة');
  if (dc.Status === 'DECIDED') throw new HttpError(409, 'تم إصدار القرار مسبقًا');

  db.transaction(() => {
    db.insert('ExecutiveDecisions', { DecisionCaseId: caseId, Decision: decision, Comment: comment || null, DecidedBy: actor.id });
    db.update('DecisionCases', caseId, { Status: 'DECIDED', UpdatedAt: new Date().toISOString(), UpdatedBy: actor.id, RowVersion: dc.RowVersion + 1 });
    // Reflect the decision on the originating comment.
    if (dc.ReviewCommentId) {
      const newStatus = decision === 'REQUEST_MODIFICATION' ? 'RESPONDED' : 'RESOLVED';
      db.update('ReviewComments', dc.ReviewCommentId, { Status: newStatus, UpdatedAt: new Date().toISOString(), UpdatedBy: actor.id });
    }
    notify.completeTasks({ entityType: 'DecisionCase', entityId: caseId, type: 'EXEC_DECISION' });
  });
  audit.log({ userId: actor.id, action: 'EXECUTIVE_DECISION', entityType: 'DecisionCase', entityId: caseId, newValue: decision, ip });
  audit.timeline({ entityType: 'DecisionCase', entityId: caseId, event: `قرار تنفيذي: ${decision}`, detail: comment, userId: actor.id });
  if (dc.EntityType) audit.timeline({ entityType: dc.EntityType, entityId: dc.EntityId, event: `قرار تنفيذي: ${decision}`, detail: comment, userId: actor.id });

  // Notify planning + sector.
  const recips = [...planningTeam(), ...sectorUsers(dc.SectorId)];
  notify.emit('EXECUTIVE_DECISION', { recipients: recips, entityType: 'DecisionCase', entityId: caseId, ctx: { subject: dc.Topic }, link: `/#/decisions/${caseId}` });
  return db.one('SELECT * FROM DecisionCases WHERE Id = ?', [caseId]);
}

// ---- Guards ---------------------------------------------------------
function requirePlan(id) {
  const p = db.one('SELECT * FROM SectorPlans WHERE Id = ?', [id]);
  if (!p) throw new HttpError(404, 'خطة القطاع غير موجودة');
  return p;
}
function requireComment(id) {
  const c = db.one('SELECT * FROM ReviewComments WHERE Id = ? AND IsDeleted = 0', [id]);
  if (!c) throw new HttpError(404, 'الملاحظة غير موجودة');
  return c;
}
function shortEntity(entityType, entityId) {
  const map = { AnnualObjective: 'AnnualObjectives', Initiative: 'Initiatives', Challenge: 'Challenges', Dependency: 'Dependencies' };
  const table = map[entityType];
  if (!table) return `${entityType}#${entityId}`;
  const col = entityType === 'Initiative' || entityType === 'Challenge' ? (entityType === 'Challenge' ? 'Title' : 'Name') : 'Title';
  const row = db.one(`SELECT ${col} AS label FROM ${table} WHERE Id = ?`, [entityId]);
  return row ? row.label : `${entityType}#${entityId}`;
}

module.exports = {
  submitPlan, startReview, returnPlan, recallPlan, approvePlan, reopenPlan, raisePlan, sharePlan,
  addComment, respondComment, setCommentStatus,
  escalateComment, decide,
  planningTeam, executives, sectorUsers, sectorOwners,
};
