"""Add the Increment-20 scheduler contract to openapi.json + openapi.yaml."""

import json, collections

JSON_PATH = "api/openapi.json"
YAML_PATH = "api/openapi.yaml"

spec = json.load(open(JSON_PATH, encoding="utf-8"), object_pairs_hook=collections.OrderedDict)
schemas = spec["components"]["schemas"]

schemas["AutomationScheduleDefinition"] = collections.OrderedDict([
    ("type", "object"),
    ("required", ["kind"]),
    ("description", "Recurrence definition. Kinds: once {at: RFC3339}; daily {time: HH:MM}; "
                    "weekly {time, weekdays: ISO 1-7}; monthly {time, day_of_month: 1-31 "
                    "(month-end clamped)}; interval {every_minutes: 1-10080, start_at?}. "
                    "Cron expressions are not supported (documented limitation)."),
    ("properties", collections.OrderedDict([
        ("kind", {"type": "string", "enum": ["once", "daily", "weekly", "monthly", "interval"]}),
        ("time", {"type": "string"}),
        ("weekdays", {"type": "array", "items": {"type": "integer", "minimum": 1, "maximum": 7}}),
        ("day_of_month", {"type": "integer", "minimum": 1, "maximum": 31}),
        ("at", {"type": "string", "format": "date-time"}),
        ("every_minutes", {"type": "integer", "minimum": 1, "maximum": 10080}),
        ("start_at", {"type": "string", "format": "date-time"}),
    ])),
])

schemas["AutomationSchedule"] = collections.OrderedDict([
    ("type", "object"),
    ("required", ["id", "rule_id", "team_id", "definition", "timezone", "state",
                  "created_at", "updated_at"]),
    ("properties", collections.OrderedDict([
        ("id", {"type": "string", "format": "uuid"}),
        ("rule_id", {"type": "string", "format": "uuid"}),
        ("team_id", {"type": "string", "format": "uuid"}),
        ("definition", {"$ref": "#/components/schemas/AutomationScheduleDefinition"}),
        ("timezone", {"type": "string", "description": "IANA timezone identifier."}),
        ("state", {"type": "string", "enum": ["active", "paused", "completed", "cancelled"]}),
        ("next_due_at", {"type": ["integer", "null"]}),
        ("next_due_in_ms", {"type": ["integer", "null"],
            "description": "Derived: next_due_at - now."}),
        ("last_fired_at", {"type": ["integer", "null"]}),
        ("created_by", {"type": "string", "format": "uuid"}),
        ("created_at", {"type": "integer"}),
        ("updated_at", {"type": "integer"}),
    ])),
])

schemas["AutomationSchedulePut"] = collections.OrderedDict([
    ("type", "object"),
    ("required", ["kind", "timezone"]),
    ("properties", collections.OrderedDict([
        ("kind", {"type": "string", "enum": ["once", "daily", "weekly", "monthly", "interval"]}),
        ("time", {"type": "string"}),
        ("weekdays", {"type": "array", "items": {"type": "integer", "minimum": 1, "maximum": 7}}),
        ("day_of_month", {"type": "integer", "minimum": 1, "maximum": 31}),
        ("at", {"type": "string", "format": "date-time"}),
        ("every_minutes", {"type": "integer", "minimum": 1, "maximum": 10080}),
        ("start_at", {"type": "string", "format": "date-time"}),
        ("timezone", {"type": "string", "description": "IANA timezone identifier."}),
    ])),
])

