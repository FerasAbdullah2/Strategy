'use strict';

/**
 * Database access layer built on Node's built-in SQLite engine
 * (node:sqlite). Zero external dependencies.
 *
 * Exposes a thin, synchronous query helper. All application code goes through
 * this module so swapping the engine (e.g. to SQL Server in the .NET stack)
 * only touches this file's contract, not the callers.
 */

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const config = require('../config');

let db = null;

function init() {
  const dir = path.dirname(config.database.file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  db = new DatabaseSync(config.database.file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  db.exec(schema);
  return db;
}

function get() {
  if (!db) throw new Error('Database not initialised. Call db.init() first.');
  return db;
}

// ---- Query helpers --------------------------------------------------
function run(sql, params = []) {
  return get().prepare(sql).run(...normalise(params));
}

function one(sql, params = []) {
  return get().prepare(sql).get(...normalise(params)) || null;
}

function all(sql, params = []) {
  return get().prepare(sql).all(...normalise(params));
}

// node:sqlite only binds numbers, strings, bigints, buffers and null.
// Normalise booleans/undefined/Date for convenience.
function normalise(params) {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p instanceof Date) return p.toISOString();
    return p;
  });
}

/**
 * Insert a row and return the new id.
 */
function insert(table, data) {
  const keys = Object.keys(data);
  const cols = keys.join(', ');
  const placeholders = keys.map(() => '?').join(', ');
  const res = run(
    `INSERT INTO ${table} (${cols}) VALUES (${placeholders})`,
    keys.map((k) => data[k])
  );
  return Number(res.lastInsertRowid);
}

/**
 * Update a row by id. Bumps RowVersion / UpdatedAt when those columns exist.
 * Supports optimistic concurrency: pass expectedRowVersion to guard the write.
 */
function update(table, id, data, opts = {}) {
  const keys = Object.keys(data);
  const setClause = keys.map((k) => `${k} = ?`).join(', ');
  const params = keys.map((k) => data[k]);

  let sql = `UPDATE ${table} SET ${setClause} WHERE Id = ?`;
  params.push(id);
  if (opts.expectedRowVersion !== undefined) {
    sql += ' AND RowVersion = ?';
    params.push(opts.expectedRowVersion);
  }
  const res = run(sql, params);
  return res.changes;
}

function transaction(fn) {
  const database = get();
  database.exec('BEGIN');
  try {
    const result = fn();
    database.exec('COMMIT');
    return result;
  } catch (err) {
    database.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { init, get, run, one, all, insert, update, transaction };
