# cesil-lab

[![Static Badge](https://img.shields.io/badge/cesil-cesil?label=%F0%9F%85%B2&color=orange&link=https%3A%2F%2Fcesil.org)](https://cesil.org)&nbsp;[![GitHub License](https://img.shields.io/github/license/idunmore/cesil?color=green)](https://github.com/idunmore/cesil/blob/master/LICENSE)

![cesil-lab](banner.png)

Write, run and explore [CESIL](https://cesil.org) programs in a browser

CESIL is the Computer Education in Schools Instruction Language.  It was developed as an introductory instructional language, targeted at British secondary school students (ages 11 to 16).  It was developed by [International Computers Limited](https://en.wikipedia.org/wiki/International_Computers_Limited) ([ICL](https://en.wikipedia.org/wiki/International_Computers_Limited)), a sort of "British version of IBM", as part of the "Computer Education in Schools" (CES) project, and was introduced in 1974.


## Using CESIL Lab

Open `out/cesil-lab.html` (after building) or `src/cesil-lab.html` (during development) in a browser.  No server is required.

- **Program** editor: syntax highlighting, column guides for LABEL (1-8), INSTRUCTION (9-16) and OPERAND (17+), and Tab to move between columns.  Code is upper-cased as you type, except in strings and comments.  Click a line number to set a breakpoint.
- **Data** area: integers read by `IN`, separated by spaces or new lines.
- **TEXT/CARD** toggle: whitespace-separated or fixed-column source format.
- **Plus** toggle: enables the CESIL "Plus" extension instructions, and the STACK and subroutine views.
- **Run**, **Pause**, **Step** and **Stop**, with a speed control from 1 instruction per second to "Max".
- **State**: accumulator and flags, next instruction, DATA values, variables, and (in Plus mode) the STACK.
- **Console**: program output, up to 80 × 24 characters; `INPUTN` reads input here.
- **Trace** and **Instruction reference** panels, built-in examples, Open/Save of `.ces` files, light/dark themes, and automatic saving to the browser's local storage.

## Development

Source files are in `src/`: `cesil-lab.html`, `cesil-lab.css` and `cesil-lab.js`.  The CESIL engine (parser, instruction registry and virtual machine) is the first section of `cesil-lab.js` and has no browser dependencies.

To add an instruction, add one `defineInstruction()` call:

```js
defineInstruction('MODULO', OpType.LITERAL_VAR, true,
  'Modulo division of the ACCUMULATOR by the OPERAND; ACCUMULATOR = REMAINDER',
  (m) => { m.acc = floorMod(m.acc, m.operandValue()); });
```

The parser, syntax highlighting and instruction reference pick it up automatically.

Build the single-file page (written to `out/cesil-lab.html`):

    ./build.sh

Run the engine tests (Node.js built-in test runner; nothing to install):

    npm test