schemas["AutomationScheduleOccurrence"] = collections.OrderedDict([
    ("type", "object"),
    ("required", ["id", "scheduled_at", "state", "rule_version", "materialized_at"]),
    ("properties", collections.OrderedDict([
        ("id", {"type": "string", "format": "uuid"}),
        ("scheduled_at", {"type": "integer"}),
        ("state", {"type": "string", "enum": ["fired", "skipped"]}),
        ("skip_reason", {"type": ["string", "null"],
            "description": "missed_window | condition_not_matched"}),
        ("rule_version", {"type": "integer", "minimum": 1,
            "description": "The exact immutable version the occurrence executed."}),
        ("execution_id", {"type": ["string", "null"], "format": "uuid"}),
        ("materialized_at", {"type": "integer"}),
        ("fired_at", {"type": ["integer", "null"]}),
    ])),
])

schemas["AutomationScheduleOccurrencePage"] = collections.OrderedDict([
    ("type", "object"),
    ("required", ["items", "page", "page_size", "total"]),
    ("properties", collections.OrderedDict([
        ("items", {"type": "array",
            "items": {"$ref": "#/components/schemas/AutomationScheduleOccurrence"}}),
        ("page", {"type": "integer"}),
        ("page_size", {"type": "integer"}),
        ("total", {"type": "integer"}),
    ])),
])

# Overview gains the scheduler section.
ov = schemas["AutomationOverview"]["properties"]
ov["scheduler"] = collections.OrderedDict([
    ("type", "object"),
    ("properties", collections.OrderedDict([
        ("active", {"type": "integer"}),
        ("paused", {"type": "integer"}),
        ("due_now", {"type": "integer"}),
        ("next_fire_at", {"type": ["integer", "null"]}),
    ])),
])

# Trigger enums gain `schedule`.
full_triggers = ["task_status_changed", "task_priority_changed", "task_assigned",
                 "git_push", "git_pull_request_opened", "git_pull_request_merged",
                 "git_pull_request_closed", "git_branch_created", "git_branch_deleted",
                 "git_release_published", "schedule"]
for name in ["Rule", "RuleUpsert", "RuleUpdate", "RuleVersion"]:
    schemas[name]["properties"]["trigger_type"]["enum"] = full_triggers
re_ = schemas["RuleExecution"]["properties"]
re_["event_type"]["enum"] = full_triggers
re_["trigger_type"]["enum"] = full_triggers


def resp(schema, desc):
    return {"description": desc,
            "content": {"application/json": {"schema": {"$ref": f"#/components/schemas/{schema}"}}}}


def err(desc):
    return {"description": desc,
            "content": {"application/problem+json": {"schema": {"$ref": "#/components/schemas/Problem"}}}}


