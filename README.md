# cesil-lab

[![Static Badge](https://img.shields.io/badge/cesil-cesil?label=%F0%9F%85%B2&color=orange&link=https%3A%2F%2Fcesil.org)](https://cesil.org)&nbsp;[![GitHub License](https://img.shields.io/github/license/idunmore/cesil?color=green)](https://github.com/idunmore/cesil/blob/master/LICENSE)

![cesil-lab](banner.png)

Write, run and explore [CESIL](https://cesil.org) programs in a single, self-contained, web page/browser and with no installation, dependencies nor server needed.

**CESIL** Lab is a visual, interactive, development based on my own Python based [CESIL interpreter](https://github.com/idunmore/cesil).  See that project and/or my [CESIL site](https://cesil.org) for more information.

CESIL is the Computer Education in Schools Instruction Language.  It was developed as an introductory instructional language, targeted at British secondary school students (ages 11 to 16).  It was developed by [International Computers Limited](https://en.wikipedia.org/wiki/International_Computers_Limited) ([ICL](https://en.wikipedia.org/wiki/International_Computers_Limited)), a sort of "British version of IBM", as part of the "Computer Education in Schools" (CES) project, and was introduced in 1974.

## Using CESIL Lab

Open `out/cesil-lab.html` or `out/cesil-lab.minified.html` (after building) or `src/cesil-lab.html` (during development) in a browser.  No server is required.  You can run the files directly from your local machine.  The only externally loaded resources are Google Web Fonts.

### Features

- **Program Editor:** Syntax highlighting, column guides for LABEL (1-8), INSTRUCTION (9-16) and OPERAND (17+), and Tab to move between columns.  Code is upper-cased as you type, except in strings and comments.  Click a line number to set a breakpoint.
- **Data Entry:** Integers read by `IN`, separated by spaces or new lines.
- **TEXT/CARD** Toggle: whitespace-separated or fixed-column source format.
- **Plus** Toggle: enables the CESIL "Plus" extension instructions, and the STACK and subroutine views.
- **Run**, **Pause**, **Step** and **Stop**, with a speed control from 1 instruction per second to "Max".
- **State**: Accumulator and flags, next instruction, DATA values, variables, and (in Plus mode) the STACK.
- **Console**: Program output, with optional 80 × 24 characters "limit"; `INPUTN` reads its input from here.
- **Trace** & **Instruction Reference** panels
- **And:** Built-in examples, Open/Save of `.ces` files, light/dark themes, and automatic saving to the browser's local storage.

![cesil-lab](screenshot.png)

## Development

Source files are in `src/`: `cesil-lab.html`, `cesil-lab.css` and `cesil-lab.js`.  The CESIL engine (parser, instruction registry and virtual machine) is the first section of `cesil-lab.js` and has no browser dependencies.

### Adding New Instructions

To add a new instruction, add one `defineInstruction()` call:

```js
defineInstruction('MODULO', OpType.LITERAL_VAR, true,
  'Modulo division of the ACCUMULATOR by the OPERAND; ACCUMULATOR = REMAINDER',
  (m) => { m.acc = floorMod(m.acc, m.operandValue()); });
```

The parser, syntax highlighting and instruction reference will pick it up automatically.

### Examples

The built-in examples are written as plain CESIL files in `examples/`, one `.ces` file per program.  `examples/examples.json` lists them in menu order:

```json
{ "id": "sum", "name": "Sum DATA values", "plus": false, "format": "text",
  "code": "sum.ces", "data": ["12", "7", "30", "5", "-1"] }
```

`plus` turns on Plus mode, `format` is `text` or `card`, `code` names the `.ces` file and `data` holds the lines of the DATA area.  At runtime the examples are embedded in `cesil-lab.js`.  After changing anything in `examples/`, regenerate that section with:

    ./update_examples.sh

`build.sh` runs this automatically, and `npm test` will fail if `cesil-lab.js` is out of date.

### Building & Testing

Install the development dependency (the [html-minifier-terser](https://www.npmjs.com/package/html-minifier-terser) minifier) once:

    npm install

Build the single-file pages:

    ./build.sh

This writes `out/cesil-lab.html` (readable) and `out/cesil-lab-minified.html` (HTML, CSS and JavaScript minified from `out/cesil-lab.html`).  Either can be deployed on its own.  Functionality of either file is identical; both are provided to cover the use cases of all-up code inspection or a minified, smaller, "deployed" or hosted version.

Run the engine tests (Node.js built-in test runner):

    npm test
