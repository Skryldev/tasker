import json, collections

path = 'api/openapi.json'
spec = json.load(open(path, encoding='utf-8'), object_pairs_hook=collections.OrderedDict)

schemas = spec['components']['schemas']

schemas['AutomationOverview'] = collections.OrderedDict([
    ("type", "object"),
    ("required", ["window_hours", "rules", "executions", "window", "intents", "actions", "triggers", "series"]),
    ("properties", collections.OrderedDict([
        ("window_hours", {"type": "integer", "description": "Requested metrics window (1-720h)."}),
        ("rules", {"type": "object", "properties": {
            "active": {"type": "integer"}, "disabled": {"type": "integer"}}}),
        ("executions", {"type": "object", "properties": {
            "total": {"type": "integer"}, "matched": {"type": "integer"},
            "not_matched": {"type": "integer"}, "completed": {"type": "integer"},
            "failed": {"type": "integer"}, "planned": {"type": "integer"}}}),
        ("window", {"type": "object", "properties": {
            "total": {"type": "integer"}, "completed": {"type": "integer"},
            "failed": {"type": "integer"}}}),
        ("intents", {"type": "object", "description": "Outbox status counts (all time).",
            "additionalProperties": {"type": "integer"}}),
        ("oldest_pending_intent_age_ms", {"type": ["integer", "null"],
            "description": "Age of the oldest pending/retrying intent; null when the queue is clean."}),
        ("actions", {"type": "object", "additionalProperties": {"type": "integer"}}),
        ("triggers", {"type": "object", "additionalProperties": {"type": "integer"}}),
        ("series", {"type": "array", "items": {"type": "object", "properties": {
            "date": {"type": "string", "format": "date"},
            "total": {"type": "integer"}, "failed": {"type": "integer"}}}}),
    ])),
])

schemas['AutomationExecution'] = collections.OrderedDict([
    ("type", "object"),
    ("required", ["id", "rule_id", "rule_name", "rule_version", "trigger_type", "event_type",
                  "event_origin", "condition_result", "status", "created_at"]),
    ("properties", collections.OrderedDict([
        ("id", {"type": "string", "format": "uuid"}),
        ("rule_id", {"type": "string", "format": "uuid"}),
        ("rule_name", {"type": "string"}),
        ("rule_version", {"type": "integer", "minimum": 1}),
        ("trigger_type", {"type": "string"}),
        ("event_type", {"type": "string"}),
        ("event_origin", {"type": "string", "enum": ["user", "automation", "integration"]}),
        ("occurred_at", {"type": "integer"}),
        ("actor_id", {"type": ["string", "null"], "format": "uuid"}),
        ("condition_result", {"type": "string", "enum": ["matched", "not_matched"]}),
        ("status", {"type": "string", "enum": ["planned", "completed", "failed"]}),
        ("error_category", {"type": ["string", "null"]}),
        ("error_detail", {"type": ["string", "null"], "maxLength": 500}),
        ("created_at", {"type": "integer"}),
        ("completed_at", {"type": ["integer", "null"]}),
        ("duration_ms", {"type": ["integer", "null"],
            "description": "Derived from completed_at - created_at; not a persisted column."}),
    ])),
])

schemas['AutomationExecutionDetail'] = collections.OrderedDict([
    ("type", "object"),
    ("allOf", [{"$ref": "#/components/schemas/AutomationExecution"}]),
    ("description", "Execution detail with the action ledger, intent states, and a timeline built exclusively from persisted timestamps."),
    ("properties", collections.OrderedDict([
        ("event_id", {"type": "string", "format": "uuid"}),
        ("planned_actions", {"type": ["string", "null"]}),
        ("actions", {"type": "array", "items": {"type": "object", "properties": {
            "action_type": {"type": "string"}, "outcome": {"type": "string"},
            "outbox_status": {"type": "string"}, "detail": {"type": ["string", "null"]},
            "recorded_at": {"type": "integer"}}}}),
        ("intents", {"type": "array", "items": {"$ref": "#/components/schemas/AutomationIntent"}}),
        ("timeline", {"type": "array", "items": {"type": "object", "properties": {
            "at": {"type": "integer"}, "kind": {"type": "string"}}}}),
    ])),
])