paths = spec["paths"]
paths["/rules/{rule_id}/schedule"] = collections.OrderedDict([
    ("get", collections.OrderedDict([
        ("tags", ["automation"]),
        ("summary", "Get the rule's schedule (Manager+)"),
        ("operationId", "getAutomationSchedule"),
        ("parameters", [{"name": "rule_id", "in": "path", "required": True,
                         "schema": {"type": "string", "format": "uuid"}}]),
        ("responses", collections.OrderedDict([
            ("200", resp("AutomationSchedule", "The schedule.")),
            ("404", err("No membership or no schedule.")),
        ])),
    ])),
    ("put", collections.OrderedDict([
        ("tags", ["automation"]),
        ("summary", "Create or replace the rule's schedule (Owner/Admin)"),
        ("operationId", "putAutomationSchedule"),
        ("requestBody", {"required": True, "content": {"application/json": {
            "schema": {"$ref": "#/components/schemas/AutomationSchedulePut"}}}}),
        ("responses", collections.OrderedDict([
            ("200", resp("AutomationSchedule", "Schedule stored; next occurrence computed.")),
            ("403", err("Member.")),
            ("404", err("No membership or unknown rule.")),
            ("409", err("Archived rule.")),
            ("422", err("Invalid definition or unknown timezone.")),
        ])),
    ])),
    ("delete", collections.OrderedDict([
        ("tags", ["automation"]),
        ("summary", "Cancel the rule's schedule (Owner/Admin)"),
        ("operationId", "cancelAutomationSchedule"),
        ("parameters", [{"name": "rule_id", "in": "path", "required": True,
                         "schema": {"type": "string", "format": "uuid"}}]),
        ("responses", collections.OrderedDict([
            ("200", resp("AutomationSchedule", "Cancelled; occurrences history preserved.")),
            ("403", err("Member.")),
            ("404", err("No membership or no active schedule.")),
        ])),
    ])),
])
paths["/rules/{rule_id}/schedule/pause"] = collections.OrderedDict([
    ("post", collections.OrderedDict([
        ("tags", ["automation"]),
        ("summary", "Pause the schedule (Owner/Admin)"),
        ("operationId", "pauseAutomationSchedule"),
        ("parameters", [{"name": "rule_id", "in": "path", "required": True,
                         "schema": {"type": "string", "format": "uuid"}}]),
        ("responses", collections.OrderedDict([
            ("200", resp("AutomationSchedule", "Paused.")),
            ("403", err("Member.")),
            ("404", err("No membership or no pausable schedule.")),
        ])),
    ])),
])
paths["/rules/{rule_id}/schedule/resume"] = collections.OrderedDict([
    ("post", collections.OrderedDict([
        ("tags", ["automation"]),
        ("summary", "Resume the schedule (Owner/Admin)"),
        ("operationId", "resumeAutomationSchedule"),
        ("parameters", [{"name": "rule_id", "in": "path", "required": True,
                         "schema": {"type": "string", "format": "uuid"}}]),
        ("responses", collections.OrderedDict([
            ("200", resp("AutomationSchedule", "Resumed.")),
            ("403", err("Member.")),
            ("404", err("No membership or no pausable schedule.")),
        ])),
    ])),
])
paths["/rules/{rule_id}/schedule/occurrences"] = collections.OrderedDict([
    ("get", collections.OrderedDict([
        ("tags", ["automation"]),
        ("summary", "Occurrence history for the rule's schedule (Manager+)"),
        ("operationId", "listAutomationScheduleOccurrences"),
        ("parameters", [
            {"name": "rule_id", "in": "path", "required": True,
             "schema": {"type": "string", "format": "uuid"}},
            {"$ref": "#/components/parameters/Page"},
            {"$ref": "#/components/parameters/PageSize"},
        ]),
        ("responses", collections.OrderedDict([
            ("200", resp("AutomationScheduleOccurrencePage",
                         "Immutable per-occurrence history (fired/skipped).")),
            ("403", err("Member.")),
            ("404", err("No membership.")),
        ])),
    ])),
])

json.dump(spec, open(JSON_PATH, "w", encoding="utf-8", newline=""), indent=2, ensure_ascii=False)
print("openapi.json updated")

# ---------- YAML mirror ----------
lines = open(YAML_PATH, encoding="utf-8").read().split("\n")


def scalar(v):
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return str(v)
    if v is None:
        return "null"
    return json.dumps(v, ensure_ascii=False)


def emit(value, indent):
    pad = "  " * indent
    out = []
    if isinstance(value, dict):
        for k, v in value.items():
            if isinstance(v, (dict, list)):
                out.append(f"{pad}{k}:")
                out.extend(emit(v, indent + 1))
            else:
                out.append(f"{pad}{k}: {scalar(v)}")
    elif isinstance(value, list):
        for item in value:
            if isinstance(item, dict) and item:
                first = True
                for k, v in item.items():
                    prefix = f"{pad}- " if first else f"{pad}  "
                    first = False
                    if isinstance(v, (dict, list)):
                        out.append(f"{prefix}{k}:")
                        out.extend(emit(v, indent + 2))
                    else:
                        out.append(f"{prefix}{k}: {scalar(v)}")
            else:
                out.append(f"{pad}- {scalar(item)}")
    return out


