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
#
# out/cesil-lab.html is then minified (HTML, inline CSS and inline JS) into
# out/cesil-lab-minified.html using html-minifier-terser, a development
# dependency installed with "npm install".

set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
SRC="$ROOT/src"
OUT_DIR="$ROOT/out"
HTML="$SRC/cesil-lab.html"
CSS="$SRC/cesil-lab.css"
JS="$SRC/cesil-lab.js"
OUT="$OUT_DIR/cesil-lab.html"
MIN_OUT="$OUT_DIR/cesil-lab-minified.html"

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

# Minify the combined page.
[[ -d "$ROOT/node_modules/html-minifier-terser" ]] ||
  fail "html-minifier-terser is not installed; run: npm install"

(cd "$ROOT" && node - "$OUT" "$MIN_OUT" <<'NODE'
'use strict';

const fs = require('node:fs');
const { minify } = require('html-minifier-terser');

const [input, output] = process.argv.slice(2);

minify(fs.readFileSync(input, 'utf8'), {
  collapseWhitespace: true,       // <pre> and <textarea> content is preserved
  removeComments: true,
  collapseBooleanAttributes: true,
  removeRedundantAttributes: true,
  useShortDoctype: true,
  minifyCSS: true,                // clean-css
  minifyJS: true,                 // terser: compress + mangle (not top-level)
}).then((result) => {
  fs.writeFileSync(output, result);
}).catch((error) => {
  console.error(`build.sh: minification failed: ${error.message}`);
  process.exit(1);
});
NODE
) || fail "minification failed"

echo "Built $MIN_OUT ($(wc -c < "$MIN_OUT" | tr -d ' ') bytes)"
