"""Repair the \\1 corruption: 'backslash 1' sequences inside SQL strings are
broken continuations from an earlier bad regex pass. Replace ' \\' + '1' with
a proper single-backslash newline continuation, preserving the following
indentation is unnecessary (SQL is whitespace-insensitive).
"""

import io
import re

FILES = [
    "src/integrations/links.rs",
    "src/integrations/github/app.rs",
    "src/integrations/github/sync.rs",
    "src/integrations/api.rs",
    "src/integrations/webhook/artifacts.rs",
    "src/integrations/webhook/worker.rs",
    "src/integrations/github.rs",
    "tests/github_integration.rs",
]

# Literal two-char sequence: backslash followed by digit 1..9 (the corruption).
for path in FILES:
    s = io.open(path, encoding="utf-8").read()
    # Replace "\\1                 " style runs: backslash, digit, spaces.
    fixed = re.sub(r"\\(\d)", r" \\\n        ", s)
    if fixed != s:
        io.open(path, "w", encoding="utf-8", newline="\n").write(fixed)
        print(path, "repaired")
    else:
        print(path, "clean")
