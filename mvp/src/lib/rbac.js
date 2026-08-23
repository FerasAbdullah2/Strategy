'use strict';

/**
 * Role-Based Access Control.
 *
 * Roles and permissions live in the database (see seed) so new roles can be
 * added without code changes (section 4). This module holds the canonical
 * permission catalogue and the runtime check used by route guards.
 */

const db = require('../db/db');

// Canonical permission catalogue (code -> {ar,en,category})
const PERMISSIONS = {
  'system.admin':        { ar: 'إدارة النظام', en: 'System administration', category: 'System' },
  'user.manage':         { ar: 'إدارة المستخدمين', en: 'Manage users', category: 'System' },
  'cycle.manage':        { ar: 'إدارة دورات التخطيط', en: 'Manage planning cycles', category: 'Planning' },
  'strategy.manage':     { ar: 'إدارة الاستراتيجية', en: 'Manage strategy', category: 'Planning' },
  'plan.view.all':       { ar: 'عرض كل خطط القطاعات', en: 'View all sector plans', category: 'Planning' },
  'plan.view.own':       { ar: 'عرض خطة القطاع', en: 'View own sector plan', category: 'Sector' },
  'plan.edit':           { ar: 'تعديل خطة القطاع', en: 'Edit sector plan', category: 'Sector' },
  'plan.submit':         { ar: 'اعتماد وإرسال خطة القطاع', en: 'Submit sector plan', category: 'Sector' },
  'review.comment':      { ar: 'إضافة ملاحظات المراجعة', en: 'Add review comments', category: 'Review' },
  'review.resolve':      { ar: 'حل الملاحظات وإدارة الجولات', en: 'Resolve comments / manage rounds', category: 'Review' },
  'review.return':       { ar: 'إعادة الخطة للقطاع', en: 'Return plan to sector', category: 'Review' },
  'plan.approve':        { ar: 'اعتماد خطة القطاع', en: 'Approve sector plan', category: 'Review' },
  'escalation.manage':   { ar: 'إدارة التصعيد', en: 'Manage escalation', category: 'Review' },
  'executive.decide':    { ar: 'إصدار القرارات التنفيذية', en: 'Issue executive decisions', category: 'Executive' },
  'offsite.manage':      { ar: 'إدارة الـOffsite', en: 'Manage offsite', category: 'Planning' },
  'reports.view':        { ar: 'عرض التقارير واللوحات', en: 'View reports & dashboards', category: 'Reports' },
};

// Default role -> permissions mapping used for seeding.
const ROLE_DEFAULTS = {
  SYSTEM_ADMIN: Object.keys(PERMISSIONS),
  PLANNING_ADMIN: [
    'cycle.manage', 'strategy.manage', 'plan.view.all', 'plan.edit', 'review.comment',
    'review.resolve', 'review.return', 'plan.approve', 'escalation.manage',
    'offsite.manage', 'reports.view',
  ],
  PLANNING_REVIEWER: [
    'plan.view.all', 'review.comment', 'review.resolve', 'reports.view',
  ],
  SECTOR_OWNER: [
    'plan.view.own', 'plan.edit', 'plan.submit', 'reports.view',
  ],
  SECTOR_COORDINATOR: [
    'plan.view.own', 'plan.edit', 'plan.submit', 'reports.view',
  ],
  EXECUTIVE: [
    'executive.decide', 'reports.view', 'plan.view.all',
  ],
  VIEWER: [
    'reports.view', 'plan.view.own',
  ],
};

// Load a user's permission set (codes) from the DB.
function permissionsForUser(userId) {
  const rows = db.all(
    `SELECT DISTINCT p.Code AS code
       FROM UserRoles ur
       JOIN RolePermissions rp ON rp.RoleId = ur.RoleId
       JOIN Permissions p ON p.Id = rp.PermissionId
      WHERE ur.UserId = ?`,
    [userId]
  );
  return new Set(rows.map((r) => r.code));
}

function rolesForUser(userId) {
  return db
    .all(
      `SELECT r.Code AS code, r.NameAr AS nameAr, r.NameEn AS nameEn
         FROM UserRoles ur JOIN Roles r ON r.Id = ur.RoleId
        WHERE ur.UserId = ?`,
      [userId]
    );
}

function can(user, permissionCode) {
  if (!user) return false;
  return user.permissions instanceof Set
    ? user.permissions.has(permissionCode)
    : (user.permissions || []).includes(permissionCode);
}

module.exports = { PERMISSIONS, ROLE_DEFAULTS, permissionsForUser, rolesForUser, can };
