"""Bootstrap an isolated PostgreSQL test instance (no Docker, no user server).

Initializes a dedicated data directory with the locally installed PostgreSQL
binaries, starts it detached on a dedicated port, creates the test database,
and verifies connectivity. Idempotent: reuses a healthy running instance.
"""

import os
import subprocess
import sys
import time
from pathlib import Path

BIN = Path(r"E:\PostgreSQL\18\bin")
ROOT = Path(os.environ["LOCALAPPDATA"]) / "tasker-pgtest"
DATA = ROOT / "data3"
LOG = ROOT / "server3.log"
PORT = 5434
USER = "tasker"
PASSWORD = "tasker-pg-pw"
DB = "tasker_test"


def run(args, **kw):
    return subprocess.run([str(a) for a in args], capture_output=True, text=True, **kw)


def main() -> int:
    ROOT.mkdir(parents=True, exist_ok=True)
    (ROOT / "pwfile.txt").write_text(PASSWORD + "\n", encoding="ascii")

    # 1. initdb when the data directory does not exist yet.
    if not (DATA / "PG_VERSION").exists():
        r = run([
            BIN / "initdb.exe", "-D", DATA, "--username=" + USER,
            "--pwfile=" + str(ROOT / "pwfile.txt"),
            "--auth=password", "-E", "UTF8", "-A", "password",
        ])
        if r.returncode != 0:
            print("initdb failed:", r.stderr[-2000:])
            return 1
        print("initdb: ok")

    # 2. start (pg_ctl start spawns a detached postmaster).
    r = run([
        BIN / "pg_ctl.exe", "-D", DATA, "-o", f"-p {PORT}",
        "-l", LOG, "start",
    ], timeout=60)
    print("pg_ctl start rc:", r.returncode, (r.stdout + r.stderr).strip()[-300:])

    # 3. wait for readiness.
    env = {**os.environ, "PGPASSWORD": PASSWORD}
    for _ in range(30):
        probe = run([
            BIN / "psql.exe", "-w", "-U", USER, "-h", "127.0.0.1",
            "-p", str(PORT), "-d", "postgres", "-c", "SELECT 1;",
        ], env=env, timeout=10)
        if probe.returncode == 0:
            break
        time.sleep(1)
    else:
        print("server never became ready:", probe.stderr[-800:])
        return 1
    print("server ready on", PORT)

    # 4. create the test database (idempotent).
    r = run([
        BIN / "createdb.exe", "-w", "-U", USER, "-h", "127.0.0.1",
        "-p", str(PORT), DB,
    ], env=env, timeout=30)
    if r.returncode != 0 and "already exists" not in r.stderr:
        print("createdb failed:", r.stderr[-500:])
        return 1
    print("database", DB, "ready")

    # 5. verify.
    probe = run([
        BIN / "psql.exe", "-w", "-U", USER, "-h", "127.0.0.1",
        "-p", str(PORT), "-d", DB, "-c", "SELECT version();",
    ], env=env, timeout=10)
    print(probe.stdout.strip() or probe.stderr.strip())
    print(f"TASKER_TEST_PG_URL=postgres://{USER}:{PASSWORD}@127.0.0.1:{PORT}/{DB}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
