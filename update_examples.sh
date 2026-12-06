#!/usr/bin/env bash
#
# update_examples.sh - Regenerates the EXAMPLES block in src/cesil-lab.js from
#                      examples/examples.json and the .ces files it names.
#
# Each examples.json entry:
#
#   { "id": "count", "name": "Count to 10", "plus": false, "format": "text",
#     "code": "count.ces", "data": ["1 2", "3"] }
#
# DATA values belong in examples.json.  If a .ces file has a "%" data section,
# a warning is shown and the section is included as CESIL comments ("* ...").
#
# The generated code replaces everything between these lines in cesil-lab.js:
#
#   // BEGIN GENERATED EXAMPLES ...
#   // END GENERATED EXAMPLES
#
# Usage: ./update_examples.sh [--check]
#   --check  Do not write; exit 1 if src/cesil-lab.js is out of date.
#
# Requires Node.js (development only).

set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
CHECK="${1:-}"

if [[ -n "$CHECK" && "$CHECK" != "--check" ]]; then
  echo "Usage: $0 [--check]" >&2
  exit 2
fi

command -v node > /dev/null || { echo "update_examples.sh: Node.js is required" >&2; exit 1; }

node - "$ROOT" "$CHECK" <<'NODE'
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const [root, mode] = process.argv.slice(2);
const examplesDir = path.join(root, 'examples');
const indexFile = path.join(examplesDir, 'examples.json');
const jsFile = path.join(root, 'src', 'cesil-lab.js');
const BEGIN = '// BEGIN GENERATED EXAMPLES';
const END = '// END GENERATED EXAMPLES';

function fail(message) {
  console.error(`update_examples.sh: ${message}`);
  process.exit(1);
}

// Single-quoted JS string literal.
const quote = (text) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

// --- Read and validate examples.json ---------------------------------------

let entries;
try {
  entries = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
} catch (e) {
  fail(`cannot read ${path.relative(root, indexFile)}: ${e.message}`);
}
if (!Array.isArray(entries) || entries.length === 0) {
  fail('examples.json must be a non-empty array of examples');
}

const ids = new Set();
const referenced = new Set();
const examples = entries.map((entry, index) => {
  const where = `examples.json entry ${index + 1}${entry && entry.id ? ` ("${entry.id}")` : ''}`;
  if (!entry || typeof entry !== 'object') fail(`${where} is not an object`);
  for (const key of ['id', 'name', 'code']) {
    if (typeof entry[key] !== 'string' || !entry[key]) fail(`${where}: "${key}" must be a non-empty string`);
  }
  if (!/^[A-Za-z0-9_-]+$/.test(entry.id)) fail(`${where}: "id" may only contain letters, digits, "-" and "_"`);
  if (ids.has(entry.id)) fail(`${where}: duplicate id "${entry.id}"`);
  ids.add(entry.id);
  if (typeof entry.plus !== 'boolean') fail(`${where}: "plus" must be true or false`);
  if (entry.format !== 'text' && entry.format !== 'card') fail(`${where}: "format" must be "text" or "card"`);
  if (!Array.isArray(entry.data) || !entry.data.every((line) => typeof line === 'string')) {
    fail(`${where}: "data" must be an array of strings`);
  }

  const codeFile = path.join(examplesDir, entry.code);
  if (path.dirname(codeFile) !== examplesDir) fail(`${where}: "code" must name a file in examples/`);
  if (!fs.existsSync(codeFile)) fail(`${where}: code file not found: examples/${entry.code}`);
  referenced.add(path.basename(codeFile));

  // One array element per line; the file's final newline is not a line.
  const code = fs.readFileSync(codeFile, 'utf8').replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');

  // DATA belongs in examples.json.  A "%" data section in the .ces file is
  // kept, but commented out so the lab doesn't load it as data as well.
  const dataStart = code.findIndex((line) => line.startsWith('%'));
  if (dataStart >= 0) {
    console.warn(`update_examples.sh: warning: examples/${entry.code} has a "%" data section `
      + `(line ${dataStart + 1}); it is included as comments.  Put DATA values in examples.json.`);
    for (let i = dataStart; i < code.length; i++) {
      const line = code[i];
      const isComment = /^\s*[*(]/.test(line);
      if (line.trim() && !isComment) code[i] = `* ${line}`;
    }
  }
  return { ...entry, code };
});

for (const file of fs.readdirSync(examplesDir)) {
  if (file.endsWith('.ces') && !referenced.has(file)) {
    console.warn(`update_examples.sh: warning: examples/${file} is not listed in examples.json`);
  }
}

// --- Generate the EXAMPLES block -------------------------------------------

const block = [
  'const EXAMPLES = [',
  ...examples.flatMap((e) => [
    '  {',
    `    id: ${quote(e.id)}, name: ${quote(e.name)}, plus: ${e.plus}, format: ${quote(e.format)},`,
    '    code: [',
    ...e.code.map((line) => `      ${quote(line)},`),
    '    ],',
    `    data: [${e.data.map(quote).join(', ')}],`,
    '  },',
  ]),
  '].map((example) => Object.freeze({',
  '  ...example,',
  "  code: example.code.join('\\n'),",
  "  data: example.data.join('\\n'),",
  '}));',
].join('\n');

// --- Merge into cesil-lab.js -----------------------------------------------

const source = fs.readFileSync(jsFile, 'utf8');
const count = (marker) => source.split('\n').filter((line) => line.startsWith(marker)).length;
if (count(BEGIN) !== 1 || count(END) !== 1) {
  fail(`src/cesil-lab.js must contain exactly one "${BEGIN}" line and one "${END}" line`);
}
const beginLine = source.indexOf(`\n${BEGIN}`) + 1;
const blockStart = source.indexOf('\n', beginLine) + 1;
const blockEnd = source.indexOf(`\n${END}`) + 1;
if (blockEnd < blockStart) fail(`"${END}" must come after "${BEGIN}" in src/cesil-lab.js`);

const updated = `${source.slice(0, blockStart)}${block}\n${source.slice(blockEnd)}`;

if (updated === source) {
  console.log(`Examples already up to date (${examples.length} examples)`);
} else if (mode === '--check') {
  console.error('update_examples.sh: src/cesil-lab.js is out of date; run ./update_examples.sh');
  process.exit(1);
} else {
  fs.writeFileSync(jsFile, updated);
  console.log(`Examples updated (${examples.length} examples)`);
}
NODE
