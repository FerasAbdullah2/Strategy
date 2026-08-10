'use strict';

/**
 * Reminder engine (section 24).
 *
 * A scheduled job that scans for work needing attention and sends reminders
 * according to the NotificationRules table and the configured deadline
 * offsets (7/3/1/0/-1 days). In production this is a daily job; here it runs
 * on an interval so it can be observed live.
 */

const db = require('../db/db');
const config = require('../config');
const notify = require('./notificationService');
const util = require('../lib/util');

let timer = null;

function start() {
  timer = setInterval(runOnce, config.reminders.intervalMs);
  if (timer.unref) timer.unref();
  if (config.reminders.runOnStartup) runOnce();
}

function stop() {
  if (timer) clearInterval(timer);
}

function runOnce() {
  try {
    const summary = { deadlines: 0, pendingResponses: 0, pendingApprovals: 0, pendingDecisions: 0 };
    remindPlanDeadlines(summary);
    remindPendingCommentResponses(summary);
    remindPendingApprovals(summary);
    remindPendingDecisions(summary);
    // eslint-disable-next-line no-console
    console.log('[reminder] run complete', summary);
    return summary;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[reminder] error:', err.message);
    return null;
  }
}

// Plans not yet submitted, approaching the cycle submission deadline.
function remindPlanDeadlines(summary) {
  const rows = db.all(
    `SELECT sp.Id AS planId, sp.SectorId, c.Name AS cycleName, c.SubmissionDeadline
       FROM SectorPlans sp JOIN PlanningCycles c ON c.Id = sp.PlanningCycleId
      WHERE sp.Status IN ('DRAFT','RETURNED') AND c.SubmissionDeadline IS NOT NULL
        AND c.Status NOT IN ('CLOSED','FINAL_APPROVAL')`
  );
  const now = new Date();
  for (const r of rows) {
    const days = util.daysBetween(r.SubmissionDeadline, now);
    if (!config.reminders.deadlineOffsets.includes(days)) continue;
    const recips = db.all('SELECT Id, Email, NameAr FROM Users WHERE IsActive=1 AND SectorId=?', [r.SectorId]);
    const msg = days >= 0
      ? `باقي ${days} يوم على موعد تسليم خطة القطاع في دورة ${r.cycleName}.`
      : `تجاوزت خطة القطاع موعد التسليم في دورة ${r.cycleName} بـ ${Math.abs(days)} يوم.`;
    notify.emit('DEADLINE_REMINDER', { recipients: recips, entityType: 'SectorPlan', entityId: r.planId, ctx: { subject: msg }, link: `/#/plan/${r.planId}` });
    summary.deadlines += 1;
  }
}

// Comments waiting for a sector response.
function remindPendingCommentResponses(summary) {
  const rows = db.all(
    `SELECT rc.Id, rc.EntityType, rc.EntityId, sp.SectorId
       FROM ReviewComments rc JOIN SectorPlans sp ON sp.Id = rc.SectorPlanId
      WHERE rc.IsDeleted=0 AND rc.Status='OPEN'`
  );
  for (const r of rows) {
    const recips = db.all('SELECT Id, Email, NameAr FROM Users WHERE IsActive=1 AND SectorId=?', [r.SectorId]);
    notify.emit('DEADLINE_REMINDER', { recipients: recips, sendEmail: false, entityType: 'ReviewComment', entityId: r.Id, ctx: { subject: 'لديك ملاحظة مراجعة بانتظار الرد.' } });
    summary.pendingResponses += 1;
  }
}

// Plans submitted/under review waiting for planning approval.
function remindPendingApprovals(summary) {
  const rows = db.all(`SELECT Id, SectorId FROM SectorPlans WHERE Status IN ('SUBMITTED','UNDER_REVIEW')`);
  const team = db.all(
    `SELECT DISTINCT u.Id, u.Email, u.NameAr FROM Users u
       JOIN UserRoles ur ON ur.UserId=u.Id JOIN Roles r ON r.Id=ur.RoleId
      WHERE u.IsActive=1 AND r.Code IN ('PLANNING_ADMIN','PLANNING_REVIEWER')`
  );
  for (const r of rows) {
    notify.emit('DEADLINE_REMINDER', { recipients: team, sendEmail: false, entityType: 'SectorPlan', entityId: r.Id, ctx: { subject: 'توجد خطة قطاع بانتظار المراجعة/الاعتماد.' } });
    summary.pendingApprovals += 1;
  }
}

// Escalated decision cases waiting for an executive.
function remindPendingDecisions(summary) {
  const rows = db.all(`SELECT Id, Topic FROM DecisionCases WHERE Status='ESCALATED'`);
  const execs = db.all(
    `SELECT DISTINCT u.Id, u.Email, u.NameAr FROM Users u
       JOIN UserRoles ur ON ur.UserId=u.Id JOIN Roles r ON r.Id=ur.RoleId
      WHERE u.IsActive=1 AND r.Code='EXECUTIVE'`
  );
  for (const r of rows) {
    notify.emit('DECISION_REQUIRED', { recipients: execs, sendEmail: false, entityType: 'DecisionCase', entityId: r.Id, ctx: { subject: r.Topic } });
    summary.pendingDecisions += 1;
  }
}

module.exports = { start, stop, runOnce };
