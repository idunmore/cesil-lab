// CESIL Lab engine tests (Node.js built-in test runner: `npm test`).

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const lab = require('../src/cesil-lab.js');

/** Parses and runs a program, returning its console output and machine. */
function run(code, { data = '', plus = false, format = 'text', inputs = [], random } = {}) {
  const program = lab.parseProgram(code, { plus, format });
  assert.deepEqual(program.diagnostics, [], 'program should parse without errors');
  const parsedData = lab.parseData(data);
  assert.deepEqual(parsedData.diagnostics, [], 'data should parse without errors');

  let out = '';
  const trace = [];
  const machine = new lab.Machine({
    write: (text) => { out += text; },
    newline: () => { out += '\n'; },
    trace: (record) => trace.push(record),
    random,
  });
  machine.load(program, parsedData.values);

  for (let guard = 0; guard < 1e6; guard++) {
    const status = machine.step();
    if (status === lab.Status.WAITING_INPUT) {
      out += `${inputs[0]}\n`;
      machine.provideInput(inputs.shift());
    } else if (status !== lab.Status.RUNNING) {
      return { out, machine, trace, program };
    }
  }
  throw new Error('program did not finish');
}

/** Builds source from lines. */
const src = (...lines) => lines.join('\n');

function diagnosticsFor(code, options = {}) {
  return lab.parseProgram(code, options).diagnostics.map((d) => d.message);
}

test('standard arithmetic and output instructions', () => {
  const { out, machine } = run(src(
    '        LOAD    10',
    '        ADD     5',
    '        SUBTRACT 3',
    '        MULTIPLY 4',
    '        STORE   X',
    '        OUT',
    '        LINE',
    '        PRINT   "X IS "',
    '        LOAD    X',
    '        DIVIDE  5',
    '        OUT',
    '        HALT',
  ));
  assert.equal(out, '48\nX IS 9');
  assert.equal(machine.status, lab.Status.HALTED);
  assert.equal(machine.variables.get('X'), 48);
});

test('IN reads DATA values in order and fails when exhausted', () => {
  const ok = run(src('        IN', '        OUT', '        IN', '        OUT'), { data: '3\n  -4  ' });
  assert.equal(ok.out, '3-4');
  assert.equal(ok.machine.status, lab.Status.ENDED);

  const bad = run(src('        IN', '        IN'), { data: '1' });
  assert.equal(bad.machine.status, lab.Status.ERROR);
  assert.match(bad.machine.error.message, /No more DATA/);
  assert.equal(bad.machine.error.lineNumber, 2);
});

test('jumps: JUMP, JIZERO and JINEG', () => {
  const { out } = run(src(
    '        LOAD    -1',
    '        JINEG   NEG',
    '        PRINT   "NOT REACHED"',
    'NEG     PRINT   "NEG "',
    '        LOAD    0',
    '        JIZERO  ZERO',
    '        PRINT   "NOT REACHED"',
    'ZERO    PRINT   "ZERO "',
    '        JUMP    END',
    '        PRINT   "NOT REACHED"',
    'END     HALT',
  ));
  assert.equal(out, 'NEG ZERO ');
});

test('DIVIDE truncates toward zero; MODULO uses floor semantics', () => {
  const div = (a, b) => run(src(`        LOAD    ${a}`, `        DIVIDE  ${b}`, '        OUT')).out;
  const mod = (a, b) => run(src(`        LOAD    ${a}`, `        MODULO  ${b}`, '        OUT'), { plus: true }).out;
  assert.equal(div(7, 2), '3');
  assert.equal(div(-7, 2), '-3');
  assert.equal(div(7, -2), '-3');
  assert.equal(div(-1, 2), '0');
  assert.equal(mod(7, 3), '1');
  assert.equal(mod(-7, 2), '1');
  assert.equal(mod(7, -2), '-1');
  assert.equal(mod(-4, 2), '0');
});

test('division by zero is a runtime error', () => {
  const { machine } = run(src('        LOAD    1', '        DIVIDE  0'));
  assert.equal(machine.status, lab.Status.ERROR);
  assert.match(machine.error.message, /Division by zero/);
  const modulo = run(src('        LOAD    1', '        MODULO  Z'), { plus: true });
  assert.match(modulo.machine.error.message, /Division by zero/);
});

