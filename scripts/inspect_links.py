"""Inspect links.rs for broken SQL line continuations and oversized-key limits."""

import io
import re

s = io.open("src/integrations/links.rs", encoding="utf-8").read()
for i, line in enumerate(s.split("\n"), 1):
    if "\\" in line:
        print(i, repr(line[-70:]))

print("=== credentials seal limit ===")
c = io.open("src/integrations/credentials.rs", encoding="utf-8").read()
for i, line in enumerate(c.split("\n"), 1):
    if "WEBHOOK_SECRET_MAX_CHARS" in line and "seal" in c[max(0, len(c) // 2):]:
        pass
m = re.search(r"fn seal\(key.*?\n\}", c, re.DOTALL)
print(m.group(0) if m else "no seal fn")
