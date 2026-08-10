'use strict';

/**
 * End-to-end acceptance test (section 48).
 *
 * Boots the real server, then drives the full scenario over HTTP exactly as
 * the browser would: login as different roles, create plan content, submit,
 * review, comment, respond, version, dispute, escalate, decide, approve,
 * flag for offsite, collect, record a final decision, and assert the audit
 * trail — proving the workflow works end-to-end.
 */

process.removeAllListeners('warning'); // silence the experimental-sqlite notice

const http = require('http');
const fs = require('fs');
const path = require('path');

// Fresh database for a deterministic run.
const dbFile = path.join(__dirname, '..', 'data', 'e2e.db');
process.env.DATABASE_FILE = dbFile;
process.env.APP_PORT = '4123';
for (const f of [dbFile, dbFile + '-wal', dbFile + '-shm']) { try { fs.unlinkSync(f); } catch {} }

const { server, boot } = require('../src/server');
const config = require('../src/config');

const BASE = `http://127.0.0.1:${config.server.port}`;
let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) { passed += 1; console.log('  ✓', msg); }
  else { failed += 1; console.error('  ✗ FAIL:', msg); }
}

// Tiny cookie-aware HTTP client.
function makeClient() {
  let cookie = null;
  return function call(method, urlPath, body) {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      const req = http.request(BASE + urlPath, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(cookie ? { Cookie: cookie } : {}),
          ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        },
      }, (res) => {
        if (res.headers['set-cookie']) cookie = res.headers['set-cookie'].map((c) => c.split(';')[0]).join('; ');
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let json = null;
          try { json = raw ? JSON.parse(raw) : null; } catch { json = raw; }
          resolve({ status: res.statusCode, body: json });
        });
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  };
}

async function login(client, username) {
  const r = await client('POST', '/api/auth/login', { username, password: 'Cst@1234' });
  assert(r.status === 200, `تسجيل الدخول: ${username}`);
  return r.body.user;
}

