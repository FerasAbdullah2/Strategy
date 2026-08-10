'use strict';

/**
 * Audit trail, activity timeline and field-level version history
 * (sections 14, 27, 34).
 */

const db = require('../db/db');

function log({ userId, action, entityType, entityId, oldValue, newValue, ip }) {
  db.insert('AuditLogs', {
    UserId: userId || null,
    Action: action,
    EntityType: entityType || null,
    EntityId: entityId || null,
    OldValue: serialise(oldValue),
    NewValue: serialise(newValue),
    Ip: ip || null,
  });
}

function timeline({ entityType, entityId, event, detail, userId }) {
  db.insert('ActivityTimeline', {
    EntityType: entityType,
    EntityId: entityId,
    Event: event,
    Detail: detail || null,
    UserId: userId || null,
  });
}

// Record a field change for version history (section 14).
function version({ entityType, entityId, fieldName, oldValue, newValue, reason, changedBy }) {
  if (String(oldValue ?? '') === String(newValue ?? '')) return; // no change
  db.insert('EntityVersions', {
    EntityType: entityType,
    EntityId: entityId,
    FieldName: fieldName,
    OldValue: oldValue === undefined || oldValue === null ? null : String(oldValue),
    NewValue: newValue === undefined || newValue === null ? null : String(newValue),
    Reason: reason || null,
    ChangedBy: changedBy || null,
  });
}

// Compare an old and new record over a set of tracked fields and store versions.
function trackChanges({ entityType, entityId, before, after, fields, reason, changedBy }) {
  fields.forEach((f) => {
    version({
      entityType,
      entityId,
      fieldName: f,
      oldValue: before ? before[f] : null,
      newValue: after ? after[f] : null,
      reason,
      changedBy,
    });
  });
}

function getTimeline(entityType, entityId) {
  return db.all(
    `SELECT t.*, u.NameAr AS UserName
       FROM ActivityTimeline t LEFT JOIN Users u ON u.Id = t.UserId
      WHERE t.EntityType = ? AND t.EntityId = ?
      ORDER BY t.CreatedAt ASC, t.Id ASC`,
    [entityType, entityId]
  );
}

function getVersions(entityType, entityId) {
  return db.all(
    `SELECT v.*, u.NameAr AS ChangedByName
       FROM EntityVersions v LEFT JOIN Users u ON u.Id = v.ChangedBy
      WHERE v.EntityType = ? AND v.EntityId = ?
      ORDER BY v.ChangedAt ASC, v.Id ASC`,
    [entityType, entityId]
  );
}

function serialise(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

module.exports = { log, timeline, version, trackChanges, getTimeline, getVersions };
