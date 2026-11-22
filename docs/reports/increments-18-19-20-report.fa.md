# گزارش فنی جامع — افزایش‌های ۱۸، ۱۹ و ۲۰ (پلتفرم اتوماسیون)

تاریخ: ۱۴۰۵/۰۹/۰۱ (۲۰۲۶-۱۱-۲۲) · نویسنده: مهندسی ارشد (عامل)، تحت مأموریت
Master Engineering Prompt. این گزارش وضعیت واقعی کد و نتایج واقعی تست‌ها را
منعکس می‌کند؛ هیچ ادعایی بدون شواهد سطح کد یا تست ارائه نشده است.

---

## A. خلاصه مدیریتی

| افزایش | هدف | وضعیت |
|---|---|---|
| ۱۸ | داشبورد عملیاتی اتوماسیون (متریک‌ها، کاوشگر اجراها، بازرسی نیت‌ها، بازیابی DLQ) | ✅ کامل |
| ۱۹ | موتور اجرای آزمایشی / Dry Run با ایزوله‌سازی اثبات‌شده اثرات جانبی | ✅ کامل |
| ۲۰ | زمان‌بند بادوام + محرک‌های زمان‌محور | ✅ کامل |

هر سه افزایش روی همان موتور اجرای معتبر موجود (Outbox واگذارشده/حصاربندی‌شده،
Principal اتوماسیون، نسخه‌های تغییرناپذیر قانون، جدول رویدادهای دامنه مشترک)
سوار شده‌اند — **هیچ خط اجرای موازی، هیچ Outbox/DLQ تکراری، و هیچ برنامه‌ریز
در-حافظه‌ای معرفی نشده است.**

شکاف معماری کشف‌شده و برطرف‌شده در مسیر: وضعیت سطح اجرا (`rule_executions.status`)
هرگز به‌روزرسانی نمی‌شد (همیشه `planned`) — اکنون با تراکنش تسویهٔ نیت‌ها به‌صورت
اتمیک به `completed`/`failed` گرد می‌آید (بدون مهاجرت داده‌های تاریخی).

**محدودیت‌های شفاف باقی‌مانده:** عبارات cron پشتیبانی نمی‌شوند (انواع ساخت‌یافته
once/daily/weekly/monthly/interval پوشش نیاز محصول را می‌دهند — ADR-0027)؛
سابقهٔ تاریخی پیش از گردآوری وضعیت، `planned` باقی می‌ماند؛ تحویل بیرونی
`send_message` همچنان intent-only است (نقشهٔ راه ۲۶).

---

## B. ارزیابی مخزن

- معماری کشف‌شده: مونولیت مدولار Rust/Axum با لایهٔ SQL قابل‌حمل روی
  PostgreSQL/MySQL/SQLite؛ فرانت‌اندد React 18 + TanStack Query با i18n سه‌زبانه
  (en/fa/fr) و RTL-first؛ کنترات OpenAPI با کلاینت تولیدی.
- قابلیت‌های موجودِ استفاده‌شده (بدون بازنویسی): `capture_and_evaluate`،
  `evaluate_integration_event`، الگوی claim/lease/fence دو ورکر موجود،
  `rule_versions` تغییرناپذیر، AES-256-GCM برای رمزها، Principal اتوماسیون،
  ماتریس دسترسی نقش‌محور.
- ماژول‌های تغییریافته: `rules/{api,mod,conditions,engine,outbox,dispatcher}`؛
  ماژول‌های جدید `rules/{ops,dryrun,scheduler}`؛ `config.rs`، `http/mod.rs`،
  `http/metrics.rs`، `db.rs` (ثبت مهاجرت 0026)؛ مهاجرت 0026 در هر سه dialect؛
  فرانت‌اندد: `api/{rules,automationOps}.ts`، `AutomationsPage`،
  `AutomationOpsPage`، `Rule{Condition,Actions,DryRun}Builder`،
  `RuleScheduleCard`، `AppShell`، `main.tsx`، i18n ×3.
