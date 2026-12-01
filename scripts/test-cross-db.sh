#!/usr/bin/env bash
# Tasker — reproducible local cross-database validation runner (Docker only).
#
# Runs the backend verification matrix against real PostgreSQL 17 and
# MySQL 8.4 containers plus SQLite, then the frontend gates. No GitHub
# Actions required. Safe to run repeatedly; cleanup touches only the
# resources this compose project creates.
#
# Usage:
#   scripts/test-cross-db.sh                    # full matrix (all gates)
#   scripts/test-cross-db.sh --only pg          # one database: pg|mysql|sqlite
#   scripts/test-cross-db.sh --only migrations  # migration suite on all engines
#   scripts/test-cross-db.sh --only checks      # fmt + clippy + openapi gates
#   scripts/test-cross-db.sh --only frontend    # typecheck + vitest + build
#   scripts/test-cross-db.sh --keep-containers  # leave DB containers running
#
# Environment (all optional):
#   TASKER_TEST_PORT_PG    host port for PostgreSQL (default 55432)
#   TASKER_TEST_PORT_MYSQL host port for MySQL    (default 53306)
#
# Exit code: non-zero when any mandatory gate fails. Per-suite logs land in
# ${TMPDIR:-/tmp}/tasker-test-logs/<suite>.log.

set -Eeuo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$REPO_ROOT/docker-compose.test.yml"
LOG_DIR="${TMPDIR:-/tmp}/tasker-test-logs"
# Build caches live on disk under the invoking user's home (never in /tmp —
# which may be tmpfs — and never root-owned inside the repo).
BUILD_DIR="${TASKER_BUILD_DIR:-$HOME/.tasker-build}"
COMPOSE_PROJECT="tasker-test"

PG_PORT="${TASKER_TEST_PORT_PG:-55432}"
MYSQL_PORT="${TASKER_TEST_PORT_MYSQL:-53306}"
PG_URL="postgres://tasker:tasker-test-pw@127.0.0.1:${PG_PORT}/postgres"
MYSQL_URL="mysql://root:tasker-test-pw@127.0.0.1:${MYSQL_PORT}/mysql"
# Fixed throwaway keys for disposable test containers (mirror cross-db.yml).
export TASKER_INTEGRATIONS_KEY=5b5a1d2c3b4a5968978675a4b3c2d1e0f7e6d5c4b3a291807f6e5d4c3b2a1908
export TASKER_MFA_ENCRYPTION_KEY=7b7a1d2c3b4a5968978675a4b3c2d1e0f7e6d5c4b3a291807f6e5d4c3b2a1908
export TASKER_RECOVERY_PEPPER=3b3a1d2c3b4a5968978675a4b3c2d1e0f7e6d5c4b3a291807f6e5d4c3b2a1908

KEEP_CONTAINERS=0
ONLY="all"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --only) ONLY="$2"; shift 2 ;;
    --keep-containers) KEEP_CONTAINERS=1; shift ;;
    --help|-h) sed -n '2,28p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown argument: $1 (see --help)" >&2; exit 2 ;;
  esac
done

LOG()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
OK()   { printf '\033[1;32mPASS\033[0m %s\n' "$*"; }
FAIL() { printf '\033[1;31mFAIL\033[0m %s\n' "$*" >&2; }

declare -a RESULTS=()
record() { RESULTS+=("$1: $2"); }

# RUN_LOGGED <suite-name> <cmd...> — full output to a log, tail on screen.
RUN_LOGGED() {
  local name="$1"; shift
  local log="$LOG_DIR/$name.log"
  mkdir -p "$LOG_DIR"
  LOG "$name"
  if "$@" >"$log" 2>&1; then
    OK "$name (log: $log)"
    record "$name" PASS
    tail -n 6 "$log" || true
  else
    FAIL "$name (log: $log)"
    record "$name" FAIL
    tail -n 80 "$log" || true
    return 1
  fi
}

dc() { docker compose -f "$COMPOSE_FILE" -p "$COMPOSE_PROJECT" "$@"; }

cleanup() {
  if [[ "$KEEP_CONTAINERS" == "1" ]]; then
    LOG "keeping containers running (--keep-containers)"
    return
  fi
  dc down -v --remove-orphans >/dev/null 2>&1 || true
  OK "test containers and volumes removed (project: $COMPOSE_PROJECT)"
}
trap cleanup EXIT

# ---------------------------------------------------------------- gates ----

