"""Add Increment-19 dry-run i18n keys to the automations namespace (en/fa/fr)."""

import json, collections

DRY_RUN = collections.OrderedDict([
    ("open", {"en": "Test run", "fa": "اجرای آزمایشی", "fr": "Exécution test"}),
    ("title", {"en": "Test run", "fa": "اجرای آزمایشی", "fr": "Exécution test"}),
    ("mode", {"en": "Mode", "fa": "حالت", "fr": "Mode"}),
    ("modeValidate", {"en": "Validate only", "fa": "فقط اعتبارسنجی", "fr": "Validation seule"}),
    ("modeSimulate", {"en": "Full simulation", "fa": "شبیه‌سازی کامل", "fr": "Simulation complète"}),
    ("sampleTitle", {"en": "Sample event fields", "fa": "فیلدهای رویداد نمونه", "fr": "Champs de l'événement d'exemple"}),
    ("samplePlaceholder", {"en": "Leave empty for absent", "fa": "برای غیبت، خالی بگذارید", "fr": "Laisser vide si absent"}),
    ("sampleHint", {
        "en": "Empty fields are treated as absent by the evaluation; required task fields default explicitly.",
        "fa": "فیلدهای خالی در ارزیابی غایب در نظر گرفته می‌شوند؛ فیلدهای الزامی وظیفه به‌طور شفاف مقدار پیش‌فرض می‌گیرند.",
        "fr": "Les champs vides sont traités comme absents ; les champs de tâche requis prennent une valeur par défaut explicite.",
    }),
    ("run", {"en": "Run test", "fa": "اجرای آزمون", "fr": "Lancer le test"}),
    ("running", {"en": "Running…", "fa": "در حال اجرا…", "fr": "Exécution…"}),
    ("invalid", {"en": "The definition has validation errors", "fa": "تعریف دارای خطای اعتبارسنجی است", "fr": "La définition comporte des erreurs de validation"}),
    ("validDefinition", {"en": "Definition is valid", "fa": "تعریف معتبر است", "fr": "La définition est valide"}),
    ("matched", {"en": "The rule would match", "fa": "قانون منطبق می‌شد", "fr": "La règle correspondrait"}),
    ("notMatched", {"en": "The rule would not match", "fa": "قانون منطبق نمی‌شد", "fr": "La règle ne correspondrait pas"}),
    ("plannedActions", {"en": "Planned actions (order preserved)", "fa": "کنش‌های برنامه‌ریزی‌شده (با همان ترتیب)", "fr": "Actions planifiées (ordre conservé)"}),
    ("plannedOnly", {"en": "planned — not executed", "fa": "برنامه‌ریزی‌شده — اجرا نشده", "fr": "planifiée — non exécutée"}),
    ("isolationNote", {
        "en": "Test run is strictly side-effect-free: no tasks, notifications, comments, or executions are created.",
        "fa": "اجرای آزمایشی کاملاً بدون اثر جانبی است: هیچ وظیفه، اعلان، دیدگاه یا اجرایی ایجاد نمی‌شود.",
        "fr": "L'exécution test est strictement sans effet de bord : aucune tâche, notification, commentaire ou exécution n'est créée.",
    }),
    ("traceKinds", collections.OrderedDict([
        ("all", {"en": "ALL", "fa": "همه", "fr": "TOUTES"}),
        ("any", {"en": "ANY", "fa": "هرکدام", "fr": "AU MOINS UNE"}),
        ("not", {"en": "NOT", "fa": "نقیض", "fr": "NON"}),
        ("compare", {"en": "Compare", "fa": "مقایسه", "fr": "Comparaison"}),
    ])),
    ("true", {"en": "matched", "fa": "منطبق", "fr": "correspond"}),
    ("false", {"en": "missed", "fa": "نامطبق", "fr": "raté"}),
])

for loc in ("en", "fa", "fr"):
    path = f"frontend/src/locales/{loc}/automations.json"
    data = json.load(open(path, encoding="utf-8"), object_pairs_hook=collections.OrderedDict)
    assert "dryRun" not in data, loc
    data["dryRun"] = collections.OrderedDict(
        (key, values[loc] if not isinstance(values, collections.OrderedDict) or set(values.keys()) == {"en", "fa", "fr"} else None)
        for key, values in DRY_RUN.items()
    )
    # nested groups
    for key, values in DRY_RUN.items():
        if isinstance(values, collections.OrderedDict) and set(values.keys()) != {"en", "fa", "fr"}:
            data["dryRun"][key] = collections.OrderedDict((k, v[loc]) for k, v in values.items())
    json.dump(data, open(path, "w", encoding="utf-8", newline=""), ensure_ascii=False, indent=2)
    print(loc, "ok")
