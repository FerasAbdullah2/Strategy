# منصة التخطيط السنوي — Annual Planning Hub (MVP القابل للتشغيل)

نظام إلكتروني متكامل لإدارة **دورة التخطيط السنوي** في الهيئة: من إطلاق الدورة وطلب خطط
القطاعات، مرورًا بالمراجعة والملاحظات والتصعيد والقرارات التنفيذية، وحتى تجهيز مخرجات
الـOffsite واعتماد الخطة النهائية.

هذه النسخة (**المرحلة الأولى**) مبنية بلغة **Node.js بدون أي تبعيات خارجية** وقاعدة
بيانات **SQLite مدمجة**، بحيث **تعمل فورًا** دون تثبيت أي حزمة — وهدفها إثبات الـWorkflow
الكامل وتجربة كل الشاشات. المرحلة الثانية (‎.NET 8 + SQL Server + React) موثّقة في
`../README.md` و `../database/`.

> **مبدأ التصميم:** SQL هو مصدر الحقيقة الوحيد. Active Directory والبريد (SMTP) خلف
> **Interfaces/Services** — يُستخدم `LocalAuthProvider` و `LogEmailSender` في التطوير،
> ويُستبدلان بـ `ActiveDirectoryAuthProvider` و `SmtpEmailSender` في الإنتاج **دون تغيير
> بقية النظام**.

---

## التشغيل السريع

المتطلب الوحيد: **Node.js 22.5+** (يوفّر `node:sqlite` المدمج).

```bash
cd mvp
node src/db/seed.js      # ينشئ قاعدة البيانات ويزرع بيانات تجريبية (اختياري - يحدث تلقائيًا)
npm start                # يشغّل الخادم على http://localhost:4000
```

ثم افتح <http://localhost:4000> وسجّل الدخول بأي حساب تجريبي (زر الدخول السريع في صفحة
الدخول). كلمة المرور للجميع: **`Cst@1234`**.

### أوامر مفيدة

```bash
npm start          # تشغيل الخادم
npm run seed       # زرع البيانات (لا يعيد الزرع إن كانت موجودة)
npm run reseed     # إعادة الزرع بالقوة
npm run reset      # حذف القاعدة وإعادة الزرع من الصفر
npm run test:e2e   # تشغيل سيناريو القبول End-to-End كاملًا (30 تحقق)
```

---

## الحسابات التجريبية (Development)

| المستخدم | الدور | القطاع |
|---|---|---|
| `admin` | مدير النظام | — |
| `planadmin` | مدير التخطيط | الاستراتيجية |
| `reviewer` | مراجع التخطيط | الاستراتيجية |
| `exec` | الإدارة العليا | — |
| `viewer` | مشاهد | الاستراتيجية |
| `owner_strat` … `owner_corp` | مسؤول القطاع | لكل قطاع |
| `coord_strat` … `coord_corp` | منسق القطاع | لكل قطاع |

القطاعات المزروعة: الاستراتيجية والتخطيط، الاتصالات، الفضاء، التقنية والذكاء الاصطناعي،
التمكين المؤسسي.

---

## سيناريو القبول End-to-End (section 48)

يُشغّل آليًا عبر `npm run test:e2e` ويغطي:

1. وجود دورة **التخطيط السنوي 2027** والقطاعات.
2. المنسق ينشئ **أهداف/مبادرات/تحديات** ويربطها بالاستراتيجية.
3. مسؤول القطاع **يعتمد ويُرسل** الخطة → مُنع التعديل بعد الإرسال.
4. المراجع يستلم **مهمة + إشعار + بريد** ويضيف **ملاحظة** على عنصر محدّد.
5. القطاع يعدّل (**Version History**) ويرد على الملاحظة.
6. المراجع يحل ملاحظة، وأخرى تصبح **Disputed** ثم **Escalated**.
7. الإدارة العليا تستلم **Decision Required** وتُصدر القرار.
8. اعتماد خطة القطاع → **Approval Email**.
9. تحديد مبادرات/تحديات للـ**Offsite** وتجميعها تلقائيًا.
10. تسجيل **القرار النهائي** ومالك الإجراء.
11. وجود **Audit Trail** كامل.

النتيجة الحالية: ✅ **30/30**.

---

## المعمارية (Architecture)

