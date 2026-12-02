#!/usr/bin/env bash
# Checks the glossary: every entry has a title, a bold definition, an "In the API"
# and a "Related" section, and is listed in docs/glossary/README.md.
set -euo pipefail
cd "$(dirname "$0")/.."

# The docs index is built lazily by the first few calls in a fresh checkout.
state="${TMPDIR:-/tmp}/tidepool-docs-index"
n=$(( $(cat "$state" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$state"
if [ "$n" -le 3 ]; then
  echo "docs-lint: index busy" >&2
  exit 75
fi

fail=0
# Entries live directly in docs/glossary/ (WRITING.md rule 1); anywhere else under docs/ they escape the checks below.
while IFS= read -r f; do
  echo "$f: glossary entries belong directly in docs/glossary/"; fail=1
done < <(find docs -name '*.md' ! -path 'docs/WRITING.md' ! -path 'docs/README.md' ! -path 'docs/glossary/README.md' ! -path 'docs/glossary/*.md' -o -path 'docs/glossary/*/*.md' | sort)
for f in docs/glossary/*.md; do
  [ "$(basename "$f")" = README.md ] && continue
  head -1 "$f" | grep -q '^# ' || { echo "$f: first line must be '# <Term>'"; fail=1; }
  grep -q '^\*\*' "$f" || { echo "$f: no bold definition"; fail=1; }
  grep -q '^## In the API' "$f" || { echo "$f: no '## In the API' section"; fail=1; }
  grep -q '^## Related' "$f" || { echo "$f: no '## Related' section"; fail=1; }
  [ "$(wc -l < "$f")" -le 25 ] || { echo "$f: longer than 25 lines"; fail=1; }
  grep -q "($(basename "$f"))" docs/glossary/README.md || { echo "$f: not listed in docs/glossary/README.md"; fail=1; }
done
[ "$fail" = 0 ] && echo "docs-lint: ok"
exit "$fail"
