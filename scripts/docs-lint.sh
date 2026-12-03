#!/usr/bin/env bash
# Checks the glossary: every entry has a title, a bold definition, an "In the API"
# and a "Related" section, and is listed in docs/glossary/README.md.
set -euo pipefail
cd "$(dirname "$0")/.."

fail=0
for f in docs/glossary/*.md; do
  [ "$(basename "$f")" = README.md ] && continue
  head -1 "$f" | grep -q '^# ' || { echo "$f: first line must be '# <Term>'"; fail=1; }
  grep -q '^\*\*' "$f" || { echo "$f: no bold definition"; fail=1; }
  grep -q '^## In the API' "$f" || { echo "$f: no '## In the API' section"; fail=1; }
  grep -q '^## Related' "$f" || { echo "$f: no '## Related' section"; fail=1; }
  [ "$(wc -l < "$f")" -le 25 ] || { echo "$f: longer than 25 lines"; fail=1; }
  grep -q "($(basename "$f"))" docs/glossary/README.md || { echo "$f: not listed in docs/glossary/README.md"; fail=1; }
done

# Every relative link in docs/ must point at a file that exists.
for f in docs/*.md docs/glossary/*.md; do
  while IFS= read -r target; do
    case "$target" in http*|mailto:*|\#*|"") continue ;; esac
    path="${target%%#*}"
    [ -f "$(dirname "$f")/$path" ] || { echo "$f: link '$target' points at no file"; fail=1; }
  done < <(grep -o ']([^)]*)' "$f" | sed 's/^](//; s/)$//')
done
[ "$fail" = 0 ] && echo "docs-lint: ok"
exit "$fail"