test('accumulator overflow is detected', () => {
  const { machine } = run(src('        LOAD    8388607', '        ADD     1'));
  assert.equal(machine.status, lab.Status.ERROR);
  assert.match(machine.error.message, /overflow/);
  assert.equal(run(src('        LOAD    -8388608', '        OUT')).out, '-8388608');
  assert.deepEqual(diagnosticsFor('        LOAD    8388608'), ['Value out of range (-8388608 to 8388607)']);
});

test('variables start at zero and are listed in order of first use', () => {
  const { program, out } = run(src('        LOAD    B', '        ADD     A', '        STORE   C', '        OUT'));
  assert.deepEqual(program.variables, ['B', 'A', 'C']);
  assert.equal(out, '0');
});

test('PRINT keeps internal spacing and ignores trailing comments', () => {
  assert.equal(run('        PRINT   "A   B"   TRAILING COMMENT').out, 'A   B');
  assert.equal(run('        PRINT   ""').out, '');
  assert.deepEqual(diagnosticsFor('        PRINT   "OOPS'), ['Unterminated string']);
  assert.deepEqual(diagnosticsFor('        PRINT   HELLO'), ['PRINT needs a "string" operand']);
});

test('text after an operand is treated as a comment', () => {
  assert.equal(run('        LOAD    5 THE VALUE FIVE\n        OUT').out, '5');
});

test('comments, blank lines and the data section are handled', () => {
  const program = lab.parseProgram(src(
    '* COMMENT',
    '(ANOTHER COMMENT',
    '',
    '        HALT',
    '%',
    '1 2 3',
    '*',
  ));
  assert.equal(program.lines.length, 1);
  assert.equal(program.dataSectionLine, 5);
  assert.equal(program.lineInfo[5].kind, 'data');
});

test('syntax errors are all reported with line numbers', () => {
  const program = lab.parseProgram(src(
    '        LOD     5',
    'TOOLONGL LOAD   1',
    '        STORE   5',
    '        JUMP    NOWAY',
    '        LOAD',
    'LOOP    HALT',
    'LOOP    HALT',
    '        ADD     1X',
  ));
  assert.deepEqual(program.diagnostics.map((d) => [d.line, d.message]), [
    [1, 'Illegal instruction "LOD"'],
    [2, 'Illegal label "TOOLONGL"; use 1-6 letters/digits, starting with a letter'],
    [3, 'STORE needs a variable name (1-6 letters/digits, starting with a letter)'],
    [4, 'Undefined label "NOWAY"'],
    [5, 'LOAD needs an operand'],
    [7, 'Duplicate label "LOOP" (first defined at line 6)'],
    [8, 'Illegal operand "1X"'],
  ]);
});

test('a label on its own is an error', () => {
  assert.deepEqual(diagnosticsFor('LOOP'), ['Missing instruction']);
});

test('Plus instructions require Plus mode', () => {
  assert.deepEqual(diagnosticsFor('        PUSH'), ['PUSH is a "Plus" instruction; enable Plus mode to use it']);
  assert.deepEqual(diagnosticsFor('        PUSH', { plus: true }), []);
  // In standard mode, Plus mnemonics are ordinary identifiers.
  assert.deepEqual(diagnosticsFor('        LOAD    PUSH'), []);
  assert.deepEqual(diagnosticsFor('        LOAD    PUSH', { plus: true }), ['Illegal operand "PUSH"']);
});

test('TEXT and CARD formats (README example)', () => {
  const spaced = '        SUBTRACT 10';
  const packed = '        SUBTRACT10';
  assert.deepEqual(diagnosticsFor(spaced, { format: 'text' }), []);
  assert.equal(diagnosticsFor(packed, { format: 'text' }).length, 1);
  assert.deepEqual(diagnosticsFor(packed, { format: 'card' }), []);
  assert.equal(lab.parseProgram(packed, { format: 'card' }).lines[0].operand, 10);

  // Instructions outside columns 9-16 fail in CARD format.
  assert.equal(diagnosticsFor('    LOAD    5', { format: 'card' }).length, 1);
  assert.equal(diagnosticsFor('    LOAD    5', { format: 'text' }).length, 0);
});

test('CARD format labels and strings', () => {
  const { out } = run(src(
    'START   PRINT   "HI THERE"',
    '        JUMP    END',
    'END     HALT',
  ), { format: 'card' });
  assert.equal(out, 'HI THERE');
});