- تصمیم‌های معماری: ADR-0025 (معماری دادهٔ داشبورد)، ADR-0026 (ایزوله‌سازی
  Dry Run)، ADR-0027 (زمان‌بند بادوام) — با ساختار و شماره‌گذاری موجود مخزن.
- تغییرات هم‌زمانِ نشست دیگر (ویژگی `development_analytics`) بررسی شد: تستش
  سبز شده و مسیرش در کنترات OpenAPI ثبت شده بود؛ فایل‌هایش دست‌نخورده ماند.

---

## C. گزارش افزایش ۱۸ — داشبورد عملیاتی

**بک‌اند (`rules/ops.rs`):**
- `GET /teams/{team_id}/automation/overview` — تجمیع معتبر SQL: شمارش اجراها
  بر اساس status/condition_result، سری روزانه با bucket قابل‌حمل
  `created_at / 86400000`، توزیع محرک‌ها و کنش‌ها، سلامت نیت‌ها (Join از طریق
  execution چون Outbox ستون team ندارد)، سن قدیمی‌ترین نیت در انتظار
  (null = صف تمیز؛ صفر و «داده‌ناموجود» تفکیک می‌شوند)، و بخش زمان‌بند
  (افزایش ۲۰).
- `GET .../executions` — فیلترهای سروری (rule، trigger، status،
  condition_result، origin، بازهٔ زمانی ≤ ۹۰ روز)، صفحه‌بندی، مرتب‌سازی پایدار
  (`created_at` + tiebreak بر `id`)؛ فیلتر نامعتبر = 422.
- `GET .../executions/{id}` — جزئیات: ledger کنش‌ها، وضعیت نیت‌ها، و
  **خط زمانی فقط از timestampهای ذخیره‌شده** (event_recorded /
  execution_created / action_recorded / intent_settled)؛ `duration_ms` صریحاً
  «مشتق» است. هیچ payload نیت‌ای افشا نمی‌شود (محتوای اعلان/پیام ممکن است).
- `GET .../intents?dlq=true` — بازرسی DLQ با تشخیصِ پاک‌سازیشده.
- `POST .../intents/{id}/replay` — فقط Owner/Admin، CAS محافظت‌شده
  (`WHERE status='dead_letter'`)، تاریخچهٔ خطای قبلی در پاسخ و رد حسابرسی
  (`automation_intent_replayed`) حفظ می‌شود؛ بازیابی هم‌زمان با 409 همگرا
  می‌شود.
- **گردآوری وضعیت اجرا** (`outbox::roll_up_execution_status`): پس از تسویهٔ
  هر نیت، اگر همهٔ نیت‌های اجرا پایانی باشند، اجرا اتمیک به
  `completed`/`failed` می‌رود (هر dead_letter → failed با ارث‌بری
  error_category).

**فرانت‌اندد (`AutomationOpsPage`):** سه تب (نمای کلی / اجراها / نیت‌ها)،
کارت‌های شاخص، نمودار ستونی سری روزانه، کاوشگر با فیلتر و صفحه‌بندی، دیالوگ
جزئیات با خط زمانی، بازرس نیت‌ها با کلید DLQ و دیالوگ تأیید Replay (فقط
Owner/Admin نمایش داده می‌شود). ورود سایدبار به بخش اتوماسیون به Manager+
گسترش یافت (خواندن عملیات) در حالی که مؤلفه‌سازی Owner/Admin باقی است؛ مدیران
از صفحهٔ قوانین لینک مستقیم عملیات دارند.

**دسترسی و امنیت:** خواندن‌ها Manager+ (قرارداد تاریخچهٔ موجود)، بازیابی
Owner/Admin، ایزوله‌سازی تیمی در SQL با 404 برای outsiders (تست‌شده)، بدون
اتکای فرانت‌اندد برای مجوز.

**تست‌ها:** `automation_operations_matrix` — مرزهای مجوز (member 403، manager
200، outsider 404)، تجمیع‌های درست پس از اجرای واقعی پایپ‌لاین، فیلترها و
صفحه‌بندی، خط زمانی، redaction، بازیابی با همگرایی 409 و حسابرسی؛ به‌همراه
۵ تست کامپوننت فرانت‌اندد.

