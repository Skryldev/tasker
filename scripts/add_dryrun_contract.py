"""Add the Increment-19 dry-run contract to openapi.json + openapi.yaml."""

import json, collections

JSON_PATH = "api/openapi.json"
YAML_PATH = "api/openapi.yaml"

# ---------- JSON ----------
spec = json.load(open(JSON_PATH, encoding="utf-8"), object_pairs_hook=collections.OrderedDict)
schemas = spec["components"]["schemas"]

schemas["DryRunRequest"] = collections.OrderedDict([
    ("type", "object"),
    ("required", ["trigger_type", "condition", "actions"]),
    ("description", "Draft dry-run request (saved rules use the rule-scoped endpoint)."),
    ("properties", collections.OrderedDict([
        ("trigger_type", {"type": "string"}),
        ("condition", {"type": "object"}),
        ("actions", {"type": "array", "items": {"type": "object"}}),
        ("mode", {"type": "string", "enum": ["validate", "simulate"], "default": "validate"}),
        ("sample", {"type": "object", "properties": {
            "fields": {"type": "object",
                "description": "Map of closed-registry condition fields to string|null sample values.",
                "additionalProperties": {"type": ["string", "null"]}}}}),
    ])),
])

schemas["DryRunSavedRequest"] = collections.OrderedDict([
    ("type", "object"),
    ("properties", collections.OrderedDict([
        ("version", {"type": "integer", "minimum": 1,
            "description": "Immutable version to simulate; defaults to the current version."}),
        ("mode", {"type": "string", "enum": ["validate", "simulate"], "default": "validate"}),
        ("sample", {"type": "object", "properties": {
            "fields": {"type": "object", "additionalProperties": {"type": ["string", "null"]}}}}),
    ])),
])

schemas["DryRunResult"] = collections.OrderedDict([
    ("type", "object"),
    ("required", ["mode", "trigger_type", "valid", "matched", "planned_actions",
                  "warnings", "executed", "simulated_at"]),
    ("description", "Simulation result. `executed` is always false: a dry run never "
                    "creates executions, intents, notifications, comments, or any other "
                    "production side effect."),
    ("properties", collections.OrderedDict([
        ("mode", {"type": "string", "enum": ["validate", "simulate"]}),
        ("trigger_type", {"type": "string"}),
        ("rule_version", {"type": ["integer", "null"], "minimum": 1}),
        ("valid", {"type": "boolean"}),
        ("errors", {"type": "array", "items": {"type": "object", "properties": {
            "field": {"type": "string"}, "message": {"type": "string"}}}}),
        ("matched", {"type": ["boolean", "null"],
            "description": "null in validate mode."}),
        ("trace", {"type": ["object", "null"],
            "description": "Per-node evaluation trace mirroring the condition tree "
                           "(kind: all/any/not/compare with result and resolved context)."}),
        ("planned_actions", {"type": "array", "items": {"type": "object", "properties": {
            "index": {"type": "integer"}, "action_type": {"type": "string"},
            "valid": {"type": "boolean"}, "detail": {"type": ["string", "null"]}}}}),
        ("warnings", {"type": "array", "items": {"type": "string"}}),
        ("executed", {"type": "boolean", "enum": [False]}),
        ("simulated_at", {"type": "integer"}),
    ])),
])


def resp(schema, desc):
    return {"description": desc,
            "content": {"application/json": {"schema": {"$ref": f"#/components/schemas/{schema}"}}}}


def err(desc):
    return {"description": desc,
            "content": {"application/problem+json": {"schema": {"$ref": "#/components/schemas/Problem"}}}}


spec["paths"]["/teams/{team_id}/rules/dry-run"] = collections.OrderedDict([
    ("post", collections.OrderedDict([
        ("tags", ["automation"]),
        ("summary", "Dry-run a draft rule definition (Owner/Admin)"),
        ("operationId", "dryRunDraftRule"),
        ("description", "Validates and (in simulate mode) evaluates a draft definition "
                        "against a typed sample. Strictly side-effect-free."),
        ("parameters", [{"$ref": "#/components/parameters/TeamId"}]),
        ("requestBody", {"required": True, "content": {"application/json": {
            "schema": {"$ref": "#/components/schemas/DryRunRequest"}}}}),
        ("responses", collections.OrderedDict([
            ("200", resp("DryRunResult", "Validation findings and/or simulation result.")),
            ("403", err("Member (requires ManageRules).")),
            ("404", err("No team membership.")),
            ("422", err("Request-shape errors (unknown mode, invalid sample).")),
        ])),
    ])),
])

