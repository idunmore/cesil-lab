#!/usr/bin/env bash
#
# build.sh - Combines src/cesil-lab.{html,css,js} into a single, self-contained
#            out/cesil-lab.html (Google Fonts remain an external link).
#
# The source HTML must reference the CSS and JS with these exact lines:
#
#   <link rel="stylesheet" href="cesil-lab.css">
#   <script src="cesil-lab.js"></script>
#
# Each is replaced by an inline <style> or <script> block.
#
# The EXAMPLES section of cesil-lab.js is first regenerated from examples/
# by update_examples.sh.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
SRC="$ROOT/src"
OUT_DIR="$ROOT/out"
HTML="$SRC/cesil-lab.html"
CSS="$SRC/cesil-lab.css"
JS="$SRC/cesil-lab.js"
OUT="$OUT_DIR/cesil-lab.html"

CSS_TAG='<link rel="stylesheet" href="cesil-lab.css">'
JS_TAG='<script src="cesil-lab.js"></script>'

fail() {
  echo "build.sh: $*" >&2
  exit 1
}

for file in "$HTML" "$CSS" "$JS"; do
  [[ -f "$file" ]] || fail "missing $file"
done

# Regenerate the EXAMPLES section of cesil-lab.js from examples/.
"$ROOT/update_examples.sh" || fail "update_examples.sh failed"

grep -qF "$CSS_TAG" "$HTML" || fail "stylesheet tag not found in $HTML: $CSS_TAG"
grep -qF "$JS_TAG" "$HTML" || fail "script tag not found in $HTML: $JS_TAG"

# Inlined content must not end its own element early.
if grep -qi '</script' "$JS"; then fail "$JS contains '</script', which would break inlining"; fi
if grep -qF '<!--' "$JS"; then fail "$JS contains '<!--', which would break inlining"; fi
if grep -qi '</style' "$CSS"; then fail "$CSS contains '</style', which would break inlining"; fi

mkdir -p "$OUT_DIR"

awk -v css="$CSS" -v js="$JS" -v css_tag="$CSS_TAG" -v js_tag="$JS_TAG" '
  function inline(path, open_tag, close_tag, indent,   line) {
    print indent open_tag
    while ((getline line < path) > 0) print line
    close(path)
    print indent close_tag
  }
  index($0, css_tag) {
    match($0, /^[ \t]*/)
    inline(css, "<style>", "</style>", substr($0, 1, RLENGTH))
    next
  }
  index($0, js_tag) {
    match($0, /^[ \t]*/)
    inline(js, "<script>", "</script>", substr($0, 1, RLENGTH))
    next
  }
  { print }
' "$HTML" > "$OUT"

# Sanity check: no references to the separate files remain.
if grep -qE 'href="cesil-lab\.css"|src="cesil-lab\.js"' "$OUT"; then
  fail "output still references external cesil-lab.css/js"
fi

echo "Built $OUT ($(wc -c < "$OUT" | tr -d ' ') bytes)"