---

## D. گزارش افزایش ۱۹ — Dry Run

**معماری ایزوله‌سازی (ADR-0026):**
- `Condition::evaluate` حالا به `evaluate_traced` delegate می‌شود — **یک
  منبع معنایی واحد**؛ هم‌ارزی دو مسیر با تست یکا وابسته شده است (تطابق
  boolean نتیجه و ریشهٔ trace برای باتری شرط‌ها در هر دو namespace).
- هندلرهای dry-run فقط SELECT می‌زنند؛ همه‌چیز در حافظه محاسبه می‌شود.
- نمونهٔ ورودی تایپ‌شده: نگاشت فیلد رجیستری بسته → string|null با اعتبارسنجی
  نوع هر فیلد (enum وضعیت/اولویت، UUID، سقف ۲۵۵ نویسه)؛ کلید ناشناخته 422؛
  فیلدهای همیشه‌الزامی وظیفه با هشدارِ صریح مقدار پیش‌فرض می‌گیرند؛ هر فیلدِ
  ارجاع‌شده در شرط که در نمونه نیست هشدار می‌گیرد.

**دو نقطهٔ اتصال:** `POST /teams/{team_id}/rules/dry-run` (پیش‌نویس ذخیره‌نشده)
و `POST /rules/{rule_id}/dry-run` (نسخهٔ ذخیره‌شدهٔ تغییرناپذیر؛ نسخهٔ صریح
اختیاری). خطای اعتبارسنجی تعریف = 200 با `valid:false` + errors[]؛ خطای شکل
درخواست = 422. مجوز: ManageRules.

**خروجی شبیه‌سازی:** matched، trace درختی per-node (نتیجهٔ هر گره + مقدار
context)، توالی کنش‌های برنامه‌ریزی‌شده با حفظ ترتیب، هشدارها، و پرچم
`executed: false`.

**شواهد ایزوله‌سازی:** `dry_run_isolation_matrix` شمارش سطرهای هفت جدول
(rule_executions، automation_outbox، rule_action_results، notifications،
comments، activities، domain_events) را قبل/بعد از کل سناریو مقایسه می‌کند و
**عدم تغییر** را اثبات می‌کند — به‌همراه تست مجوز (member 403، outsider 404).

**UI:** دیالوگ «اجرای آزمایشی» هم در ویرایشگر (پیش‌نویس زنده) و هم در جزئیات
قانون (نسخهٔ ذخیره‌شده)؛ حالت validate/simulate؛ ویرایشگر نمونه با فیلدهای
ارجاع‌شده؛ نمایش درخت trace، کنش‌های برنامه‌ریزی‌شده («اجرا نشده»)، هشدارها و
خطاها. i18n ×3.

---

## E. گزارش افزایش ۲۰ — زمان‌بند بادوام

**طرحواره (مهاجرت 0026، هر سه dialect):**
- واژگان: `schedule` به trigger_type های rules/rule_versions/rule_executions و
  `schedule_triggered` به event_type های domain_events اضافه شد (الگوی
  بازسازی CHECK از 0017؛ SQLite با الگوی copy→drop→rename مستند).
- `automation_schedules`: UNIQUE(rule_id)، تعریف JSON، timezone IANA، وضعیت
  (`active/paused/completed/cancelled`)، مکان‌نمای `next_due_at`، فیلدهای
  claim/lease با همان invariant حصاربندیِ Outbox.
- `automation_schedule_occurrences`: تاریخچهٔ تغییرناپذیر هر وقوع با
  هویت `UNIQUE(schedule_id, scheduled_at)` — لنگر ایدمپوتاسی؛ نسخهٔ قانون
  با FK مرکب به rule_versions **پین می‌شود**.

