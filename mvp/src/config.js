'use strict';

/**
 * Central configuration.
 *
 * All environment-specific settings are read from environment variables so that
 * NOTHING sensitive or deployment-specific is hard-coded. This mirrors the
 * production .NET configuration (appsettings + environment variables).
 *
 * The important abstractions the spec asks for are driven from here:
 *   AUTH_MODE  = LOCAL | ACTIVE_DIRECTORY   (dev uses LOCAL)
 *   EMAIL_MODE = LOG   | SMTP               (dev uses LOG)
 */

const path = require('path');

function env(name, fallback) {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

function intEnv(name, fallback) {
  const v = process.env[name];
  const n = v === undefined ? NaN : parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

function boolEnv(name, fallback) {
  const v = process.env[name];
  if (v === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}

const config = {
  environment: env('APP_ENV', 'Development'),

  server: {
    host: env('APP_HOST', '0.0.0.0'),
    port: intEnv('APP_PORT', 4000),
    applicationUrl: env('APPLICATION_URL', 'http://localhost:4000'),
  },

  // Database (this MVP uses the built-in Node SQLite engine so it runs with
  // zero external dependencies). The production stack targets SQL Server.
  database: {
    file: env('DATABASE_FILE', path.join(__dirname, '..', 'data', 'planning-hub.db')),
  },

  // Section 3 & 38: Authentication abstraction.
  auth: {
    mode: env('AUTH_MODE', 'LOCAL'), // LOCAL | ACTIVE_DIRECTORY
    sessionCookie: 'aph.sid',
    sessionSecret: env('SESSION_SECRET', 'dev-only-secret-change-in-production'),
    sessionTtlHours: intEnv('SESSION_TTL_HOURS', 12),
    // Active Directory settings (only used when AUTH_MODE=ACTIVE_DIRECTORY).
    ad: {
      url: env('AD_URL', ''),
      baseDn: env('AD_BASE_DN', ''),
      domain: env('AD_DOMAIN', ''),
    },
  },

  // Section 22, 33 & 38: Email abstraction.
  email: {
    mode: env('EMAIL_MODE', 'LOG'), // LOG | SMTP
    from: env('SMTP_FROM', 'planning-hub@cst.gov.sa'),
    smtp: {
      host: env('SMTP_HOST', ''),
      port: intEnv('SMTP_PORT', 25),
      username: env('SMTP_USERNAME', ''),
      password: env('SMTP_PASSWORD', ''),
      useSsl: boolEnv('SMTP_USE_SSL', false),
    },
  },

  // Section 28: Attachments.
  attachments: {
    path: env('ATTACHMENT_PATH', path.join(__dirname, '..', 'data', 'attachments')),
    maxFileSizeMb: intEnv('MAX_FILE_SIZE', 20),
    allowedExtensions: env('ALLOWED_EXTENSIONS', 'pdf,xlsx,xls,pptx,ppt,docx,doc,png,jpg,jpeg')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  },

  // Section 24: Reminder engine.
  reminders: {
    // Runs on this interval (ms). In production this is a scheduled job.
    intervalMs: intEnv('REMINDER_INTERVAL_MS', 60 * 60 * 1000),
    // Offsets (in days) relative to a deadline that trigger a reminder.
    deadlineOffsets: env('REMINDER_OFFSETS', '7,3,1,0,-1')
      .split(',')
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isFinite(n)),
    runOnStartup: boolEnv('REMINDER_RUN_ON_STARTUP', true),
  },

  // Email queue background worker.
  emailQueue: {
    intervalMs: intEnv('EMAIL_QUEUE_INTERVAL_MS', 5000),
    maxRetries: intEnv('EMAIL_MAX_RETRIES', 5),
  },
};

module.exports = config;