async function run() {
  const planning = makeClient();
  const coord = makeClient();
  const owner = makeClient();
  const reviewer = makeClient();
  const exec = makeClient();

  console.log('\n=== سيناريو القبول End-to-End ===\n');

  // 1-2. Admin: cycle already seeded (Annual Planning 2027) with sectors.
  await login(planning, 'planadmin');
  const cyc = (await planning('GET', '/api/cycles')).body.cycles[0];
  assert(!!cyc, `توجد دورة تخطيط: ${cyc && cyc.Name}`);
  const cycleView = (await planning('GET', `/api/cycles/${cyc.Id}`)).body;
  const stratPlan = cycleView.sectors.find((s) => s.Code === 'STRAT');
  assert(!!stratPlan, 'خطة قطاع الاستراتيجية موجودة');
  const planId = stratPlan.PlanId;

  // 3-5. Coordinator logs in, adds an objective + initiative + challenge, links to strategy.
  await login(coord, 'coord_strat');
  const strategy = (await coord('GET', '/api/strategy')).body;
  const so = strategy.objectives[1];
  const objRes = await coord('POST', '/api/objectives', {
    SectorPlanId: planId, Title: 'تحسين زمن معالجة الطلبات', AnnualTarget: '80%', Baseline: '60%',
    MeasurementUnit: '%', StrategicObjectiveId: so.Id, StrategicKpiId: strategy.kpis.find((k) => k.StrategicObjectiveId === so.Id).Id,
  });
  assert(objRes.status === 200, 'المنسق أنشأ هدفًا سنويًا');
  const objId = objRes.body.Id;
  const initRes = await coord('POST', '/api/initiatives', {
    SectorPlanId: planId, AnnualObjectiveId: objId, Name: 'أتمتة معالجة الطلبات', Target: '80%',
    Priority: 'HIGH', StartDate: '2027-01-01', StrategicObjectiveId: so.Id,
  });
  assert(initRes.status === 200, 'المنسق أنشأ مبادرة مرتبطة بالاستراتيجية');
  const initId = initRes.body.Id;
  const chRes = await coord('POST', '/api/challenges', {
    SectorPlanId: planId, Title: 'ضعف التكامل مع الأنظمة القديمة', Impact: 'بطء التنفيذ',
    RequiresExecutiveDecision: 1,
  });
  assert(chRes.status === 200, 'المنسق أنشأ تحديًا');
  const chId = chRes.body.Id;

  // 6-7. Sector Owner submits.
  await login(owner, 'owner_strat');
  const submit = await owner('POST', `/api/plans/${planId}/submit`);
  assert(submit.status === 200 && submit.body.Status === 'SUBMITTED', 'مسؤول القطاع اعتمد وأرسل الخطة');

  // Coordinator can no longer edit after submit (section 12 rule).
  const blockedEdit = await coord('PUT', `/api/initiatives/${initId}`, { Target: '85%' });
  assert(blockedEdit.status === 409, 'مُنع التعديل بعد الإرسال');

  // 8-10. Reviewer receives a task + notification and adds a comment.
  await login(reviewer, 'reviewer');
  const rTasks = (await reviewer('GET', '/api/my/tasks')).body.tasks;
  assert(rTasks.some((t) => t.Type === 'REVIEW'), 'المراجع استلم مهمة مراجعة');
  const rNotif = (await reviewer('GET', '/api/my/notifications')).body;
  assert(rNotif.unread > 0, 'المراجع استلم إشعارًا');
  await reviewer('POST', `/api/plans/${planId}/start-review`);
  const commentRes = await reviewer('POST', '/api/comments', {
    planId, entityType: 'Initiative', entityId: initId, fieldRef: 'Target',
    body: 'المستهدف منخفض، يرجى رفعه.',
  });
  assert(commentRes.status === 200, 'المراجع أضاف ملاحظة على المبادرة');
  const commentId = commentRes.body.Id;

  // 11-13. Sector receives notification+email, returns plan is not needed; they respond after return.
  await login(planning, 'planadmin');
  await planning('POST', `/api/plans/${planId}/return`, { reason: 'يرجى معالجة الملاحظات' });
  const coordTasks = (await coord('GET', '/api/my/tasks')).body.tasks;
  assert(coordTasks.some((t) => t.Type === 'RESPOND_COMMENT' || t.Type === 'MODIFY'), 'القطاع استلم مهمة للرد/التعديل');
  // Sector raises the target (version history) and responds.
  const upd = await coord('PUT', `/api/initiatives/${initId}`, { Target: '90%', Reason: 'رفع المستهدف بناءً على الملاحظة' });
  assert(upd.status === 200 && upd.body.Target === '90%', 'القطاع رفع المستهدف من 80% إلى 90%');
  const versions = (await coord('GET', `/api/versions?entityType=Initiative&entityId=${initId}`)).body.versions;
  assert(versions.some((v) => v.FieldName === 'Target' && v.NewValue === '90%'), 'تم تسجيل Version History للمستهدف');
  await coord('POST', `/api/comments/${commentId}/respond`, { body: 'تم رفع المستهدف إلى 90%.' });

  // Resubmit for round 2.
  await owner('POST', `/api/plans/${planId}/submit`);
  await reviewer('POST', `/api/plans/${planId}/start-review`);

  // 14. Reviewer resolves the comment.
  const resolve = await reviewer('POST', `/api/comments/${commentId}/status`, { status: 'RESOLVED' });
  assert(resolve.status === 200 && resolve.body.Status === 'RESOLVED', 'المراجع حلّ الملاحظة');

  // 15-16. A second comment becomes disputed then escalated.
  const c2 = (await reviewer('POST', '/api/comments', { planId, entityType: 'Challenge', entityId: chId, body: 'هل يحتاج قرارًا تنفيذيًا؟' })).body;
  await reviewer('POST', `/api/comments/${c2.Id}/status`, { status: 'DISPUTED' });
  const esc = await planning('POST', `/api/comments/${c2.Id}/escalate`, {
    topic: 'معالجة الأنظمة القديمة', sectorPosition: 'نحتاج ميزانية إضافية',
    planningPosition: 'ضمن الميزانية الحالية', recommendation: 'قرار تنفيذي', impact: 'عالي',
  });
  assert(esc.status === 200 && esc.body.Status === 'ESCALATED', 'تم تصعيد نقطة الاختلاف');
  const caseId = esc.body.Id;

  // 17-19. Executive receives Decision Required and decides.
  await login(exec, 'exec');
  const execSummary = (await exec('GET', '/api/exec/summary')).body;
  assert(execSummary.decisionsRequired >= 1, `الإدارة العليا ترى قرارًا مطلوبًا (${execSummary.decisionsRequired})`);
  const decide = await exec('POST', `/api/decisions/${caseId}/decide`, { decision: 'APPROVE_PLANNING', comment: 'يُنفّذ ضمن الميزانية الحالية' });
  assert(decide.status === 200 && decide.body.Status === 'DECIDED', 'الإدارة العليا أصدرت القرار');

  // 20-21. Planning approves the sector plan; approval email queued.
  await login(planning, 'planadmin');
  const approve = await planning('POST', `/api/plans/${planId}/approve`);
  assert(approve.status === 200 && approve.body.Status === 'APPROVED', 'تم اعتماد خطة القطاع');
  const emails = (await planning('GET', '/api/admin/emails').catch(() => ({ body: { emails: [] } }))).body;

  // 22-23. Planning flags initiative + challenge for offsite, then auto-collects.
  await planning('POST', `/api/initiatives/${initId}/offsite-flag`, { flag: true });
  await planning('POST', `/api/challenges/${chId}/offsite-flag`, { flag: true });
  const collect = await planning('POST', '/api/offsite/collect', { cycleId: cyc.Id });
  assert(collect.status === 200 && collect.body.created >= 2, `تم تجميع عناصر الـOffsite تلقائيًا (${collect.body.created})`);
  const offsite = (await planning('GET', `/api/offsite?cycleId=${cyc.Id}`)).body;
  assert(offsite.topics.length >= 2, 'ظهرت المواضيع في Offsite Planning Room');

  // 24. Record a final decision + action owner.
  const topic = offsite.topics[0];
  const execUser = (await exec('GET', '/api/auth/me')).body.user;
  const fin = await planning('POST', `/api/offsite/${topic.Id}`, {
    DiscussionNotes: 'تمت المناقشة', FinalDecision: 'الموافقة والتنفيذ في الربع الأول',
    ActionOwnerUserId: execUser.id, DueDate: '2027-03-31', Status: 'DECIDED', createAction: true,
  });
  assert(fin.status === 200, 'تم تسجيل القرار النهائي ومالك الإجراء');

  // 25. Full audit trail exists.
  await login(planning, 'admin');
  const audit = (await planning('GET', '/api/audit')).body.logs;
  const actions = new Set(audit.map((a) => a.Action));
  assert(['SUBMIT', 'RETURN', 'COMMENT', 'ESCALATE', 'EXECUTIVE_DECISION', 'APPROVE'].every((a) => actions.has(a)),
    'يوجد Audit Trail كامل لكل الأحداث');

  console.log(`\n=== النتيجة: ${passed} ناجحة، ${failed} فاشلة ===\n`);
  server.close();
  process.exit(failed === 0 ? 0 : 1);
}

boot();
server.listen(config.server.port, '127.0.0.1', () => {
  run().catch((e) => { console.error(e); server.close(); process.exit(1); });
});