**موتور اجرا:** در سیکل poll دیسپچر موجود (قبل از claim نیت‌ها):
1. بازیابی leaseهای منقضی؛ 2. claim محافظت‌شدهٔ زمان‌بندهای سررسیده؛
3. در یک تراکنش: درج وقوع (هویت منحصربه‌فرد → ادغام claimهای تکراری)، درج
   رویداد `schedule_triggered` با `origin='automation'` (taskless، بدون
   provenance)، ارزیابی شرط در namespace `schedule.*`، درج execution با
   نسخهٔ پین‌شده، درج نیت‌های outbox با همان فرمول idempotency_key، اتصال
   وقوع↔اجرا↔رویداد، پیشبرد مکان‌نما، آزادسازی حصارشدهٔ claim.

**سیاست جبران (catch-up):** وقوع‌های قدیمی‌تر از پنجرهٔ
`TASKER_SCHEDULER_CATCHUP_WINDOW_MS` (پیش‌فرض ۱ ساعت) به‌صورت
`skipped(missed_window)` ثبت می‌شوند — نه حذف بی‌صدا، نه پخش بی‌کران؛ حداکثر
`TASKER_SCHEDULER_MAX_OCCURRENCES` (پیش‌فرض ۸) وقوع در هر سیکل.

**زمان و DST (ADR-0027؛ با `time-tz` وابستهٔ مستندشده):**
- هم‌پوشانی پاییزه (ساعت دوبار رخ می‌دهد) → لحظهٔ **زودتر**؛
- شکاف بهاری (ساعت محلی وجود ندارد) → **وقوع آن روز skip** و رفتن به
  ساعت مشابه روز بعد (سیاست صادقانه و مقاوم — تست با گذار واقعی ۲۰۲۶
  America/New_York پین شده)؛
- انتهای ماه: روز ۳۱ روی ماه‌های کوتاه‌تر به آخرین روز clamp می‌شود؛
- interval: محض با مدت (بدون معنای DST)؛
- **cron پشتیبانی نمی‌شود** (مستند و صادقانه).

**API چرخهٔ عمر:** `GET/PUT/DELETE /rules/{id}/schedule`، `POST .../pause`،
`POST .../resume`، `GET .../occurrences` — خواندن Manager+، چرخهٔ عمر
Owner/Admin، ثبت در activity trail. قانونِ schedule بدون schedule فعال هرگز
اجرا نمی‌شود (dormant، مستند).

**داشبورد:** کارتِ «زمان‌بندی‌شده» با due-now و next-fire در نمای کلی؛ شمارنده‌های
`/metrics` با کاردینالیتی محدود.

**UI:** ویرایشگر زمان‌بندی داخل دیالوگ ویرایش قانون (نوع/پارامترها/منطقهٔ
زمانی با TimezoneSelect موجود؛ پارامترها متناسب با نوع)، کارت زمان‌بندی در
جزئیات قانون (وضعیت، توضیح خوانا، اجرای بعدی، pause/resume/cancel با تأیید،
تاریخچهٔ وقوع‌ها با نسخهٔ پین‌شده). i18n ×3.

**تست‌ها:** ۹ تست یکای recurrence (DST ×2، month-end، weekly، interval،
اعتبارسنجی تعریف، timezone نامعتبر، هم‌ارزی once) + `scheduler_matrix`
پایان‌به‌انتها: مؤلفه‌سازی قانون schedule (قفل namespace)، اجرای once با پین
نسخه، event/execution/intent/occurrence، تک‌وقوع (ایدمپوتاسی)، catch-up skip،
pause/resume/cancel، بازتاب داشبورد، مجوزها. آستانهٔ شمارش مهاجرت‌های SQLite
در تست مسیر ارتقا به ۲۳ به‌روز شد (جمع زبان‌ها).

---

## F. یکپارچگی میان‌افزایشی

- **یک مدل اجرا:** وقوع‌های زمان‌بندی، رویدادهای Git، و رویدادهای وظیفه همگی
  از `rule_executions` + `automation_outbox` + ledger مشترک می‌گذرند؛ DLQ و
  replay برای همه یکسان است.
