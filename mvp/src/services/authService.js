'use strict';

/**
 * Authentication abstraction (sections 3, 38, 48).
 *
 *   IAuthProvider              -> authenticate(username, password) => identity
 *   LocalAuthProvider          -> DEV: validates against the Users table
 *   ActiveDirectoryAuthProvider-> PROD: validates against internal AD/LDAP
 *
 * IMPORTANT: Active Directory only proves *identity*. Roles, permissions,
 * sector and department always come from the system database. Swapping the
 * provider (via AUTH_MODE) requires no other code change.
 */

const db = require('../db/db');
const config = require('../config');
const util = require('../lib/util');
const rbac = require('../lib/rbac');
const audit = require('./auditService');

// ---- Providers (the abstraction) ------------------------------------

const LocalAuthProvider = {
  mode: 'LOCAL',
  // Returns the matching identity or null.
  authenticate(username, password) {
    const row = db.one('SELECT * FROM Users WHERE Username = ? AND IsActive = 1', [username]);
    if (!row) return null;
    if (!util.verifyPassword(password, row.PasswordHash)) return null;
    return { username: row.Username, email: row.Email, displayName: row.NameAr };
  },
};

// PROD provider. Reads username/email/displayName from AD and does NOT decide
// authorisation. Implemented here as a clearly-marked integration point; the
// on-premise deployment plugs a real LDAP bind into `authenticate`.
const ActiveDirectoryAuthProvider = {
  mode: 'ACTIVE_DIRECTORY',
  authenticate(/* username, password */) {
    // On-premise: perform an LDAP bind against config.auth.ad.url using the
    // supplied credentials; on success read sAMAccountName / mail / displayName.
    // Left unimplemented in the dev image (no AD available). The system still
    // matches the returned username against the Users table for roles.
    throw new Error('ACTIVE_DIRECTORY provider must be configured for production (see README).');
  },
};

function provider() {
  return config.auth.mode === 'ACTIVE_DIRECTORY' ? ActiveDirectoryAuthProvider : LocalAuthProvider;
}

// ---- Login / session lifecycle --------------------------------------

function login(username, password, ip) {
  const identity = provider().authenticate(username, password);
  if (!identity) return null;

  // Match identity against the system Users table (source of truth for RBAC).
  const user = db.one('SELECT * FROM Users WHERE Username = ? AND IsActive = 1', [identity.username]);
  if (!user) return null;

  const token = util.randomToken(24);
  const expires = new Date(Date.now() + config.auth.sessionTtlHours * 3600 * 1000).toISOString();
  db.insert('Sessions', { Id: token, UserId: user.Id, ExpiresAt: expires, Ip: ip || null });

  audit.log({ userId: user.Id, action: 'LOGIN', entityType: 'User', entityId: user.Id, ip });
  return { token, user: buildUser(user.Id) };
}

function logout(token) {
  if (token) db.run('DELETE FROM Sessions WHERE Id = ?', [token]);
}

// Resolve the current user from a session token (used by every request).
function userFromToken(token) {
  if (!token) return null;
  const session = db.one('SELECT * FROM Sessions WHERE Id = ?', [token]);
  if (!session) return null;
  if (new Date(session.ExpiresAt).getTime() < Date.now()) {
    db.run('DELETE FROM Sessions WHERE Id = ?', [token]);
    return null;
  }
  return buildUser(session.UserId);
}

// Compose the rich user object: profile + roles + permissions + sector.
function buildUser(userId) {
  const u = db.one('SELECT * FROM Users WHERE Id = ?', [userId]);
  if (!u) return null;
  const roles = rbac.rolesForUser(userId);
  const permissions = rbac.permissionsForUser(userId);
  const sector = u.SectorId
    ? db.one('SELECT Id, Code, NameAr, NameEn FROM Sectors WHERE Id = ?', [u.SectorId])
    : null;
  return {
    id: u.Id,
    username: u.Username,
    nameAr: u.NameAr,
    nameEn: u.NameEn,
    email: u.Email,
    employeeId: u.EmployeeId,
    sectorId: u.SectorId,
    sector,
    departmentId: u.DepartmentId,
    roles: roles.map((r) => r.code),
    roleNames: roles.map((r) => r.nameAr),
    permissions: [...permissions],
  };
}

module.exports = { login, logout, userFromToken, buildUser, provider };
