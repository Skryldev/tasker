"""Add Increment-20 schedule i18n keys to the automations namespace (en/fa/fr)."""

import json, collections

SCHEDULE = collections.OrderedDict([
    ("title", {"en": "Schedule", "fa": "زمان‌بندی", "fr": "Planification"}),
    ("editorTitle", {"en": "When should it run?", "fa": "چه زمانی اجرا شود؟", "fr": "Quand exécuter ?"}),
    ("kind", {"en": "Recurrence", "fa": "تکرار", "fr": "Récurrence"}),
    ("kinds", collections.OrderedDict([
        ("once", {"en": "One time", "fa": "یک‌بار", "fr": "Une fois"}),
        ("daily", {"en": "Daily", "fa": "روزانه", "fr": "Chaque jour"}),
        ("weekly", {"en": "Weekly", "fa": "هفتگی", "fr": "Chaque semaine"}),
        ("monthly", {"en": "Monthly", "fa": "ماهانه", "fr": "Chaque mois"}),
        ("interval", {"en": "Every N minutes", "fa": "هر N دقیقه", "fr": "Toutes les N minutes"}),
    ])),
    ("at", {"en": "Instant (RFC 3339, e.g. 2026-12-01T09:30:00Z)", "fa": "لحظه (RFC 3339، مثل 2026-12-01T09:30:00Z)", "fr": "Instant (RFC 3339, ex. 2026-12-01T09:30:00Z)"}),
    ("atPlaceholder", {"en": "2026-12-01T09:30:00Z", "fa": "2026-12-01T09:30:00Z", "fr": "2026-12-01T09:30:00Z"}),
    ("time", {"en": "Time of day (HH:MM)", "fa": "ساعت روز (HH:MM)", "fr": "Heure (HH:MM)"}),
    ("weekdays", {"en": "ISO weekdays 1-7 (Mon=1)", "fa": "روزهای هفته ISO ۱-۷ (دوشنبه=۱)", "fr": "Jours ISO 1-7 (lun=1)"}),
    ("weekdaysPlaceholder", {"en": "1, 3, 5", "fa": "۱، ۳، ۵", "fr": "1, 3, 5"}),
    ("dayOfMonth", {"en": "Day of month (1-31)", "fa": "روز ماه (۱-۳۱)", "fr": "Jour du mois (1-31)"}),
    ("everyMinutes", {"en": "Every N minutes", "fa": "هر N دقیقه", "fr": "Minutes"}),
    ("timezoneLabel", {"en": "Timezone", "fa": "منطقه زمانی", "fr": "Fuseau horaire"}),
    ("editorHint", {
        "en": "Wall-clock kinds observe daylight-saving time in the selected zone; nonexistent local times skip to the next day.",
        "fa": "انواع ساعت‌دیواری تغییرات ساعت تابستانی منطقه انتخابی را رعایت می‌کنند؛ ساعت‌های محلی ناموجود به روز بعد می‌پرند.",
        "fr": "Les récurrences horaires respectent l'heure d'été de la zone ; les heures locales inexistantes passent au lendemain.",
    }),
    ("none", {"en": "No schedule attached. Edit the rule to add one.", "fa": "زمان‌بندی‌ای متصل نیست. برای افزودن، قانون را ویرایش کنید.", "fr": "Aucune planification. Modifiez la règle pour en ajouter une."}),
    ("state", collections.OrderedDict([
        ("active", {"en": "Active", "fa": "فعال", "fr": "Active"}),
        ("paused", {"en": "Paused", "fa": "موقتاً متوقف", "fr": "En pause"}),
        ("completed", {"en": "Completed", "fa": "کامل‌شده", "fr": "Terminée"}),
        ("cancelled", {"en": "Cancelled", "fa": "لغوشده", "fr": "Annulée"}),
    ])),
    ("pause", {"en": "Pause", "fa": "توقف موقت", "fr": "Pause"}),
    ("resume", {"en": "Resume", "fa": "ازسرگیری", "fr": "Reprendre"}),
    ("cancel", {"en": "Cancel schedule", "fa": "لغو زمان‌بندی", "fr": "Annuler la planification"}),
    ("cancelTitle", {"en": "Cancel schedule", "fa": "لغو زمان‌بندی", "fr": "Annuler la planification"}),
    ("cancelConfirm", {
        "en": "Cancel this schedule? Occurrence history is preserved; a cancelled schedule cannot resume.",
        "fa": "این زمان‌بندی لغو شود؟ تاریخچه وقوع‌ها حفظ می‌شود؛ زمان‌بندی لغوشده ازسرگیری نمی‌شود.",
        "fr": "Annuler cette planification ? L'historique est conservé ; une planification annulée ne peut plus reprendre.",
    }),
    ("occurrences", {"en": "Occurrences", "fa": "وقوع‌ها", "fr": "Occurrences"}),
    ("occurrenceHistory", {"en": "Occurrence history", "fa": "تاریخچه وقوع‌ها", "fr": "Historique des occurrences"}),
    ("noOccurrences", {"en": "No occurrences yet.", "fa": "هنوز وقوعی ثبت نشده است.", "fr": "Aucune occurrence pour le moment."}),
    ("occState", collections.OrderedDict([
        ("fired", {"en": "fired", "fa": "اجرا‌شده", "fr": "déclenchée"}),
        ("skipped", {"en": "skipped", "fa": "ردشده", "fr": "ignorée"}),
    ])),
    ("skip", collections.OrderedDict([
        ("missed_window", {"en": "missed (outside the catch-up window)", "fa": "ازدست‌رفته (خارج از پنجره جبران)", "fr": "manquée (hors fenêtre de rattrapage)"}),
        ("condition_not_matched", {"en": "condition not matched", "fa": "شرط منطبق نبود", "fr": "condition non remplie"}),
    ])),
    ("versionN", {"en": "v{{version}}", "fa": "نسخه {{version}}", "fr": "v{{version}}"}),
    ("onceAt", {"en": "One time at {{at}}", "fa": "یک‌بار در {{at}}", "fr": "Une fois le {{at}}"}),
    ("once", {"en": "One time", "fa": "یک‌بار", "fr": "Une fois"}),
    ("daily", {"en": "Every day at {{time}}", "fa": "هر روز در {{time}}", "fr": "Chaque jour à {{time}}"}),
    ("weekly", {"en": "On {{days}} at {{time}}", "fa": "روزهای {{days}} در {{time}}", "fr": "Le {{days}} à {{time}}"}),
    ("monthly", {"en": "On day {{day}} of the month at {{time}}", "fa": "روز {{day}} ماه در {{time}}", "fr": "Le jour {{day}} du mois à {{time}}"}),
    ("interval", {"en": "Every {{minutes}} minutes", "fa": "هر {{minutes}} دقیقه", "fr": "Toutes les {{minutes}} minutes"}),
    ("timezone", {"en": "Timezone: {{zone}}", "fa": "منطقه زمانی: {{zone}}", "fr": "Fuseau : {{zone}}"}),
    ("nextFire", {"en": "Next fire: {{time}}", "fa": "اجرای بعدی: {{time}}", "fr": "Prochain déclenchement : {{time}}"}),
    ("noNextFire", {"en": "No upcoming occurrence.", "fa": "وقوع آینده‌ای وجود ندارد.", "fr": "Aucune occurrence à venir."}),
    ("weekday", collections.OrderedDict([
        ("1", {"en": "Monday", "fa": "دوشنبه", "fr": "lundi"}),
        ("2", {"en": "Tuesday", "fa": "سه‌شنبه", "fr": "mardi"}),
        ("3", {"en": "Wednesday", "fa": "چهارشنبه", "fr": "mercredi"}),
        ("4", {"en": "Thursday", "fa": "پنج‌شنبه", "fr": "jeudi"}),
        ("5", {"en": "Friday", "fa": "جمعه", "fr": "vendredi"}),
        ("6", {"en": "Saturday", "fa": "شنبه", "fr": "samedi"}),
        ("7", {"en": "Sunday", "fa": "یک‌شنبه", "fr": "dimanche"}),
    ])),
    ("dashboardActive", {"en": "Scheduled", "fa": "زمان‌بندی‌شده", "fr": "Planifiées"}),
    ("dashboardDue", {"en": "{{count}} due now", "fa": "{{count}} سررسیده", "fr": "{{count}} en retard"}),
    ("dashboardNext", {"en": "Next: {{time}}", "fa": "بعدی: {{time}}", "fr": "Prochain : {{time}}"}),
])

for loc in ("en", "fa", "fr"):
    path = f"frontend/src/locales/{loc}/automations.json"
    data = json.load(open(path, encoding="utf-8"), object_pairs_hook=collections.OrderedDict)
    assert "schedule" not in data, loc

    def localize(values):
        if isinstance(values, dict) and set(values.keys()) == {"en", "fa", "fr"}:
            return values[loc]
        return collections.OrderedDict((k, localize(v)) for k, v in values.items())

    data["schedule"] = collections.OrderedDict(
        (key, localize(values)) for key, values in SCHEDULE.items()
    )
    json.dump(data, open(path, "w", encoding="utf-8", newline=""), ensure_ascii=False, indent=2)
    print(loc, "ok")