```
mvp/
├── src/
│   ├── config.js               إعدادات البيئة (AUTH_MODE, EMAIL_MODE, SMTP, ...)
│   ├── server.js               خادم HTTP (node:http) + خدمة الملفات + معالجة أخطاء عامة
│   ├── db/
│   │   ├── schema.sql          مخطط قاعدة البيانات (يحاكي تصميم SQL Server)
│   │   ├── db.js               طبقة الوصول (node:sqlite) + Optimistic Concurrency
│   │   └── seed.js             بيانات التطوير التجريبية
│   ├── lib/                    http, rbac, util (crypto)
│   ├── services/
│   │   ├── authService.js      Local/ActiveDirectory providers (Interface)
│   │   ├── emailService.js     Log/Smtp senders + Email Queue worker
│   │   ├── notificationService.js  محرك الإشعارات + المهام + قوالب البريد
│   │   ├── workflowService.js  محرك الـWorkflow والحالات والتحقق (القلب)
│   │   ├── auditService.js     Audit Trail + Timeline + Version History
│   │   └── reminderJob.js      محرك التذكيرات المجدول
│   └── routes/
│       ├── api.js              كل مسارات REST + حراسة الصلاحيات RBAC
│       └── entities.js         CRUD عام للعناصر مع حراسة الـWorkflow
├── public/                     الواجهة (SPA عربية RTL بهوية CST) — index.html, app.js, styles.css
├── test/e2e.js                 سيناريو القبول الكامل
└── data/                       قاعدة البيانات (SQLite) والمرفقات (لا تُرفع لـgit)
```

### التدفق
`Frontend (SPA) → REST API → SQLite`. الواجهة لا تتعامل مع قاعدة البيانات مباشرة.

### الأمان والحوكمة
- **RBAC** مرن: الأدوار والصلاحيات في قاعدة البيانات (تُضاف أدوار جديدة دون تعديل الكود).
- **Audit** لكل عملية حساسة (Login/Create/Edit/Submit/Approve/Escalate/Decision…).
- **Optimistic Concurrency** عبر `RowVersion` (تحذير عند تعارض التعديلات).
- **Workflow Validation**: لا اعتماد لخطة غير مُرسلة، لا إغلاق دورة بقرارات معلّقة،
  لا تعديل لعنصر بعد الإرسال إلا بإعادة رسمية.
- معالجة أخطاء عامة **لا تُظهر Stack Trace** للمستخدم.

---

## الإعدادات (Configuration)

كل الإعدادات خارج الكود عبر متغيرات البيئة — انسخ `.env.example` إلى `.env`. أهمها:

| المتغير | القيمة | الوصف |
|---|---|---|
| `AUTH_MODE` | `LOCAL` / `ACTIVE_DIRECTORY` | مزوّد المصادقة |
| `EMAIL_MODE` | `LOG` / `SMTP` | تسجيل البريد أو إرساله فعليًا |
| `DATABASE_FILE` | مسار | ملف SQLite |
| `SMTP_*` | — | إعدادات Exchange الداخلي |
| `AD_*` | — | إعدادات Active Directory |
| `REMINDER_OFFSETS` | `7,3,1,0,-1` | أيام التذكير حول المواعيد |

### الانتقال للإنتاج (On-Premise)
1. `AUTH_MODE=ACTIVE_DIRECTORY` وتعبئة `AD_*` (وتنفيذ الـLDAP bind داخل
   `ActiveDirectoryAuthProvider.authenticate`).
2. `EMAIL_MODE=SMTP` وتعبئة `SMTP_*` (المرسل `SmtpEmailSender` جاهز).
3. لا تغييرات أخرى مطلوبة — بقية النظام مستقل عن هذه التكاملات.

> ملاحظة: Active Directory مسؤول عن **إثبات الهوية فقط**؛ الأدوار والصلاحيات والقطاع
> تُدار من قاعدة بيانات النظام (جدول `Users` + `UserRoles`).

---

## الوحدات المنفّذة (MVP - section 46)

Local Auth · Users/Roles/RBAC · Planning Cycles · Strategy (Pillars/Objectives/KPIs) ·
Sector Workspace · Objectives · Initiatives · Challenges · Dependencies · Submit/Review ·
Review Comments (مرتبطة بالعنصر) · Review Rounds · Resolve/Dispute · Escalation ·
Executive Decision Center · Strategic Alignment · Planning Dashboard · My Tasks ·
Notification Center · Email Queue · Reminder Job · Offsite Room · Global Search ·
Activity Timeline · Version History · Audit Trail · Offsite Export (JSON).
