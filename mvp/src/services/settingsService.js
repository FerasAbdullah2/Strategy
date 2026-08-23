'use strict';

/**
 * Admin-controlled application settings, persisted in the AppSettings table.
 * Covers: max review rounds, measurement units, indicator polarities, and the
 * guided-steps labels shown to sectors.
 */

const db = require('../db/db');

const DEFAULTS = {
  maxReviewRounds: 3,
  units: ['%', 'عدد', 'يوم', 'ريال', 'نقطة', 'ساعة', 'نسبة مئوية'],
  polarities: [
    { code: 'ASC', label: 'تصاعدي (كل ما زاد أفضل)' },
    { code: 'DESC', label: 'تنازلي (كل ما قل أفضل)' },
  ],
  steps: ['تعبئة المؤشرات', 'مراجعة الملاحظات', 'الإرسال للتخطيط'],
};

function get(key) {
  const row = db.one('SELECT Value FROM AppSettings WHERE Key = ?', [key]);
  if (!row) return DEFAULTS[key];
  try { return JSON.parse(row.Value); } catch { return row.Value; }
}

function set(key, value) {
  const val = JSON.stringify(value);
  const exists = db.one('SELECT 1 AS x FROM AppSettings WHERE Key = ?', [key]);
  if (exists) db.run('UPDATE AppSettings SET Value = ? WHERE Key = ?', [val, key]);
  else db.run('INSERT INTO AppSettings (Key, Value) VALUES (?, ?)', [key, val]);
}

function all() {
  return {
    maxReviewRounds: get('maxReviewRounds'),
    units: get('units'),
    polarities: get('polarities'),
    steps: get('steps'),
  };
}

module.exports = { DEFAULTS, get, set, all };