schemas_yaml = [
    ("AutomationScheduleDefinition", {
        "type": "object",
        "required": ["kind"],
        "description": "Recurrence definition. Kinds: once {at: RFC3339}; daily {time: HH:MM}; "
                       "weekly {time, weekdays: ISO 1-7}; monthly {time, day_of_month: 1-31 "
                       "(month-end clamped)}; interval {every_minutes: 1-10080, start_at?}. "
                       "Cron expressions are not supported (documented limitation).",
        "properties": {
            "kind": {"type": "string", "enum": ["once", "daily", "weekly", "monthly", "interval"]},
            "time": {"type": "string"},
            "weekdays": {"type": "array", "items": {"type": "integer", "minimum": 1, "maximum": 7}},
            "day_of_month": {"type": "integer", "minimum": 1, "maximum": 31},
            "at": {"type": "string", "format": "date-time"},
            "every_minutes": {"type": "integer", "minimum": 1, "maximum": 10080},
            "start_at": {"type": "string", "format": "date-time"},
        },
    }),
    ("AutomationSchedule", {
        "type": "object",
        "required": ["id", "rule_id", "team_id", "definition", "timezone", "state",
                     "created_at", "updated_at"],
        "properties": {
            "id": {"type": "string", "format": "uuid"},
            "rule_id": {"type": "string", "format": "uuid"},
            "team_id": {"type": "string", "format": "uuid"},
            "definition": {"$ref": "#/components/schemas/AutomationScheduleDefinition"},
            "timezone": {"type": "string", "description": "IANA timezone identifier."},
            "state": {"type": "string", "enum": ["active", "paused", "completed", "cancelled"]},
            "next_due_at": {"type": ["integer", "null"]},
            "next_due_in_ms": {"type": ["integer", "null"], "description": "Derived: next_due_at - now."},
            "last_fired_at": {"type": ["integer", "null"]},
            "created_by": {"type": "string", "format": "uuid"},
            "created_at": {"type": "integer"},
            "updated_at": {"type": "integer"},
        },
    }),
    ("AutomationSchedulePut", {
        "type": "object",
        "required": ["kind", "timezone"],
        "properties": {
            "kind": {"type": "string", "enum": ["once", "daily", "weekly", "monthly", "interval"]},
            "time": {"type": "string"},
            "weekdays": {"type": "array", "items": {"type": "integer", "minimum": 1, "maximum": 7}},
            "day_of_month": {"type": "integer", "minimum": 1, "maximum": 31},
            "at": {"type": "string", "format": "date-time"},
            "every_minutes": {"type": "integer", "minimum": 1, "maximum": 10080},
            "start_at": {"type": "string", "format": "date-time"},
            "timezone": {"type": "string", "description": "IANA timezone identifier."},
        },
    }),
    ("AutomationScheduleOccurrence", {
        "type": "object",
        "required": ["id", "scheduled_at", "state", "rule_version", "materialized_at"],
        "properties": {
            "id": {"type": "string", "format": "uuid"},
            "scheduled_at": {"type": "integer"},
            "state": {"type": "string", "enum": ["fired", "skipped"]},
            "skip_reason": {"type": ["string", "null"],
                "description": "missed_window | condition_not_matched"},
            "rule_version": {"type": "integer", "minimum": 1,
                "description": "The exact immutable version the occurrence executed."},
            "execution_id": {"type": ["string", "null"], "format": "uuid"},
            "materialized_at": {"type": "integer"},
            "fired_at": {"type": ["integer", "null"]},
        },
    }),
    ("AutomationScheduleOccurrencePage", {
        "type": "object",
        "required": ["items", "page", "page_size", "total"],
        "properties": {
            "items": {"type": "array",
                "items": {"$ref": "#/components/schemas/AutomationScheduleOccurrence"}},
            "page": {"type": "integer"},
            "page_size": {"type": "integer"},
            "total": {"type": "integer"},
        },
    }),
]

