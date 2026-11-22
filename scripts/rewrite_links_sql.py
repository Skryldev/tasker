"""Rewrite links.rs SQL strings: collapse the corrupt '\\ \\newline' pattern
into a single ' \\newline' continuation."""

import io
import re

p = "src/integrations/links.rs"
s = io.open(p, encoding="utf-8").read()

# The current broken text is:  \ <space> \ <newline>  (two backslashes with a
# space between, then newline). Replace that with:  \ <newline>.
s = re.sub(r"\\ \\\n", "\\\n", s)

io.open(p, "w", encoding="utf-8", newline="\n").write(s)
print("rewritten")
