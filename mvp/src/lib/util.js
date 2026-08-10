'use strict';

const crypto = require('crypto');

// ---- Password hashing (scrypt, from Node's built-in crypto) ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 32).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password, stored) {
  if (!stored) return false;
  const [scheme, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt') return false;
  const derived = crypto.scryptSync(password, salt, 32).toString('hex');
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(derived, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

// ---- Date helpers ----------------------------------------------------
function nowIso() {
  return new Date().toISOString();
}

function daysBetween(fromIso, toDate) {
  const from = new Date(fromIso);
  const ms = from.getTime() - toDate.getTime();
  return Math.round(ms / (1000 * 60 * 60 * 24));
}

module.exports = { hashPassword, verifyPassword, randomToken, nowIso, daysBetween };