test('Plus: stack, subroutines, INC/DEC', () => {
  const { out, machine } = run(src(
    '        LOAD    1',
    '        PUSH',
    '        INC',
    '        PUSH',
    '        JUMPSR  SHOW',
    '        DEC',
    '        DEC',
    '        OUT',
    '        HALT',
    'SHOW    POP',
    '        OUT',
    '        POP',
    '        OUT',
    '        RETURN',
  ), { plus: true });
  assert.equal(out, '21-1');
  assert.deepEqual(machine.stack, []);
  assert.deepEqual(machine.callStack, []);
});

test('Plus: conditional subroutine calls', () => {
  const { out } = run(src(
    '        LOAD    0',
    '        JSIZERO Z',
    '        LOAD    -2',
    '        JSINEG  N',
    '        LOAD    3',
    '        JSINEG  N',
    '        JSIZERO Z',
    '        HALT',
    'Z       PRINT   "Z"',
    '        RETURN',
    'N       PRINT   "N"',
    '        RETURN',
  ), { plus: true });
  assert.equal(out, 'ZN');
});

test('Plus: stack and call-stack underflow errors', () => {
  assert.match(run('        POP', { plus: true }).machine.error.message, /STACK is empty/);
  assert.match(run('        RETURN', { plus: true }).machine.error.message, /RETURN without/);
});

test('Plus: RANDOM is inclusive and rejects negative ranges', () => {
  const low = run(src('        RANDOM  6', '        OUT'), { plus: true, random: () => 0 });
  const high = run(src('        RANDOM  6', '        OUT'), { plus: true, random: () => 0.9999999 });
  assert.equal(low.out, '0');
  assert.equal(high.out, '6');
  assert.match(run('        RANDOM  -1', { plus: true }).machine.error.message, /negative/);
});

test('Plus: OUTCHAR outputs characters and newlines', () => {
  const { out } = run(src(
    '        LOAD    72', '        OUTCHAR', '        LOAD    10', '        OUTCHAR',
    '        LOAD    105', '        OUTCHAR',
  ), { plus: true });
  assert.equal(out, 'H\ni');
  assert.match(run(src('        LOAD    -1', '        OUTCHAR'), { plus: true }).machine.error.message, /character/);
});

test('Plus: INPUTN waits for input', () => {
  const program = lab.parseProgram(src('        INPUTN', '        ADD     1', '        OUT'), { plus: true });
  let out = '';
  const machine = new lab.Machine({ write: (t) => { out += t; } });
  machine.load(program, []);
  assert.equal(machine.step(), lab.Status.WAITING_INPUT);
  assert.equal(machine.step(), lab.Status.WAITING_INPUT, 'step() does nothing while waiting');
  assert.throws(() => machine.provideInput('abc'), RangeError);
  assert.equal(machine.provideInput('41'), lab.Status.RUNNING);
  machine.step();
  machine.step();
  assert.equal(out, '42');
  assert.equal(machine.status, lab.Status.ENDED);
});

test('reset restores the initial state', () => {
  const { machine } = run(src('        IN', '        STORE   A', '        OUT'), { data: '9' });
  machine.reset();
  assert.equal(machine.acc, 0);
  assert.equal(machine.dataPtr, 0);
  assert.equal(machine.variables.get('A'), 0);
  assert.equal(machine.status, lab.Status.READY);
});

test('trace records describe the line about to execute', () => {
  const { trace } = run(src('LOOP    LOAD    5', '        OUT'));
  assert.deepEqual(trace.map((r) => [r.step, r.lineNumber, r.label, r.mnemonic, r.operand, r.acc]), [
    [1, 1, 'LOOP', 'LOAD', '5', 0],
    [2, 2, '', 'OUT', '', 5],
  ]);
  assert.match(lab.formatTrace(trace[1], false), /L2 .*Acc +5 +None +-> +OUT/);
});

test('parseData reports non-integer and out-of-range values', () => {
  const result = lab.parseData('1 2\nX 3\n* END\n9999999999');
  assert.deepEqual(result.values, [1, 2, 3]);
  assert.deepEqual(result.diagnostics.map((d) => d.line), [2, 4]);
});

test('.ces files split into code and data, and join back', () => {
  const file = '* PROG\n        IN\n        OUT\n%\n1 2\n3\n*\n';
  const parts = lab.splitCesFile(file);
  assert.equal(parts.code, '* PROG\n        IN\n        OUT');
  assert.equal(parts.data, '1 2\n3');
  assert.equal(lab.joinCesFile(parts.code, parts.data), file);
  assert.deepEqual(lab.splitCesFile('        HALT\n\n'), { code: '        HALT', data: '' });
  assert.equal(lab.joinCesFile('        HALT', ''), '        HALT\n%\n*\n');
});