schemas['AutomationIntent'] = collections.OrderedDict([
    ("type", "object"),
    ("description", "Outbox intent inspection view. The action payload is deliberately not exposed (it may carry notification/message content)."),
    ("required", ["id", "execution_id", "rule_id", "rule_name", "action_type", "status",
                  "attempts", "next_attempt_at", "created_at", "updated_at"]),
    ("properties", collections.OrderedDict([
        ("id", {"type": "string", "format": "uuid"}),
        ("execution_id", {"type": "string", "format": "uuid"}),
        ("rule_id", {"type": "string", "format": "uuid"}),
        ("rule_name", {"type": "string"}),
        ("action_type", {"type": "string", "enum": ["add_comment", "send_notification", "send_message"]}),
        ("status", {"type": "string", "enum": ["pending", "processing", "delivered", "retryable_failed", "dead_letter"]}),
        ("attempts", {"type": "integer"}),
        ("next_attempt_at", {"type": "integer"}),
        ("worker_id", {"type": ["string", "null"]}),
        ("claimed_at", {"type": ["integer", "null"]}),
        ("lease_expires_at", {"type": ["integer", "null"]}),
        ("last_error_category", {"type": ["string", "null"]}),
        ("last_error_detail", {"type": ["string", "null"], "maxLength": 500}),
        ("created_at", {"type": "integer"}),
        ("updated_at", {"type": "integer"}),
        ("completed_at", {"type": ["integer", "null"]}),
    ])),
])

schemas['AutomationIntentReplay'] = collections.OrderedDict([
    ("type", "object"),
    ("required", ["id", "status", "replayed_at", "prior_attempts"]),
    ("properties", collections.OrderedDict([
        ("id", {"type": "string", "format": "uuid"}),
        ("status", {"type": "string", "enum": ["pending"]}),
        ("replayed_at", {"type": "integer"}),
        ("prior_attempts", {"type": "integer"}),
        ("prior_error_category", {"type": ["string", "null"]}),
        ("prior_error_detail", {"type": ["string", "null"], "maxLength": 500}),
    ])),
])

def page(schema_ref):
    return collections.OrderedDict([
        ("type", "object"),
        ("required", ["items", "page", "page_size", "total"]),
        ("properties", collections.OrderedDict([
            ("items", {"type": "array", "items": {"$ref": f"#/components/schemas/{schema_ref}"}}),
            ("page", {"type": "integer"}),
            ("page_size", {"type": "integer"}),
            ("total", {"type": "integer"}),
        ])),
    ])

schemas['AutomationExecutionPage'] = page('AutomationExecution')
schemas['AutomationIntentPage'] = page('AutomationIntent')

base = '/teams/{team_id}/automation'

def resp(schema, desc):
    return {"description": desc, "content": {"application/json": {"schema": {"$ref": f"#/components/schemas/{schema}"}}}}

def err(desc):
    return {"description": desc, "content": {"application/problem+json": {"schema": {"$ref": "#/components/schemas/Problem"}}}}

spec['paths'][f'{base}/overview'] = collections.OrderedDict([
    ("get", collections.OrderedDict([
        ("tags", ["automation"]),
        ("summary", "Team automation operations overview (Manager+)"),
        ("operationId", "getAutomationOverview"),
        ("parameters", [
            {"$ref": "#/components/parameters/TeamId"},
            {"name": "window_hours", "in": "query", "schema": {"type": "integer", "minimum": 1, "maximum": 720, "default": 168}},
        ]),
        ("responses", collections.OrderedDict([
            ("200", resp("AutomationOverview", "Authoritative aggregation of executions, intents, and distributions.")),
            ("403", err("Member: operations reads require Manager and above.")),
            ("404", err("No team membership (outsider/guest).")),
        ])),
    ])),
])

