"""Add the Increment-18 `dashboard.*` keys to the automations namespace in all
three locales (en/fa/fr) with identical key structure (parity-checked by
scripts/check-i18n.mjs)."""

import json, collections

OPS = collections.OrderedDict([
    ("title", {
        "en": "Automation operations",
        "fa": "عملیات خودکارسازی",
        "fr": "Opérations d'automatisation",
    }),
    ("subtitle", {
        "en": "Execution health, intent processing, and failure recovery.",
        "fa": "سلامت اجرا، پردازش نیت‌ها و بازیابی خطاها.",
        "fr": "Santé des exécutions, traitement des intentions et récupération des échecs.",
    }),
    ("tabOverview", {"en": "Overview", "fa": "نمای کلی", "fr": "Vue d'ensemble"}),
    ("tabExecutions", {"en": "Executions", "fa": "اجراها", "fr": "Exécutions"}),
    ("tabIntents", {"en": "Intents", "fa": "نیت‌ها", "fr": "Intentions"}),
    ("backToRules", {"en": "Back to automations", "fa": "بازگشت به خودکارسازی‌ها", "fr": "Retour aux automatisations"}),
    ("opsRestricted", {
        "en": "Automation operations can be viewed by team managers and above.",
        "fa": "مشاهده عملیات خودکارسازی برای سرپرستان تیم و بالاتر امکان‌پذیر است.",
        "fr": "Les opérations d'automatisation sont visibles par les responsables d'équipe et au-dessus.",
    }),
    ("windowLabel", {"en": "Window", "fa": "بازه زمانی", "fr": "Période"}),
    ("window24", {"en": "Last 24 hours", "fa": "۲۴ ساعت گذشته", "fr": "24 dernières heures"}),
    ("window168", {"en": "Last 7 days", "fa": "۷ روز گذشته", "fr": "7 derniers jours"}),
    ("window720", {"en": "Last 30 days", "fa": "۳۰ روز گذشته", "fr": "30 derniers jours"}),
    ("rulesActive", {"en": "Active rules", "fa": "قوانین فعال", "fr": "Règles actives"}),
    ("rulesDisabled", {"en": "{{count}} disabled", "fa": "{{count}} غیرفعال", "fr": "{{count}} désactivée(s)"}),
    ("executionsTotal", {"en": "Total executions", "fa": "مجموع اجراها", "fr": "Total des exécutions"}),
    ("executionsMatched", {"en": "{{count}} matched", "fa": "{{count}} منطبق", "fr": "{{count}} correspondante(s)"}),
    ("successRate", {"en": "Success rate", "fa": "نرخ موفقیت", "fr": "Taux de réussite"}),
    ("windowStats", {"en": "{{total}} in window, {{failed}} failed", "fa": "{{total}} در بازه، {{failed}} ناموفق", "fr": "{{total}} dans la période, {{failed}} échec(s)"}),
    ("noData", {"en": "No data yet", "fa": "هنوز داده‌ای نیست", "fr": "Aucune donnée"}),
    ("dlqCount", {"en": "Dead-lettered", "fa": "نامه‌های مرده", "fr": "Lettres mortes"}),
    ("pendingIntents", {"en": "{{count}} pending/retrying", "fa": "{{count}} در انتظار/تلاش مجدد", "fr": "{{count}} en attente/nouvelle tentative"}),
    ("seriesTitle", {"en": "Execution volume", "fa": "حجم اجرا", "fr": "Volume d'exécution"}),
    ("emptySeries", {"en": "No executions in this window.", "fa": "اجرایی در این بازه نیست.", "fr": "Aucune exécution dans cette période."}),
    ("triggerDistribution", {"en": "Trigger distribution", "fa": "توزیع محرک‌ها", "fr": "Répartition des déclencheurs"}),
    ("intentHealth", {"en": "Intent processing", "fa": "پردازش نیت‌ها", "fr": "Traitement des intentions"}),
    ("queueClean", {"en": "Queue is clean.", "fa": "صف خالی است.", "fr": "La file est vide."}),
    ("oldestPending", {"en": "Oldest pending: {{minutes}} min", "fa": "قدیمی‌ترین در انتظار: {{minutes}} دقیقه", "fr": "Plus ancienne en attente : {{minutes}} min"}),
    ("filterStatus", {"en": "Filter by status", "fa": "فیلتر وضعیت", "fr": "Filtrer par statut"}),
    ("filterResult", {"en": "Filter by result", "fa": "فیلتر نتیجه", "fr": "Filtrer par résultat"}),
    ("filterOrigin", {"en": "Filter by source", "fa": "فیلتر منبع", "fr": "Filtrer par source"}),
    ("filterAll", {"en": "All", "fa": "همه", "fr": "Tous"}),
    ("noExecutions", {"en": "No executions match these filters.", "fa": "اجرایی با این فیلترها یافت نشد.", "fr": "Aucune exécution ne correspond à ces filtres."}),
    ("noIntents", {"en": "No intents match these filters.", "fa": "نیتی با این فیلترها یافت نشد.", "fr": "Aucune intention ne correspond à ces filtres."}),
    ("dlqEmpty", {"en": "The dead-letter queue is empty.", "fa": "صف نامه‌های مرده خالی است.", "fr": "La file des lettres mortes est vide."}),
    ("dlqOnly", {"en": "Dead-letter queue only", "fa": "فقط نامه‌های مرده", "fr": "Lettres mortes uniquement"}),
    ("rule", {"en": "Rule", "fa": "قانون", "fr": "Règle"}),
    ("action", {"en": "Action", "fa": "کنش", "fr": "Action"}),
    ("attemptsShort", {"en": "Tries", "fa": "تلاش‌ها", "fr": "Tentatives"}),
    ("attempts", {"en": "{{count}} attempt(s)", "fa": "{{count}} تلاش", "fr": "{{count}} tentative(s)"}),
    ("lastError", {"en": "Last error", "fa": "آخرین خطا", "fr": "Dernière erreur"}),
    ("replay", {"en": "Replay", "fa": "اجرای مجدد", "fr": "Rejouer"}),
    ("replayTitle", {"en": "Replay dead-lettered intent", "fa": "اجرای مجدد نیت مرده", "fr": "Rejouer l'intention en échec"}),
    ("replayConfirm", {
        "en": "Requeue this intent for processing? It failed after {{attempts}} attempt(s); the failure history is preserved in the audit trail.",
        "fa": "این نیت برای پردازش دوباره در صف قرار گیرد؟ پس از {{attempts}} تلاش شکست خورده است؛ تاریخچه خطا در گزارش حسابرسی حفظ می‌شود.",
        "fr": "Remettre cette intention en file ? Elle a échoué après {{attempts}} tentative(s) ; l'historique est conservé dans la piste d'audit.",
    }),
    ("replayAdminOnly", {
        "en": "Dead-letter replay requires Owner or Admin.",
        "fa": "اجرای مجدد نامه‌های مرده نیازمند مالک یا مدیر است.",
        "fr": "Le rejouement des lettres mortes requiert Propriétaire ou Admin.",
    }),
    ("execVersion", {"en": "Rule version v{{version}}", "fa": "نسخه قانون نسخهٔ {{version}}", "fr": "Version de règle v{{version}}"}),
    ("stillRunning", {"en": "Still running", "fa": "هنوز در جریان", "fr": "Encore en cours"}),
    ("duration", {"en": "Duration {{ms}} ms", "fa": "مدت {{ms}} میلی‌ثانیه", "fr": "Durée {{ms}} ms"}),
    ("timeline", {"en": "Timeline", "fa": "خط زمانی", "fr": "Chronologie"}),
    ("timelineKinds", collections.OrderedDict([
        ("event_recorded", {"en": "Event recorded", "fa": "رویداد ثبت شد", "fr": "Événement enregistré"}),
        ("execution_created", {"en": "Execution created", "fa": "اجرا ایجاد شد", "fr": "Exécution créée"}),
        ("action_recorded", {"en": "Action outcome recorded", "fa": "نتیجه کنش ثبت شد", "fr": "Résultat d'action enregistré"}),
        ("intent_settled", {"en": "Intent settled", "fa": "نیت تسویه شد", "fr": "Intention réglée"}),
        ("occurrence_fired", {"en": "Schedule fired", "fa": "زمان‌بندی اجرا شد", "fr": "Planification déclenchée"}),
    ])),
    ("actionsLedger", {"en": "Action outcomes", "fa": "نتایج کنش‌ها", "fr": "Résultats des actions"}),
    ("outcome", collections.OrderedDict([
        ("completed", {"en": "completed", "fa": "کامل‌شده", "fr": "terminée"}),
        ("skipped", {"en": "skipped", "fa": "ردشده", "fr": "ignorée"}),
    ])),
    ("intents", {"en": "Intents", "fa": "نیت‌ها", "fr": "Intentions"}),
    ("intentStatus", collections.OrderedDict([
        ("pending", {"en": "Pending", "fa": "در انتظار", "fr": "En attente"}),
        ("processing", {"en": "Processing", "fa": "در حال پردازش", "fr": "En traitement"}),
        ("delivered", {"en": "Delivered", "fa": "تحویل‌شده", "fr": "Livrée"}),
        ("retryable_failed", {"en": "Retrying", "fa": "تلاش مجدد", "fr": "Nouvelle tentative"}),
        ("dead_letter", {"en": "Dead-lettered", "fa": "نامه مرده", "fr": "Lettre morte"}),
    ])),
    ("execStatus", collections.OrderedDict([
        ("planned", {"en": "Planned", "fa": "برنامه‌ریزی‌شده", "fr": "Planifiée"}),
        ("completed", {"en": "Completed", "fa": "کامل‌شده", "fr": "Terminée"}),
        ("failed", {"en": "Failed", "fa": "ناموفق", "fr": "Échouée"}),
    ])),
])

for loc in ("en", "fa", "fr"):
    path = f"frontend/src/locales/{loc}/automations.json"
    data = json.load(open(path, encoding="utf-8"), object_pairs_hook=collections.OrderedDict)
    assert "dashboard" not in data, loc
    def localize(values):
        if isinstance(values, dict) and set(values.keys()) == {"en", "fa", "fr"}:
            return values[loc]
        return collections.OrderedDict((k, localize(v)) for k, v in values.items())

    data["dashboard"] = collections.OrderedDict(
        (key, localize(values)) for key, values in OPS.items()
    )
    json.dump(data, open(path, "w", encoding="utf-8", newline=""), ensure_ascii=False, indent=2)
    print(loc, "ok")
