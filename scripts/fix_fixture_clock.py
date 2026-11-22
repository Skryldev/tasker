"""Anchor analytics fixtures to the wall clock (const→let and NOW→now_ms)."""

import io

p = "tests/development_analytics.rs"
s = io.open(p, encoding="utf-8").read()

old = "        const NOW: i64 = tasker::util::now_ms();"
assert s.count(old) == 1, s.count(old)
s = s.replace(old, "        let now_ms = tasker::util::now_ms();")

for frag in [
    "NOW - 10 * DAY",
    "NOW - 3 * DAY",
    "NOW - 5 * DAY",
    "NOW - 2 * DAY",
    "NOW - 40 * DAY",
    "NOW - 39 * DAY",
    "NOW - DAY",
]:
    s = s.replace(frag, f"now_ms - {frag.split('- ')[1]}")

io.open(p, "w", encoding="utf-8", newline="\n").write(s)
print("wall clock wired; NOW remaining:", s.count("NOW"))
