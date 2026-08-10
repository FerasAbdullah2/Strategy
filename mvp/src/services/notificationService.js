'use strict';

/**
 * Notification engine (sections 23, 25, 26).
 *
 * A single `emit(event, ctx)` entry point turns a domain event into:
 *   - in-app notifications (Notification Center)
 *   - actionable tasks (My Tasks)
 *   - queued emails (Email Queue)
 *
 * Event templates render Arabic subject/body text and a deep link.
 */

const db = require('../db/db');
const email = require('./emailService');

// Human-readable Arabic templates for each event (section 23).
const TEMPLATES = {
  CYCLE_OPENED:        (c) => ({ title: 'فتح دورة تخطيط', body: `تم فتح دورة التخطيط: ${c.cycleName}. يرجى البدء بإعداد خطة القطاع.` }),
  ASSIGNMENT:          (c) => ({ title: 'إسناد مهمة', body: `تم إسناد عنصر إليك: ${c.subject}.` }),
  SUBMISSION:          (c) => ({ title: 'استلام خطة قطاع للمراجعة', body: `أرسل قطاع ${c.sectorName} خطته للمراجعة.` }),
  REVIEW_COMMENT:      (c) => ({ title: 'ملاحظة مراجعة جديدة', body: `أضاف فريق التخطيط ملاحظة على: ${c.subject}.` }),
  RETURNED:            (c) => ({ title: 'إعادة الخطة للتعديل', body: `أُعيدت خطة قطاع ${c.sectorName} للتعديل.` }),
  RESPONSE_RECEIVED:   (c) => ({ title: 'رد على ملاحظة', body: `رد قطاع ${c.sectorName} على ملاحظة: ${c.subject}.` }),
  APPROVAL:            (c) => ({ title: 'اعتماد', body: `تم اعتماد: ${c.subject}.` }),
  REJECTION:           (c) => ({ title: 'رفض عنصر', body: `تم رفض: ${c.subject}.` }),
  ESCALATION:          (c) => ({ title: 'تصعيد نقطة اختلاف', body: `تم تصعيد الموضوع للإدارة العليا: ${c.subject}.` }),
  EXECUTIVE_DECISION:  (c) => ({ title: 'قرار تنفيذي', body: `صدر قرار تنفيذي بخصوص: ${c.subject}.` }),
  OFFSITE:             (c) => ({ title: 'مواضيع الـOffsite', body: `تمت إضافة موضوع لجلسة الـOffsite: ${c.subject}.` }),
  FINAL_APPROVAL:      (c) => ({ title: 'اعتماد الخطة النهائية', body: `تم اعتماد الخطة النهائية لدورة ${c.cycleName}.` }),
  DEADLINE_REMINDER:   (c) => ({ title: 'تذكير بموعد', body: c.subject }),
  DECISION_REQUIRED:   (c) => ({ title: 'قرار مطلوب', body: `يوجد قرار مطلوب: ${c.subject}.` }),
  RAISED:              (c) => ({ title: 'خطة القطاع بانتظار اعتمادك', body: `رفع منسق قطاع ${c.sectorName} الخطة لاعتمادها وإرسالها للمراجعة.` }),
  SHARED:              (c) => ({ title: 'تحديث على خطة قطاعكم', body: `قام فريق التخطيط بتحديث/مشاركة خطة قطاع ${c.sectorName}. يرجى المراجعة والاستكمال.` }),
};

/**
 * Emit an event to a set of recipients.
 * @param {string} event   key from TEMPLATES
 * @param {object} opts    { recipients:[{Id,Email,NameAr}], ctx, entityType, entityId, link, task }
 */
function emit(event, opts = {}) {
  const tmpl = TEMPLATES[event];
  if (!tmpl) throw new Error(`Unknown notification event: ${event}`);
  const rendered = tmpl(opts.ctx || {});
  const recipients = dedupe(opts.recipients || []);

  for (const r of recipients) {
    if (!r || !r.Id) continue;
    // In-app notification
    db.insert('Notifications', {
      UserId: r.Id,
      Type: event,
      Title: rendered.title,
      Body: rendered.body,
      EntityType: opts.entityType || null,
      EntityId: opts.entityId || null,
      Link: opts.link || null,
    });
    // Email (queued)
    if (opts.sendEmail !== false && r.Email) {
      email.enqueue({
        toAddress: r.Email,
        toName: r.NameAr,
        subject: `[Annual Planning Hub] ${rendered.title}`,
        body: `${rendered.body}\n\n${opts.link ? 'الرابط: ' + opts.link : ''}`.trim(),
      });
    }
  }
  return rendered;
}

/**
 * Create an actionable task for a user (section 26).
 */
function createTask({ userId, type, title, entityType, entityId, priority, dueDate }) {
  if (!userId) return null;
  return db.insert('Tasks', {
    UserId: userId,
    Type: type,
    Title: title,
    EntityType: entityType || null,
    EntityId: entityId || null,
    Priority: priority || 'MEDIUM',
    DueDate: dueDate || null,
    Status: 'OPEN',
  });
}

/**
 * Close open tasks matching an entity + optional type (e.g. once responded).
 */
function completeTasks({ entityType, entityId, type, userId }) {
  let sql = `UPDATE Tasks SET Status='DONE', CompletedAt=datetime('now')
              WHERE Status='OPEN' AND EntityType=? AND EntityId=?`;
  const params = [entityType, entityId];
  if (type) { sql += ' AND Type=?'; params.push(type); }
  if (userId) { sql += ' AND UserId=?'; params.push(userId); }
  db.run(sql, params);
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((r) => {
    if (!r || !r.Id || seen.has(r.Id)) return false;
    seen.add(r.Id);
    return true;
  });
}

module.exports = { emit, createTask, completeTasks, TEMPLATES };