# backend_suite <log-name> <env...> <test-targets...> — cargo test in the
# pinned rust container. Repo is mounted read-only: the runner can never
# modify user files. CARGO_HOME/CARGO_TARGET_DIR persist on the host for
# incremental rebuilds.
backend_suite() {
  local name="$1"; shift
  local envs=()
  local targets=()
  while [[ $# -gt 0 ]]; do
    if [[ "$1" == "-e" ]]; then
      envs+=("$1" "$2"); shift 2
    else
      targets+=("$1"); shift
    fi
  done
  RUN_LOGGED "$name" docker run --rm --network host \
    -v "$REPO_ROOT":/tasker:ro \
    -v "$BUILD_DIR/cargo":/tmp/build/cargo \
    -v "$BUILD_DIR/target":/tmp/build/target \
    -e CARGO_HOME=/tmp/build/cargo \
    -e CARGO_TARGET_DIR=/tmp/build/target \
    -e CARGO_TERM_COLOR=never \
    "${envs[@]}" \
    -w /tasker/backend \
    rust:1.88 cargo test "${targets[@]}" -- --test-threads=4
}

check_backend_static() {
  RUN_LOGGED "cargo-fmt-check" docker run --rm \
    -v "$REPO_ROOT":/tasker:ro \
    -v "$BUILD_DIR/cargo":/tmp/build/cargo \
    -v "$BUILD_DIR/target":/tmp/build/target \
    -e CARGO_HOME=/tmp/build/cargo \
    -e CARGO_TARGET_DIR=/tmp/build/target \
    -e CARGO_TERM_COLOR=never \
    -w /tasker/backend \
    rust:1.88 sh -c 'rustup component add rustfmt >/dev/null 2>&1; cargo fmt --check'
  RUN_LOGGED "cargo-clippy" docker run --rm \
    -v "$REPO_ROOT":/tasker:ro \
    -v "$BUILD_DIR/cargo":/tmp/build/cargo \
    -v "$BUILD_DIR/target":/tmp/build/target \
    -e CARGO_HOME=/tmp/build/cargo \
    -e CARGO_TARGET_DIR=/tmp/build/target \
    -e CARGO_TERM_COLOR=never \
    -w /tasker/backend \
    rust:1.88 sh -c 'rustup component add clippy >/dev/null 2>&1; cargo clippy --all-targets --all-features -- -D warnings'
}

frontend_gate() { # frontend_gate <log-name> <npm-cmd...>
  local name="$1"; shift
  RUN_LOGGED "$name" docker run --rm \
    --user "$(id -u):$(id -g)" \
    -v "$REPO_ROOT/frontend":/src:ro -v "$BUILD_DIR/frontend":/work \
    -e npm_config_update_notifier=false \
    -e npm_config_cache=/work/.npm \
    -e HOME=/work \
    node:22-bookworm sh -c '
      set -e
      cp -a /src/. /work/
      cd /work
      [ -d node_modules ] || npm ci --no-audit --no-fund --loglevel=error
      npm run '"$1"
}

openapi_check() {
  # Contract consistency: regenerate openapi.json from openapi.yaml and the
  # TypeScript client from openapi.json, then diff against the committed
  # artifacts. Drift in either direction fails the gate.
  RUN_LOGGED "openapi-consistency" docker run --rm \
    --user "$(id -u):$(id -g)" \
    -v "$REPO_ROOT":/tasker:ro -v "$BUILD_DIR/frontend":/work \
    -e npm_config_update_notifier=false \
    -e npm_config_cache=/work/.npm \
    -e HOME=/work \
    node:22-bookworm sh -c '
      set -e
      cp -a /tasker/frontend/. /work/
      cd /work
      [ -d node_modules ] || npm ci --no-audit --no-fund --loglevel=error
      node -e "
        const yaml = require(\"js-yaml\");
        const fs = require(\"fs\");
        const doc = yaml.load(fs.readFileSync(\"/tasker/api/openapi.yaml\", \"utf8\"));
        fs.writeFileSync(\"/tmp/regen-openapi.json\", JSON.stringify(doc, null, 2) + \"\\n\");
      "
      diff -q /tmp/regen-openapi.json /tasker/backend/api/openapi.json
      npx openapi-typescript /tasker/backend/api/openapi.json -o /tmp/schema.d.ts >/dev/null 2>&1
      diff -q /tmp/schema.d.ts /tasker/frontend/src/api/schema.d.ts'
}

db_env_gate() { # db_env_gate <engine>
  local engine="$1"
  local container="$COMPOSE_PROJECT-tasker-test-$1-1"
  local state
  state="$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null || echo missing)"
  if [[ "$state" != "healthy" ]]; then
    FAIL "$engine test container is not healthy (state: $state) — refusing to skip"
    record "$engine container" FAIL
    return 1
  fi
  record "$engine container" PASS
}

start_dbs() {
  LOG "Docker environment"
  docker version --format 'docker server: {{.Server.Version}}'
  docker compose version
  mkdir -p "$BUILD_DIR/cargo" "$BUILD_DIR/target" "$BUILD_DIR/frontend" "$LOG_DIR"
  dc up -d --wait
  db_env_gate postgres
  db_env_gate mysql
  local pgv myv
  pgv="$(dc exec -T tasker-test-postgres psql -U tasker -d postgres -tAc 'SHOW server_version')"
  myv="$(dc exec -T tasker-test-mysql mysql -uroot -ptasker-test-pw -e 'SELECT VERSION()' -sN 2>/dev/null)"
  OK "PostgreSQL server version: $pgv"
  OK "MySQL server version: $myv"
}

# ------------------------------------------------------------- pipeline ----

main() {
  local failed=0
  mkdir -p "$LOG_DIR"

  case "$ONLY" in
    all)
      start_dbs || { failed=1; trap - EXIT; cleanup; exit 1; }
      backend_suite backend-postgresql-17 \
        -e TASKER_TEST_PG_URL="$PG_URL" -e TASKER_TEST_MYSQL_URL= \
        --test migrations --test integration --test integrations_api \
        --test taskless_automation --test webhooks --test github_integration \
        --test github_webhooks --test gitlab_webhooks --test development_analytics \
        || failed=1
      backend_suite backend-mysql-8.4 \
        -e TASKER_TEST_MYSQL_URL="$MYSQL_URL" -e TASKER_TEST_PG_URL= \
        --test migrations --test integration --test integrations_api \
        --test taskless_automation --test webhooks --test github_integration \
        --test github_webhooks --test gitlab_webhooks --test development_analytics \
        || failed=1
      backend_suite backend-sqlite \
        -e TASKER_TEST_PG_URL= -e TASKER_TEST_MYSQL_URL= \
        --test migrations --test integration --test integrations_api \
        --test taskless_automation --test webhooks --test github_integration \
        --test github_webhooks --test gitlab_webhooks --test development_analytics \
        || failed=1
      check_backend_static || failed=1
      openapi_check || failed=1
      frontend_gate frontend-typecheck typecheck || failed=1
      frontend_gate frontend-vitest test || failed=1
      frontend_gate frontend-build build || failed=1
      ;;
    pg|mysql|sqlite)
      start_dbs || { failed=1; trap - EXIT; cleanup; exit 1; }
      local url_flag
      # Each env flag is a separate word: backend_suite pairs up "-e"
      # arguments, and a single quoted "flag value" string would be passed
      # through to cargo as a test-name filter.
      local pg_env my_env
      case "$ONLY" in
        pg)    pg_env=(-e "TASKER_TEST_PG_URL=$PG_URL");  my_env=(-e "TASKER_TEST_MYSQL_URL=") ;;
        mysql) pg_env=(-e "TASKER_TEST_PG_URL=");         my_env=(-e "TASKER_TEST_MYSQL_URL=$MYSQL_URL") ;;
        sqlite) pg_env=(-e "TASKER_TEST_PG_URL=");        my_env=(-e "TASKER_TEST_MYSQL_URL=") ;;
      esac
      backend_suite "backend-$ONLY" "${pg_env[@]}" "${my_env[@]}" \
        --test migrations --test integration --test integrations_api \
        --test taskless_automation --test webhooks --test github_integration \
        --test github_webhooks --test gitlab_webhooks --test development_analytics \
        || failed=1
      ;;
    migrations)
      start_dbs || { failed=1; trap - EXIT; cleanup; exit 1; }
      backend_suite migrations-postgresql-17 \
        -e TASKER_TEST_PG_URL="$PG_URL" -e TASKER_TEST_MYSQL_URL= \
        --test migrations || failed=1
      backend_suite migrations-mysql-8.4 \
        -e TASKER_TEST_MYSQL_URL="$MYSQL_URL" -e TASKER_TEST_PG_URL= \
        --test migrations || failed=1
      backend_suite migrations-sqlite \
        -e TASKER_TEST_PG_URL= -e TASKER_TEST_MYSQL_URL= \
        --test migrations || failed=1
      ;;
    checks)
      check_backend_static || failed=1
      openapi_check || failed=1
      ;;
    frontend)
      frontend_gate frontend-typecheck typecheck || failed=1
      frontend_gate frontend-vitest test || failed=1
      frontend_gate frontend-build build || failed=1
      ;;
    *) echo "unknown --only value: $ONLY" >&2; exit 2 ;;
  esac

  echo
  echo "==================== RESULT SUMMARY ===================="
  for r in "${RESULTS[@]:-}"; do
    echo "  $r"
  done
  if [[ $failed -eq 0 ]]; then
    echo "OVERALL: PASS"
  else
    echo "OVERALL: FAIL"
  fi
  return "$failed"
}

main