test('normalizeCase upper-cases code but not strings or comments', () => {
  assert.equal(lab.normalizeCase('loop    print   "Hello" done\n* a comment'),
    'LOOP    PRINT   "Hello" DONE\n* a comment');
  assert.equal(lab.expandTabs('A\tLOAD\t5'), 'A       LOAD    5');
});

test('new instructions can be registered', () => {
  lab.defineInstruction('TESTSQ', lab.OpType.NONE, true, 'Squares the ACCUMULATOR (test only)',
    (m) => { m.acc *= m.acc; });
  try {
    assert.equal(run(src('        LOAD    -7', '        TESTSQ', '        OUT'), { plus: true }).out, '49');
  } finally {
    lab.INSTRUCTIONS.delete('TESTSQ');
  }
});

const EXPECTED_OUTPUT = {
  hello: 'HELLO, WORLD!\n',
  count: '1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n',
  sum: 'THE TOTAL IS 54\n',
  times: Array.from({ length: 12 }, (_, i) => `${i + 1} X 7 = ${(i + 1) * 7}\n`).join(''),
  divide: '17 / 5 = 3 REMAINDER 2\n100 / 7 = 14 REMAINDER 2\n-17 / 5 = -3 REMAINDER -2\n',
  card: '5\n4\n3\n2\n1\nLIFT OFF!\n',
  stack: '5\n4\n3\n2\n1\n',
  subroutine: 'THE SQUARE OF 3 IS 9\nTHE SQUARE OF 12 IS 144\nTHE SQUARE OF -5 IS 25\n',
  fizzbuzz: '1\n2\nFIZZ\n4\nBUZZ\nFIZZ\n7\n8\nFIZZ\nBUZZ\n11\nFIZZ\n13\n14\nFIZZBUZZ\n',
  alphabet: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ\n',
  dice: '1 1 1 1 1 1 1 1 1 1 \n',
  input: 'ENTER A NUMBER (0 TO STOP): 21\nDOUBLED IS 42\nENTER A NUMBER (0 TO STOP): -4\nDOUBLED IS -8\n'
    + 'ENTER A NUMBER (0 TO STOP): 0\nBYE\n',
  // RANDOM returns 0, so the hole is 7 positions away; a shot of 21 goes out
  // of bounds, and -4 declines another game.
  golf: [
    'Play GOLF!',
    '',
    'Sink the ball in the hole WITHOUT overshooting it and going out of bounds!',
    '',
    'Stroke #0',
    '',
    'O       <',
    '^       |',
    '^o      |',
    `${'#'.repeat(8)} ${'#'.repeat(71)}`,
    '',
    'Enter shot power: 21',
    '',
    '',
    'Stroke #1',
    '',
    'O       <',
    '^       |',
    '^                     o |',
    `${'#'.repeat(8)} ${'#'.repeat(71)}`,
    '',
    'You hit the ball OUT of BOUNDS!  You LOSE!!',
    '',
    'Play Again? (0 = Yes; any other number = No) -4',
    '',
  ].join('\n'),
};

for (const example of lab.EXAMPLES) {
  test(`example: ${example.name}`, () => {
    assert.ok(example.id in EXPECTED_OUTPUT, `expected output defined for ${example.id}`);
    const { out, machine } = run(example.code, {
      data: example.data,
      plus: example.plus,
      format: example.format,
      inputs: [21, -4, 0],
      random: () => 0,
    });
    assert.equal(machine.status, lab.Status.HALTED);
    assert.equal(out, EXPECTED_OUTPUT[example.id]);
  });
}

test('EXAMPLES in cesil-lab.js match examples/ (run ./update_examples.sh)', () => {
  const { execFileSync } = require('node:child_process');
  const path = require('node:path');
  const script = path.join(__dirname, '..', 'update_examples.sh');
  assert.doesNotThrow(() => execFileSync(script, ['--check'], { stdio: 'pipe' }));
});

test('the CARD example does not parse in TEXT format', () => {
  const card = lab.EXAMPLES.find((e) => e.id === 'card');
  assert.ok(diagnosticsFor(card.code, { format: 'text' }).length > 0);
});
