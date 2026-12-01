#!/usr/bin/env node
/**
 * i18n parity/quality validation (Phase 15 §5.4). Runs the checks the spec
 * requires across the six namespaces × three locales:
 *   1. every locale has the same keys as the en source of truth
 *      (locale-specific plural categories — fr `_many`, fa `_other`-only —
 *      are allowed when the base key exists in en)
 *   2. no empty string values
 *   3. no missing interpolation variables ({{var}} in a translation must be
 *      a subset of the en source's variables)
 *   4. no duplicate keys (JSON.parse would silently collapse them — detect
 *      with a duplicate-sensitive scan)
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const LOCALES_DIR = path.join(ROOT, "frontend", "src", "locales");
const LOCALES = ["en", "fa", "fr"];
const NAMESPACES = [
  "common",
  "tasks",
  "settings",
  "errors",
  "notifications",
  "goals",
  "search",
];

let failures = 0;
const fail = (msg) => {
  failures += 1;
  console.error(`  ✗ ${msg}`);
};
const ok = (msg) => console.log(`  ✓ ${msg}`);

function readStrict(file) {
  // Duplicate-key detection: JSON.parse collapses duplicates, so run a small
  // recursive-descent walker that records every object path. Values (numbers,
  // strings, booleans) are consumed with a primitive scanner; `{{var}}` braces
  // inside strings are therefore never mistaken for structure.
  const raw = fs.readFileSync(file, "utf8");
  const problems = [];
  const seen = new Set();
  let i = 0;
  const isWs = (c) => c === " " || c === "\n" || c === "\r" || c === "\t";

  function skipValue() {
    while (i < raw.length && isWs(raw[i])) i += 1;
    const c = raw[i];
    if (c === '"') {
      i += 1;
      while (i < raw.length) {
        if (raw[i] === "\\") { i += 2; continue; }
        if (raw[i] === '"') { i += 1; break; }
        i += 1;
      }
      return;
    }
    if (c === "{" || c === "[") {
      const open = c;
      const close = c === "{" ? "}" : "]";
      let depth = 0;
      while (i < raw.length) {
        const ch = raw[i];
        if (ch === '"') { i += 1; while (i < raw.length) { if (raw[i] === "\\") { i += 2; continue; } if (raw[i] === '"') { i += 1; break; } i += 1; } continue; }
        if (ch === open) depth += 1;
        if (ch === close) { depth -= 1; i += 1; if (depth === 0) return; continue; }
        i += 1;
      }
      return;
    }
    while (i < raw.length && !isWs(raw[i]) && raw[i] !== "," && raw[i] !== "}" && raw[i] !== "]") i += 1;
  }

  function walk(prefix) {
    while (i < raw.length && isWs(raw[i])) i += 1;
    if (raw[i] !== "{") { skipValue(); return; }
    i += 1;
    for (;;) {
      while (i < raw.length && (isWs(raw[i]) || raw[i] === ",")) i += 1;
      if (raw[i] === "}") { i += 1; return; }
      if (i >= raw.length) return;
      // key
      let key = "";
      i += 1; // opening quote
      while (i < raw.length) {
        if (raw[i] === "\\") { key += raw[i] + raw[i + 1]; i += 2; continue; }
        if (raw[i] === '"') { i += 1; break; }
        key += raw[i];
        i += 1;
      }
      while (i < raw.length && (isWs(raw[i]) || raw[i] === ":")) i += 1;
      const full = prefix ? prefix + "." + key : key;
      if (seen.has(full)) problems.push(full);
      seen.add(full);
      while (i < raw.length && isWs(raw[i])) i += 1;
      if (raw[i] === "{") walk(full);
      else skipValue();
    }
  }

  walk("");
  for (const p of problems) fail(path.basename(file) + ": duplicate key " + p);
  return JSON.parse(raw);
}

function leaves(obj, prefix = "") {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === "object") Object.assign(out, leaves(v, key));
    else out[key] = v;
  }
  return out;
}

const PLURAL_VARIANTS = ["_zero", "_one", "_two", "_few", "_many", "_other"];
function baseKey(key) {
  const dot = key.lastIndexOf(".");
  const last = key.slice(dot + 1);
  const variant = PLURAL_VARIANTS.find((v) => last.endsWith(v));
  return variant ? `${key.slice(0, dot + 1)}${last.slice(0, -variant.length)}` : key;
}
const varsOf = (s) => new Set([...String(s).matchAll(/\{\{(\w+)/g)].map((m) => m[1]));

for (const ns of NAMESPACES) {
  console.log(`namespace: ${ns}`);
  const enPath = path.join(LOCALES_DIR, "en", `${ns}.json`);
  if (!fs.existsSync(enPath)) {
    fail(`missing source file ${enPath}`);
    continue;
  }
  const en = leaves(readStrict(enPath));
  ok(`${Object.keys(en).length} keys (en)`);
  for (const key of Object.keys(en)) {
    if (en[key] === "") fail(`${ns}.en: empty value at ${key}`);
  }
  for (const locale of LOCALES.filter((l) => l !== "en")) {
    const file = path.join(LOCALES_DIR, locale, `${ns}.json`);
    if (!fs.existsSync(file)) {
      fail(`missing ${locale}/${ns}.json`);
      continue;
    }
    const tree = leaves(readStrict(file));
    const enKeys = new Set(Object.keys(en));
    for (const key of Object.keys(en)) {
      if (!(key in tree)) fail(`${locale}/${ns}: missing key ${key}`);
      else if (tree[key] === "") fail(`${locale}/${ns}: empty value at ${key}`);
      else {
        const missing = [...varsOf(en[key])].filter((v) => !varsOf(tree[key]).has(v));
        if (missing.length) fail(`${locale}/${ns}: ${key} missing interpolation {{${missing.join(", ")}}}`);
      }
    }
    const extras = Object.keys(tree).filter((k) => !enKeys.has(k));
    // A locale plural category (_many etc.) is legit when en carries the same
    // key under ANY plural category (en may only have _one/_other).
    const legitExtras = extras.filter((k) => enKeys.has(baseKey(k)) ||
      [...enKeys].some((ek) => baseKey(ek) === baseKey(k)));
    for (const k of extras.filter((k) => !legitExtras.includes(k))) {
      fail(`${locale}/${ns}: extra key ${k}`);
    }
    const pluralNote = legitExtras.length
      ? ` (+${legitExtras.length} locale plural forms)`
      : "";
    ok(`${locale}: parity${pluralNote}`);
  }
}

if (failures > 0) {
  console.error(`\ni18n check FAILED with ${failures} problem(s)`);
  process.exit(1);
}
console.log("\ni18n check passed");
