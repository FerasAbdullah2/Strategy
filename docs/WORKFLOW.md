# الـWorkflow والحالات (Statuses) وأحداث البريد

## حالات دورة التخطيط (PlanningCycle.Status)
`DRAFT → OPEN_SUBMISSION → UNDER_REVIEW → RESOLUTION → EXECUTIVE_REVIEW → OFFSITE → FINAL_APPROVAL → CLOSED`

## حالات خطة القطاع (SectorPlan.Status)
```
DRAFT ──submit──▶ SUBMITTED ──start-review──▶ UNDER_REVIEW
  ▲                    │                            │
  │                    └────────return─────────────┤
  │                                                 ▼
RETURNED ◀────────────────return───────────────────┤
  │                                                 │
  └──resubmit (round++)──▶ SUBMITTED …      approve ▼
                                              APPROVED ──reopen──▶ RETURNED
```
قواعد التحقق:
- لا يمكن الإرسال بدون هدف سنوي واحد على الأقل.
- لا يمكن التعديل على العناصر بعد الإرسال إلا بعد إعادة الخطة (`RETURNED`).
- لا يمكن الاعتماد وهناك ملاحظات `OPEN` / `DISPUTED` / `ESCALATED`.
- تعديل خطة معتمدة يتطلب **إعادة فتح رسمية** (`reopen`).

## حالات الملاحظة (ReviewComment.Status)
`OPEN → RESPONDED → RESOLVED` — أو `DISPUTED → ESCALATED` (يُنشئ Decision Case).

## حالات حالة القرار (DecisionCase.Status)
`OPEN → ESCALATED → DECIDED` — القرار التنفيذي أحد:
`APPROVE_SECTOR` | `APPROVE_PLANNING` | `REQUEST_MODIFICATION` | `OTHER`.

## حالات الاعتمادية (Dependency.Status)
`PENDING | ACCEPTED | REJECTED | IN_PROGRESS | RESOLVED`.

## الأولوية (Priority)
`LOW | MEDIUM | HIGH | CRITICAL`.

---

## أحداث البريد/الإشعارات (section 23)
تُصدَر تلقائيًا وتُوضع في `EmailQueue` + مركز الإشعارات:

| الحدث | متى | المستقبِل |
|---|---|---|
| `CYCLE_OPENED` | فتح الدورة (`OPEN_SUBMISSION`) | مستخدمو القطاعات |
| `SUBMISSION` | إرسال القطاع خطته | فريق التخطيط |
| `REVIEW_COMMENT` | إضافة ملاحظة | القطاع |
| `RETURNED` | إعادة الخطة للتعديل | القطاع |
| `RESPONSE_RECEIVED` | رد القطاع | فريق التخطيط |
| `APPROVAL` | اعتماد خطة/عنصر | القطاع |
| `ESCALATION` | تصعيد نقطة اختلاف | الإدارة العليا |
| `EXECUTIVE_DECISION` | صدور قرار تنفيذي | التخطيط + القطاع |
| `OFFSITE` | إضافة موضوع Offsite | الإدارة العليا |
| `FINAL_APPROVAL` | اعتماد الخطة النهائية | الجميع |
| `DEADLINE_REMINDER` / `DECISION_REQUIRED` | من محرك التذكيرات | حسب القاعدة |

## أحداث محرك التذكيرات (section 24)
يمسح يوميًا: خطط لم تُرسل قرب الموعد (7/3/1/0/-1 يوم)، ملاحظات بانتظار الرد،
خطط بانتظار الاعتماد، وقرارات مُصعّدة معلّقة — ويرسل التذكير حسب `NotificationRules`.
