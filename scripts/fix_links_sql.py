"""Normalize the repaired links.rs SQL: replace ' \\' + whitespace + text with
' \' + newline + text so Rust's string continuation is valid, and collapse
double spaces introduced by the repair."""

import io
import re

p = "src/integrations/links.rs"
s = io.open(p, encoding="utf-8").read()

# The repair produced: "... a \ \n     JOIN ..." (backslash space backslash
# newline). Collapse ' \ \' + newline into ' \' + newline.
s = re.sub(r" \\ \n", " \\\n", s)

# Also collapse any leftover ' \\1' sequences that became ' \ \n...'.
s = re.sub(r"\\ \n", " \\\n", s)

io.open(p, "w", encoding="utf-8", newline="\n").write(s)
print("normalized")