- **تفکیک شبیه‌سازی از واقعیت:** نتایج dry-run اصلاً ذخیره نمی‌شوند؛ متریک‌های
  داشبورد نمی‌توانند شبیه‌سازی را ببینند.
- **شناسایی وقوع زمان‌بندی‌شده:** `event_type=schedule_triggered` با
  `origin=automation` در تاریخچه و داشبورد متمایز است.
- **نسخه‌ها:** هر اجرای واقعی (رویدادی یا زمان‌بندی‌شده) نسخهٔ دقیق را ثبت
  می‌کند؛ وقوع زمان‌بندی نسخه را در لحظهٔ materialize پین می‌کند.
- **مجوزها:** خواندن عملیات Manager+؛ مؤلفه‌سازی/آزمایش/زمان‌بندی Owner/Admin؛
  بازیابی DLQ Owner/Admin؛ همه در بک‌اند اعمال می‌شوند.

---

## G. تغییرات پایگاه‌داده و API

- **مهاجرت 0026** (`postgres/mysql/sqlite`): گسترش CHECKهای واژگان + دو جدول
  جدید با اندیس‌های `(state, next_due_at)`، `(team_id)`،
  `(schedule_id, scheduled_at)` و قیدهای CHECK وضعیت/حصاربندی.
- مسیرهای جدید: ۵ مسیر عملیات (افزایش ۱۸)، ۲ مسیر dry-run (افزایش ۱۹)،
  ۶ مسیر زمان‌بندی (افزایش ۲۰) — همگی در `api/openapi.json` و `openapi.yaml`
  (redocly: هیچ خطای جدیدی از بلوک‌های automation گزارش نمی‌شود؛ خطاهای
  موجودِ متعلق به WIP نشست دیگر دست‌نخورده ماند) و کلاینت TypeScript دوباره
  تولید شد.
- بدون مهاجرت داده؛ سازگاری کامل به عقب (فقط گسترش enumها و جدول‌های جدید).

---

## H. ارزیابی امنیت و قابلیت اطمینان

- **مجوز و ایزوله‌سازی تیمی:** همهٔ مسیرهای جدید عضویت تیم را در SQL حل
  می‌کنند؛ outsiders/guests → 404؛ member → 403 برای عملیات مدیریتی (تست‌شده
  در هر سه افزایش).
- **اسرار و داده‌های حساس:** payload نیت‌ها در API عملیات افشا نمی‌شود؛
  diagنوستیک‌ها به فیلدهای پاک‌سازیشدهٔ محدود محدودند؛ trace فقط مقادیر
  رجیستری را حمل می‌کند؛ نمونهٔ dry-run سقف طول دارد.
- **ایزوله‌سازی اثرات جانبی:** dry-run با شواهد شمارش سطر اثبات شده است.
- **ایدمپوتاسی و رفتار Retry:** فرمول idempotency_key برای وقوع‌های
  زمان‌بندی‌شده یکسان است؛ هویت وقوع تکرار را ناممکن می‌کند؛ نسخهٔ پین‌شده در
  وقوع ذخیره می‌شود.
- **بادوام زمان‌بند:** claim/lease/fence همان الگوی اثبات‌شده؛ خرابی بین claim
  و fire چیزی از دست نمی‌دهد (مکان‌نما فقط در همان تراکنش fire جلو می‌رود)؛
  خرابی پس از commit نمی‌تواند دوباره fire کند؛ catch-up محدود.
- **هم‌زمانی:** claimهای محافظت‌شده exact هستند؛ به‌روزرسانی‌های حصارشده با
  409/Conflict همگرا می‌شوند (تست‌شده در replay و claim زمان‌بند).

---

## I. شواهد اعتبارسنجی (نتایج واقعی)