spec["paths"]["/rules/{rule_id}/dry-run"] = collections.OrderedDict([
    ("post", collections.OrderedDict([
        ("tags", ["automation"]),
        ("summary", "Dry-run a stored rule version (Owner/Admin)"),
        ("operationId", "dryRunSavedRule"),
        ("parameters", [{"name": "rule_id", "in": "path", "required": True,
                         "schema": {"type": "string", "format": "uuid"}}]),
        ("requestBody", {"required": True, "content": {"application/json": {
            "schema": {"$ref": "#/components/schemas/DryRunSavedRequest"}}}}),
        ("responses", collections.OrderedDict([
            ("200", resp("DryRunResult", "Validation findings and/or simulation result.")),
            ("403", err("Member (requires ManageRules).")),
            ("404", err("No membership or unknown rule/version.")),
            ("422", err("Request-shape errors.")),
        ])),
    ])),
])

json.dump(spec, open(JSON_PATH, "w", encoding="utf-8", newline=""), indent=2, ensure_ascii=False)
print("openapi.json updated")

# ---------- YAML (hand-mirror at the same anchors used by the ops script) ----------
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
    ("DryRunRequest", {
        "type": "object",
        "required": ["trigger_type", "condition", "actions"],
        "description": "Draft dry-run request (saved rules use the rule-scoped endpoint).",
        "properties": {
            "trigger_type": {"type": "string"},
            "condition": {"type": "object"},
            "actions": {"type": "array", "items": {"type": "object"}},
            "mode": {"type": "string", "enum": ["validate", "simulate"], "default": "validate"},
            "sample": {"type": "object", "properties": {
                "fields": {"type": "object",
                    "description": "Map of closed-registry condition fields to string|null sample values.",
                    "additionalProperties": {"type": ["string", "null"]}}}},
        },
    }),
    ("DryRunSavedRequest", {
        "type": "object",
        "properties": {
            "version": {"type": "integer", "minimum": 1,
                "description": "Immutable version to simulate; defaults to the current version."},
            "mode": {"type": "string", "enum": ["validate", "simulate"], "default": "validate"},
            "sample": {"type": "object", "properties": {
                "fields": {"type": "object", "additionalProperties": {"type": ["string", "null"]}}}},
        },
    }),
    ("DryRunResult", {
        "type": "object",
        "required": ["mode", "trigger_type", "valid", "matched", "planned_actions",
                     "warnings", "executed", "simulated_at"],
        "description": "Simulation result. `executed` is always false: a dry run never "
                       "creates executions, intents, notifications, comments, or any other "
                       "production side effect.",
        "properties": {
            "mode": {"type": "string", "enum": ["validate", "simulate"]},
            "trigger_type": {"type": "string"},
            "rule_version": {"type": ["integer", "null"], "minimum": 1},
            "valid": {"type": "boolean"},
            "errors": {"type": "array", "items": {"type": "object", "properties": {
                "field": {"type": "string"}, "message": {"type": "string"}}}},
            "matched": {"type": ["boolean", "null"], "description": "null in validate mode."},
            "trace": {"type": ["object", "null"],
                "description": "Per-node evaluation trace mirroring the condition tree "
                               "(kind: all/any/not/compare with result and resolved context)."},
            "planned_actions": {"type": "array", "items": {"type": "object", "properties": {
                "index": {"type": "integer"}, "action_type": {"type": "string"},
                "valid": {"type": "boolean"}, "detail": {"type": ["string", "null"]}}}},
            "warnings": {"type": "array", "items": {"type": "string"}},
            "executed": {"type": "boolean", "enum": [False]},
            "simulated_at": {"type": "integer"},
        },
    }),
]

paths_yaml = [
    ("/teams/{team_id}/rules/dry-run", {"post": {
        "tags": ["automation"],
        "summary": "Dry-run a draft rule definition (Owner/Admin)",
        "operationId": "dryRunDraftRule",
        "description": "Validates and (in simulate mode) evaluates a draft definition "
                       "against a typed sample. Strictly side-effect-free.",
        "parameters": [{"$ref": "#/components/parameters/TeamId"}],
        "requestBody": {"required": True, "content": {"application/json": {
            "schema": {"$ref": "#/components/schemas/DryRunRequest"}}}},
        "responses": {
            "200": resp("DryRunResult", "Validation findings and/or simulation result."),
            "403": err("Member (requires ManageRules)."),
            "404": err("No team membership."),
            "422": err("Request-shape errors (unknown mode, invalid sample)."),
        },
    }}),
    ("/rules/{rule_id}/dry-run", {"post": {
        "tags": ["automation"],
        "summary": "Dry-run a stored rule version (Owner/Admin)",
        "operationId": "dryRunSavedRule",
        "parameters": [{"name": "rule_id", "in": "path", "required": True,
                        "schema": {"type": "string", "format": "uuid"}}],
        "requestBody": {"required": True, "content": {"application/json": {
            "schema": {"$ref": "#/components/schemas/DryRunSavedRequest"}}}},
        "responses": {
            "200": resp("DryRunResult", "Validation findings and/or simulation result."),
            "403": err("Member (requires ManageRules)."),
            "404": err("No membership or unknown rule/version."),
            "422": err("Request-shape errors."),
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
