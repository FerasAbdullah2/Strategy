'use strict';

/**
 * Email abstraction (sections 22, 33, 38).
 *
 *   IEmailSender          -> the contract the rest of the system depends on
 *   LogEmailSender        -> DEV: never touches the network, marks queued mail SENT
 *   SmtpEmailSender       -> PROD: talks to an internal Exchange/SMTP server
 *
 * The application only ever calls `enqueue()`; a background worker drains the
 * EmailQueue so a slow/broken SMTP server can never block a web request.
 */

const net = require('net');
const db = require('../db/db');
const config = require('../config');

// ---- Enqueue (called from anywhere in the app) ----------------------
function enqueue({ toAddress, toName, subject, body }) {
  if (!toAddress) return null;
  return db.insert('EmailQueue', {
    ToAddress: toAddress,
    ToName: toName || null,
    Subject: subject,
    Body: body,
    Status: 'PENDING',
  });
}

// ---- Sender implementations (the abstraction) -----------------------

// DEV sender: records the message as "sent" without any network access.
const LogEmailSender = {
  name: 'LOG',
  async send(mail) {
    // eslint-disable-next-line no-console
    console.log(`[email:LOG] -> ${mail.ToAddress} | ${mail.Subject}`);
    return { ok: true };
  },
};

// PROD sender: minimal SMTP conversation over the internal Exchange server.
const SmtpEmailSender = {
  name: 'SMTP',
  async send(mail) {
    const { host, port, useSsl } = config.email.smtp;
    if (!host) return { ok: false, error: 'SMTP_HOST not configured' };
    await smtpSend({
      host,
      port,
      useSsl,
      from: config.email.from,
      to: mail.ToAddress,
      subject: mail.Subject,
      body: mail.Body,
    });
    return { ok: true };
  },
};

function getSender() {
  return config.email.mode === 'SMTP' ? SmtpEmailSender : LogEmailSender;
}

// ---- Background queue worker ----------------------------------------
let timer = null;

function startWorker() {
  const tick = async () => {
    try {
      await processBatch();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[email] worker error:', err.message);
    }
  };
  timer = setInterval(tick, config.emailQueue.intervalMs);
  if (timer.unref) timer.unref();
  tick();
}

function stopWorker() {
  if (timer) clearInterval(timer);
}

async function processBatch() {
  const sender = getSender();
  const pending = db.all(
    `SELECT * FROM EmailQueue
      WHERE Status IN ('PENDING','FAILED') AND RetryCount < ?
      ORDER BY Id ASC LIMIT 20`,
    [config.emailQueue.maxRetries]
  );
  for (const mail of pending) {
    db.update('EmailQueue', mail.Id, { Status: 'PROCESSING', LastAttemptAt: new Date().toISOString() });
    try {
      const res = await sender.send(mail);
      if (res.ok) {
        db.update('EmailQueue', mail.Id, { Status: 'SENT', SentAt: new Date().toISOString(), ErrorMessage: null });
      } else {
        throw new Error(res.error || 'send failed');
      }
    } catch (err) {
      db.update('EmailQueue', mail.Id, {
        Status: 'FAILED',
        RetryCount: mail.RetryCount + 1,
        ErrorMessage: String(err.message).slice(0, 500),
      });
    }
  }
}

// ---- Bare-bones SMTP client (used only in PROD, behind the abstraction)
function smtpSend({ host, port, useSsl, from, to, subject, body }) {
  return new Promise((resolve, reject) => {
    const socket = useSsl
      ? require('tls').connect({ host, port, rejectUnauthorized: false })
      : net.connect({ host, port });

    const steps = [
      `EHLO ${require('os').hostname()}`,
      `MAIL FROM:<${from}>`,
      `RCPT TO:<${to}>`,
      'DATA',
      `From: ${from}\r\nTo: ${to}\r\nSubject: ${subject}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${body}\r\n.`,
      'QUIT',
    ];
    let i = 0;
    socket.setEncoding('utf8');
    socket.setTimeout(15000, () => { socket.destroy(); reject(new Error('SMTP timeout')); });
    socket.on('error', reject);
    socket.on('data', () => {
      if (i < steps.length) {
        socket.write(steps[i] + '\r\n');
        i += 1;
      } else {
        socket.end();
        resolve();
      }
    });
  });
}

module.exports = { enqueue, startWorker, stopWorker, processBatch, getSender };
