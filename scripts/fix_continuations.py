"""Fix double-backslash string continuations in the Phase 8C modules.

The bash heredoc that created these files doubled the Rust line-continuation
backslashes inside SQL strings; Rust then sees a literal backslash instead of
a continuation, which corrupts the SQL text.
"""

import io

FILES = [
    "src/integrations/github/app.rs",
    "src/integrations/github/sync.rs",
    "src/integrations/api.rs",
    "src/integrations/links.rs",
    "src/integrations/webhook/artifacts.rs",
    "src/integrations/github.rs",
    "src/integrations/webhook/worker.rs",
]

BAD = "\\\n"      # two backslashes then newline
GOOD = "\\\n"     # one backslash then newline
BAD = "\\\\" + "\n"
GOOD = "\\" + "\n"

for path in FILES:
    s = io.open(path, encoding="utf-8").read()
    n = s.count(BAD)
    if n:
        s = s.replace(BAD, GOOD)
        io.open(path, "w", encoding="utf-8", newline="\n").write(s)
    print(path, "fixed", n)