exec_filters = [
    {"$ref": "#/components/parameters/TeamId"},
    {"$ref": "#/components/parameters/Page"},
    {"$ref": "#/components/parameters/PageSize"},
    {"name": "rule_id", "in": "query", "schema": {"type": "string", "format": "uuid"}},
    {"name": "trigger_type", "in": "query", "schema": {"type": "string"}},
    {"name": "status", "in": "query", "schema": {"type": "string", "enum": ["planned", "completed", "failed"]}},
    {"name": "condition_result", "in": "query", "schema": {"type": "string", "enum": ["matched", "not_matched"]}},
    {"name": "origin", "in": "query", "schema": {"type": "string", "enum": ["user", "automation", "integration"]}},
    {"name": "from_ms", "in": "query", "schema": {"type": "integer"}},
    {"name": "to_ms", "in": "query", "schema": {"type": "integer"}},
    {"name": "sort", "in": "query", "schema": {"type": "string", "enum": ["created_at:asc", "created_at:desc"], "default": "created_at:desc"}},
]
spec['paths'][f'{base}/executions'] = collections.OrderedDict([
    ("get", collections.OrderedDict([
        ("tags", ["automation"]),
        ("summary", "Team-wide execution explorer (Manager+)"),
        ("operationId", "listAutomationExecutions"),
        ("parameters", exec_filters),
        ("responses", collections.OrderedDict([
            ("200", resp("AutomationExecutionPage", "Paginated, stable-ordered executions.")),
            ("422", err("Invalid filter values.")),
            ("403", err("Member.")),
            ("404", err("No membership.")),
        ])),
    ])),
])
spec['paths'][f'{base}/executions/{{execution_id}}'] = collections.OrderedDict([
    ("get", collections.OrderedDict([
        ("tags", ["automation"]),
        ("summary", "Execution detail with timeline (Manager+)"),
        ("operationId", "getAutomationExecution"),
        ("parameters", [{"$ref": "#/components/parameters/TeamId"},
                        {"name": "execution_id", "in": "path", "required": True, "schema": {"type": "string", "format": "uuid"}}]),
        ("responses", collections.OrderedDict([
            ("200", resp("AutomationExecutionDetail", "Execution, action ledger, intent states, persisted-fact timeline.")),
            ("404", err("No membership or unknown execution.")),
        ])),
    ])),
])
spec['paths'][f'{base}/intents'] = collections.OrderedDict([
    ("get", collections.OrderedDict([
        ("tags", ["automation"]),
        ("summary", "Intent (outbox) inspection (Manager+)"),
        ("operationId", "listAutomationIntents"),
        ("parameters", [
            {"$ref": "#/components/parameters/TeamId"},
            {"$ref": "#/components/parameters/Page"},
            {"$ref": "#/components/parameters/PageSize"},
            {"name": "status", "in": "query", "schema": {"type": "string",
                "enum": ["pending", "processing", "delivered", "retryable_failed", "dead_letter"]}},
            {"name": "action_type", "in": "query", "schema": {"type": "string",
                "enum": ["add_comment", "send_notification", "send_message"]}},
            {"name": "dlq", "in": "query", "schema": {"type": "boolean"},
             "description": "true selects the dead-letter queue view."},
        ]),
        ("responses", collections.OrderedDict([
            ("200", resp("AutomationIntentPage", "Paginated intents; payloads redacted.")),
            ("403", err("Member.")),
            ("404", err("No membership.")),
        ])),
    ])),
])
spec['paths'][f'{base}/intents/{{intent_id}}/replay'] = collections.OrderedDict([
    ("post", collections.OrderedDict([
        ("tags", ["automation"]),
        ("summary", "Replay a dead-lettered intent (Owner/Admin, audited)"),
        ("operationId", "replayAutomationIntent"),
        ("description", "CAS-guarded: resets a dead-lettered intent to pending with a fresh retry budget. Prior failure history is preserved in the audit trail and the response."),
        ("parameters", [{"$ref": "#/components/parameters/TeamId"},
                        {"name": "intent_id", "in": "path", "required": True, "schema": {"type": "string", "format": "uuid"}}]),
        ("responses", collections.OrderedDict([
            ("200", resp("AutomationIntentReplay", "Intent requeued.")),
            ("403", err("Not Owner/Admin.")),
            ("404", err("No membership or unknown intent.")),
            ("409", err("The intent is no longer dead-lettered (converged replay).")),
        ])),
    ])),
])

json.dump(spec, open(path, 'w', encoding='utf-8', newline=''), indent=2, ensure_ascii=False)
print('openapi.json updated')