paths_yaml = [
    ("/rules/{rule_id}/schedule", {
        "get": {
            "tags": ["automation"],
            "summary": "Get the rule's schedule (Manager+)",
            "operationId": "getAutomationSchedule",
            "parameters": [{"name": "rule_id", "in": "path", "required": True,
                            "schema": {"type": "string", "format": "uuid"}}],
            "responses": {
                "200": resp("AutomationSchedule", "The schedule."),
                "404": err("No membership or no schedule."),
            },
        },
        "put": {
            "tags": ["automation"],
            "summary": "Create or replace the rule's schedule (Owner/Admin)",
            "operationId": "putAutomationSchedule",
            "requestBody": {"required": True, "content": {"application/json": {
                "schema": {"$ref": "#/components/schemas/AutomationSchedulePut"}}}},
            "responses": {
                "200": resp("AutomationSchedule", "Schedule stored; next occurrence computed."),
                "403": err("Member."),
                "404": err("No membership or unknown rule."),
                "409": err("Archived rule."),
                "422": err("Invalid definition or unknown timezone."),
            },
        },
        "delete": {
            "tags": ["automation"],
            "summary": "Cancel the rule's schedule (Owner/Admin)",
            "operationId": "cancelAutomationSchedule",
            "parameters": [{"name": "rule_id", "in": "path", "required": True,
                            "schema": {"type": "string", "format": "uuid"}}],
            "responses": {
                "200": resp("AutomationSchedule", "Cancelled; occurrences history preserved."),
                "403": err("Member."),
                "404": err("No membership or no active schedule."),
            },
        },
    }),
    ("/rules/{rule_id}/schedule/pause", {"post": {
        "tags": ["automation"],
        "summary": "Pause the schedule (Owner/Admin)",
        "operationId": "pauseAutomationSchedule",
        "parameters": [{"name": "rule_id", "in": "path", "required": True,
                        "schema": {"type": "string", "format": "uuid"}}],
        "responses": {
            "200": resp("AutomationSchedule", "Paused."),
            "403": err("Member."),
            "404": err("No membership or no pausable schedule."),
        },
    }}),
    ("/rules/{rule_id}/schedule/resume", {"post": {
        "tags": ["automation"],
        "summary": "Resume the schedule (Owner/Admin)",
        "operationId": "resumeAutomationSchedule",
        "parameters": [{"name": "rule_id", "in": "path", "required": True,
                        "schema": {"type": "string", "format": "uuid"}}],
        "responses": {
            "200": resp("AutomationSchedule", "Resumed."),
            "403": err("Member."),
            "404": err("No membership or no pausable schedule."),
        },
    }}),
    ("/rules/{rule_id}/schedule/occurrences", {"get": {
        "tags": ["automation"],
        "summary": "Occurrence history for the rule's schedule (Manager+)",
        "operationId": "listAutomationScheduleOccurrences",
        "parameters": [
            {"name": "rule_id", "in": "path", "required": True,
             "schema": {"type": "string", "format": "uuid"}},
            {"$ref": "#/components/parameters/Page"},
            {"$ref": "#/components/parameters/PageSize"},
        ],
        "responses": {
            "200": resp("AutomationScheduleOccurrencePage",
                        "Immutable per-occurrence history (fired/skipped)."),
            "403": err("Member."),
            "404": err("No membership."),
        },
    }}),
]

comp_idx = next(i for i, l in enumerate(lines) if l == "components:")
path_lines = []
for route, ops in paths_yaml:
    path_lines.append(f"  {route}:")
    path_lines.extend(emit(ops, 2))
lines[comp_idx:comp_idx] = path_lines

schema_lines = []
for name, schema in schemas_yaml:
    schema_lines.append(f"    {name}:")
    schema_lines.extend(emit(schema, 3))
while lines and lines[-1] == "":
    lines.pop()
lines.extend(schema_lines)

open(YAML_PATH, "w", encoding="utf-8", newline="\n").write("\n".join(lines))
print("openapi.yaml updated")