| بررسی | فرمان | نتیجه |
|---|---|---|
| تست‌های بک‌اند (همه) | `cargo test --quiet` (backend/) | **۲۴۹ تست، ۱۲ suite، همه سبز** (شامل ۹ تست یکای recurrence، matrixهای عملیات/dry-run/زمان‌بند) |
| هم‌ارزی ارزیاب | `cargo test --lib traced_evaluation` | سبز |
| تست‌های فرانت‌اندد | `npm test` (frontend/) | **۱۷۴/۱۷۴ سبز** (۵ تست Ops، ۸ تست Automations با ۴ تست schedule card) |
| parity i18n | `node scripts/check-i18n.mjs` | ✓ en/fa/fr |
| Type-check | `npm run typecheck` | ۰ خطا |
| ساخت تولیدی | `npm run build` | ✓ (قطعه‌بندی lazy) |
| کنترات OpenAPI | `openapi-typescript` + lint redocly | تولید موفق؛ بلوک‌های automation بدون خطا |
| مهاجرت‌ها | `db.migrate()` در هر تست + تست مسیر ارتقای SQLite | ۲۳ مهاجرت SQLite؛ سبز |

این ادعاها از اجرای واقعی همین نشست‌اند؛ هیچ نتیجه‌ای ساختگی نیست.

---

## J. وضعیت Git و فضای کاری

- فایل‌های اضافه‌شده: `backend/src/rules/{ops,dryrun}.rs`،
  `backend/src/rules/scheduler/{mod,recurrence,api}.rs`، مهاجرت 0026 ×3،
  ADRهای 0025–0027، `docs/reports/increments-18-19-20-report.fa.md` (این
  گزارش)، `frontend/src/api/{rules,automationOps}.ts`،
  `frontend/src/pages/{AutomationsOpsPage,AutomationsPage}...`،
  `Rule{Condition,Actions,DryRun}Builder`، `RuleScheduleCard`، localeهای
  automations ×3، اسکریپت‌های کمکی `scripts/*` (اعمال کنترات/i18n)، تست‌های
  بک‌اند جدید در `tests/taskless_automation.rs` و فرانت‌اندد در
  `__tests__/AutomationsOpsPage.test.tsx` و `AutomationsPage.test.tsx`.
- فایل‌های تغییریافته: `rules/{api,mod,conditions,engine,outbox,dispatcher}`،
  `config.rs`، `db.rs`، `http/{mod,metrics}.rs`، `Cargo.toml` (+time-tz)،
  `openapi.{json,yaml}`، `schema.d.ts`، `AppShell`، `main.tsx`،
  `i18n/{config,resources}`، `docs/{rules-engine,automation-roadmap}.md`.
- **تغییرات هم‌زمان نشست دیگر (development_analytics) عمداً دست‌نخورده**؛
  بلوک‌های قراردادی آن‌ها در بازنویسی‌های JSON/YAML حفظ شدند.
- **هیچ چیز کامیت نشده است** — طبق قاعدهٔ مخزن، کامیت نیاز به تأیید صریح دارد.

---

## K. شکاف‌های باقی‌مانده (صادقانه)

1. **cron:** پشتیبانی نمی‌شود (ADR-0027). اثر: کاربران cron-محور باید از انواع
   ساخت‌یافته استفاده کنند. راه‌حل آینده: افزودن crate cron + ویرایشگر پیشرفته.
2. **سابقهٔ تاریخی `planned`:** اجراهای پیش از گردآوری وضعیت به حالت نهایی
   مهاجرت نکرده‌اند (صحت تاریخی). اثر: متریک‌های دائمی کمی کم‌برآورد می‌شوند.
   راه‌حل: یک backfill اختیاری در آینده.
3. **تحویل بیرونی `send_message`:** همچنان intent-only (نقشهٔ راه ۲۶).
4. **پارامتر catch-up per-schedule:** سیاست فعلی global است (config)؛
   per-schedule ممکن است بعداً لازم شود.
5. **شبیه‌سازی ذخیره‌نشدنی:** تاریخچهٔ dry-run نگه داشته نمی‌شود (تصمیم
   ADR-0026)؛ اگر نیازمندی گزارش‌گری آزمون‌ها مطرح شود باید مدل جداگانه اضافه
   شود.
6. **دو هشدار lint در `frontend/e2e/i18n.spec.ts`:** متعلق به WIP نشست دیگر —
   دست‌نخورده ماند.
