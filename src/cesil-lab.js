/*
 * CESIL Lab - Write, run and explore CESIL programs in a browser.
 *
 * CESIL: Computer Education in Schools Instruction Language, with optional
 * "Plus" extensions (stack, subroutines, MODULO, RANDOM, OUTCHAR, INPUTN,
 * INC and DEC).
 *
 * Copyright (C) 2026, Ian Michael Dunmore
 * License: https://github.com/idunmore/cesil-lab/blob/main/LICENSE
 *
 * This file has three sections:
 *
 *   1. ENGINE   - Parser, instruction registry and virtual machine.  It has
 *                 no DOM dependencies, so it also runs under Node.js (tests).
 *   2. EXAMPLES - Built-in example programs.
 *   3. UI       - Editor, console, state view, run controls and persistence.
 *
 * NOTE: build.sh inlines this file into a <script> element, so it must never
 * contain a literal closing script tag or an HTML comment opener.
 */

'use strict';

// ===========================================================================
// 1. ENGINE
// ===========================================================================

// CESIL identifiers/labels: up to 6 uppercase alphanumerics, starting with a
// letter (e.g. A12345).
const IDENTIFIER_PATTERN = /^[A-Z][A-Z0-9]{0,5}$/;
const INTEGER_PATTERN = /^[+-]?\d+$/;

// CESIL integers are signed 24-bit values.
const VALUE_MAX = 8388607;
const VALUE_MIN = -8388608;

// Comments begin with "*" (which also covers "**" and "*C") or "(".
const COMMENT_PREFIXES = ['*', '('];

// The data section starts with "%"; the listing is terminated with "*".
const START_DATA_SECTION = '%';
const END_FILE = '*';

// Coding sheet ("card") column positions (zero-based).
const LABEL_COL_START = 0;
const INSTRUCTION_COL_START = 8;
const OPERAND_COL_START = 16;

// Safety limit for the data and subroutine stacks.
const MAX_STACK_DEPTH = 65536;

/** Operand types an instruction accepts. */
const OpType = Object.freeze({
  NONE: 'none',               // No operand
  LABEL: 'label',             // A label to jump to
  LITERAL: 'literal',         // A "quoted string" (PRINT)
  LITERAL_VAR: 'literal-var', // An integer literal or a variable
  VAR: 'var',                 // A variable
});

/** Machine execution states. */
const Status = Object.freeze({
  READY: 'ready',
  RUNNING: 'running',
  WAITING_INPUT: 'waiting-input',
  HALTED: 'halted',
  ENDED: 'ended',
  ERROR: 'error',
});

/** CESIL syntax or runtime error. */
class CesilError extends Error {
  constructor(lineNumber, message, code) {
    super(message);
    this.name = 'CesilError';
    this.lineNumber = lineNumber;
    this.code = code;
  }

  toString() {
    const code = this.code === undefined || this.code === null ? '' : `: ${this.code}`;
    return `Error: ${this.message} at line ${this.lineNumber}${code}`;
  }
}

// ---------------------------------------------------------------------------
// Instruction registry
//
// Every CESIL instruction is declared with defineInstruction().  The parser,
// syntax highlighter and in-page instruction reference all read this
// registry, so adding an instruction requires no other changes.
//
// "execute" receives the Machine.  Commonly used members:
//   m.acc             - ACCUMULATOR value
//   m.line.operand    - operand of the current line (number or name)
//   m.operandValue()  - resolves a LITERAL_VAR operand to its value
//   m.variables       - Map of variable name -> value
//   m.data, m.dataPtr - DATA values and index of the next one
//   m.stack           - "Plus" STACK (array; top is the last element)
//   m.jump(label)     - transfer execution to a label
//   m.callSubroutine(label)
//   m.halted = true   - stop after this instruction
//   m.write(text), m.newline(), m.requestInput()
//   throw m.runtimeError(message, code) - raise a runtime error
// ---------------------------------------------------------------------------

const INSTRUCTIONS = new Map();

/**
 * Registers a CESIL instruction.
 * @param {string} mnemonic     CESIL instruction name, e.g. "LOAD"
 * @param {string} opType       One of OpType
 * @param {boolean} isPlus      true for "Plus" extension instructions
 * @param {string} description  Shown in the instruction reference
 * @param {function(Machine)} execute
 */
function defineInstruction(mnemonic, opType, isPlus, description, execute) {
  INSTRUCTIONS.set(mnemonic, Object.freeze({ mnemonic, opType, isPlus, description, execute }));
}

/** Returns the instruction for "word" if it is available in this mode. */
function lookupInstruction(word, plus) {
  const instruction = INSTRUCTIONS.get(word);
  return instruction && (plus || !instruction.isPlus) ? instruction : null;
}

/** Instructions (in the current mode) are reserved and not identifiers. */
function isLegalIdentifier(word, plus) {
  return IDENTIFIER_PATTERN.test(word) && !lookupInstruction(word, plus);
}

function isLegalInteger(value) {
  return Number.isInteger(value) && value >= VALUE_MIN && value <= VALUE_MAX;
}

/** Parses a CESIL integer literal; returns null if it is not legal. */
function parseInteger(text) {
  if (!INTEGER_PATTERN.test(text)) return null;
  const value = Number(text);
  return isLegalInteger(value) ? value : null;
}

/** Modulo with the sign of the divisor (Python "%" semantics). */
function floorMod(a, b) {
  return (((a % b) + b) % b) + 0;
}

// Standard CESIL instructions

defineInstruction('HALT', OpType.NONE, false,
  'Halts program execution',
  (m) => { m.halted = true; });

defineInstruction('IN', OpType.NONE, false,
  'Inputs the next DATA item and puts it in the ACCUMULATOR',
  (m) => {
    if (m.dataPtr >= m.data.length) throw m.runtimeError('No more DATA values to read');
    m.acc = m.data[m.dataPtr++];
  });

defineInstruction('OUT', OpType.NONE, false,
  'Outputs the ACCUMULATOR value, without ending the LINE',
  (m) => { m.write(String(m.acc)); });

defineInstruction('LOAD', OpType.LITERAL_VAR, false,
  'Loads the value of the OPERAND (LITERAL or VARIABLE) into the ACCUMULATOR',
  (m) => { m.acc = m.operandValue(); });

defineInstruction('STORE', OpType.VAR, false,
  'Stores the value of the ACCUMULATOR in a VARIABLE',
  (m) => { m.variables.set(m.line.operand, m.acc); });

defineInstruction('LINE', OpType.NONE, false,
  'Moves to a new LINE',
  (m) => { m.newline(); });

defineInstruction('PRINT', OpType.LITERAL, false,
  'Prints a "LITERAL" string on the current LINE',
  (m) => { m.write(m.line.operand); });

defineInstruction('ADD', OpType.LITERAL_VAR, false,
  'Adds the OPERAND to the ACCUMULATOR',
  (m) => { m.acc += m.operandValue(); });

defineInstruction('SUBTRACT', OpType.LITERAL_VAR, false,
  'Subtracts the OPERAND from the ACCUMULATOR',
  (m) => { m.acc -= m.operandValue(); });

defineInstruction('MULTIPLY', OpType.LITERAL_VAR, false,
  'Multiplies the ACCUMULATOR by the OPERAND',
  (m) => { m.acc *= m.operandValue(); });

defineInstruction('DIVIDE', OpType.LITERAL_VAR, false,
  'Divides the ACCUMULATOR by the OPERAND (integer result, truncated toward zero)',
  (m) => {
    const divisor = m.operandValue();
    if (divisor === 0) throw m.runtimeError('Division by zero');
    m.acc = Math.trunc(m.acc / divisor);
  });

defineInstruction('JUMP', OpType.LABEL, false,
  'Jumps to the INSTRUCTION at LABEL',
  (m) => { m.jump(m.line.operand); });

defineInstruction('JIZERO', OpType.LABEL, false,
  'Jumps to the INSTRUCTION at LABEL if the ACCUMULATOR is ZERO',
  (m) => { if (m.acc === 0) m.jump(m.line.operand); });

defineInstruction('JINEG', OpType.LABEL, false,
  'Jumps to the INSTRUCTION at LABEL if the ACCUMULATOR is NEGATIVE',
  (m) => { if (m.acc < 0) m.jump(m.line.operand); });

// CESIL "Plus" instructions

defineInstruction('MODULO', OpType.LITERAL_VAR, true,
  'Modulo division of the ACCUMULATOR by the OPERAND; ACCUMULATOR = REMAINDER',
  (m) => {
    const divisor = m.operandValue();
    if (divisor === 0) throw m.runtimeError('Division by zero');
    m.acc = floorMod(m.acc, divisor);
  });

defineInstruction('RETURN', OpType.NONE, true,
  'Returns from a SUBROUTINE to the INSTRUCTION after JUMPSR/JSIZERO/JSINEG',
  (m) => {
    if (m.callStack.length === 0) throw m.runtimeError('RETURN without a subroutine call');
    // Resume at the calling instruction; the normal advance moves past it.
    m.ip = m.callStack.pop();
  });

defineInstruction('JUMPSR', OpType.LABEL, true,
  'Jumps to the SUBROUTINE at LABEL',
  (m) => { m.callSubroutine(m.line.operand); });

defineInstruction('JSIZERO', OpType.LABEL, true,
  'Jumps to the SUBROUTINE at LABEL if the ACCUMULATOR is ZERO',
  (m) => { if (m.acc === 0) m.callSubroutine(m.line.operand); });

defineInstruction('JSINEG', OpType.LABEL, true,
  'Jumps to the SUBROUTINE at LABEL if the ACCUMULATOR is NEGATIVE',
  (m) => { if (m.acc < 0) m.callSubroutine(m.line.operand); });

defineInstruction('POP', OpType.NONE, true,
  'Pops the top value off the STACK and into the ACCUMULATOR',
  (m) => {
    if (m.stack.length === 0) throw m.runtimeError('STACK is empty');
    m.acc = m.stack.pop();
  });

defineInstruction('PUSH', OpType.NONE, true,
  'Pushes the ACCUMULATOR value onto the top of the STACK',
  (m) => {
    if (m.stack.length >= MAX_STACK_DEPTH) throw m.runtimeError('STACK overflow');
    m.stack.push(m.acc);
  });

defineInstruction('RANDOM', OpType.LITERAL_VAR, true,
  'Sets the ACCUMULATOR to a RANDOM number from 0 to the OPERAND (inclusive)',
  (m) => {
    const max = m.operandValue();
    if (max < 0) throw m.runtimeError('RANDOM range cannot be negative', max);
    m.acc = Math.floor(m.random() * (max + 1));
  });

defineInstruction('OUTCHAR', OpType.NONE, true,
  'Prints the ASCII character for the value of the ACCUMULATOR',
  (m) => {
    if (m.acc === 10) {
      m.newline();
    } else if (m.acc < 0 || m.acc > 0x10FFFF) {
      throw m.runtimeError('Not a valid character code', m.acc);
    } else {
      m.write(String.fromCodePoint(m.acc));
    }
  });

defineInstruction('INPUTN', OpType.NONE, true,
  'Takes CONSOLE input of an INTEGER and stores it in the ACCUMULATOR',
  (m) => { m.requestInput(); });

defineInstruction('INC', OpType.NONE, true,
  'Increments the ACCUMULATOR by 1',
  (m) => { m.acc += 1; });

defineInstruction('DEC', OpType.NONE, true,
  'Decrements the ACCUMULATOR by 1',
  (m) => { m.acc -= 1; });

// ---------------------------------------------------------------------------
// Source helpers
// ---------------------------------------------------------------------------

const LINE_BREAK = /\r\n|\r|\n/;

function isBlank(line) {
  return line.trim().length === 0;
}

function isComment(line) {
  const text = line.trimStart();
  return text.length > 0 && COMMENT_PREFIXES.includes(text[0]);
}

function isDataStart(line) {
  return line.startsWith(START_DATA_SECTION);
}

/** Finds the next whitespace-delimited word at or after "from". */
function findWord(raw, from) {
  const pattern = /\S+/g;
  pattern.lastIndex = from;
  const match = pattern.exec(raw);
  return match ? { text: match[0], start: match.index, end: match.index + match[0].length } : null;
}

/** Returns the trimmed text in columns [start, end), with its position. */
function fieldAt(raw, start, end) {
  const slice = raw.slice(start, end);
  const text = slice.trim();
  if (!text) return null;
  const offset = start + slice.indexOf(text);
  return { text, start: offset, end: offset + text.length };
}

/** Upper-cases a line, except within "strings" and comment lines. */
function normalizeLineCase(line) {
  if (isComment(line)) return line;
  let result = '';
  let inString = false;
  for (const ch of line) {
    if (ch === '"') inString = !inString;
    const upper = ch.toUpperCase();
    result += inString || upper.length !== 1 ? ch : upper;
  }
  return result;
}

/** Upper-cases CESIL source, preserving strings and comments. */
function normalizeCase(text) {
  return text.split(LINE_BREAK).map(normalizeLineCase).join('\n');
}

/** Expands tabs to 8-column stops (the coding sheet's LABEL/INSTRUCTION width). */
function expandTabs(text) {
  return text.split(LINE_BREAK).map((line) => {
    let result = '';
    for (const ch of line) {
      result += ch === '\t' ? ' '.repeat(8 - (result.length % 8)) : ch;
    }
    return result;
  }).join('\n');
}

/** True if the text contains a "%" data section line. */
function hasDataSection(text) {
  return text.split(LINE_BREAK).some(isDataStart);
}

/** Splits a combined .ces listing into its code and data sections. */
function splitCesFile(text) {
  const lines = text.split(LINE_BREAK);
  const dataIndex = lines.findIndex(isDataStart);
  if (dataIndex < 0) return { code: text.replace(/\s+$/, ''), data: '' };

  const dataLines = lines.slice(dataIndex + 1);
  // Drop trailing blank lines and the "*" end-of-listing marker(s).
  while (dataLines.length) {
    const last = dataLines[dataLines.length - 1];
    if (isBlank(last) || last.startsWith(END_FILE)) dataLines.pop();
    else break;
  }
  return {
    code: lines.slice(0, dataIndex).join('\n').replace(/\s+$/, ''),
    data: dataLines.join('\n'),
  };
}

/** Combines code and data into a .ces listing. */
function joinCesFile(code, data) {
  const dataText = data.replace(/\s+$/, '');
  return `${code.replace(/\s+$/, '')}\n${START_DATA_SECTION}\n${dataText}${dataText ? '\n' : ''}${END_FILE}\n`;
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

const LABEL_RULE = '1-6 letters/digits, starting with a letter';
const CARD_HINT = ' (CARD format: labels in columns 1-8, instructions in 9-16, operands from 17)';

/**
 * Parses CESIL source.
 * @param {string} source
 * @param {{plus?: boolean, format?: 'text'|'card'}} options
 * @returns {{lines: object[], labels: Map<string, number>, variables: string[],
 *            diagnostics: object[], lineInfo: object[], dataSectionLine: number,
 *            plus: boolean, format: string}}
 *   lines       - executable instructions, in order
 *   labels      - label -> index into "lines"
 *   diagnostics - {line, start, end, message} for every error found
 *   lineInfo    - per source line: {kind, tokens: [{start, end, type, message?}]}
 */
function parseProgram(source, options = {}) {
  const plus = Boolean(options.plus);
  const format = options.format === 'card' ? 'card' : 'text';
  const program = {
    plus, format,
    lines: [],
    labels: new Map(),
    variables: [],
    diagnostics: [],
    lineInfo: [],
    dataSectionLine: 0,
  };
  const variables = new Set();
  const labelLines = new Map();
  const labelRefs = [];
  let inData = false;

  String(source).split(LINE_BREAK).forEach((raw, index) => {
    const lineNumber = index + 1;
    const info = { kind: 'blank', tokens: [] };
    program.lineInfo.push(info);

    if (inData) {
      info.kind = 'data';
      if (!isBlank(raw)) info.tokens.push({ start: 0, end: raw.length, type: 'data' });
      return;
    }
    if (isBlank(raw)) return;
    if (isComment(raw)) {
      info.kind = 'comment';
      info.tokens.push({ start: raw.length - raw.trimStart().length, end: raw.length, type: 'comment' });
      return;
    }
    if (isDataStart(raw)) {
      inData = true;
      program.dataSectionLine = lineNumber;
      info.kind = 'data';
      info.tokens.push({ start: 0, end: raw.length, type: 'data' });
      return;
    }

    info.kind = 'code';
    const result = parseCodeLine(raw, lineNumber, info, program, format);

    if (result.label) {
      if (labelLines.has(result.label.text)) {
        markError(program, info, lineNumber, result.label.token,
          `Duplicate label "${result.label.text}" (first defined at line ${labelLines.get(result.label.text)})`);
        result.code = null;
      } else {
        labelLines.set(result.label.text, lineNumber);
        program.labels.set(result.label.text, program.lines.length);
      }
    }
    if (!result.code) return;

    const code = result.code;
    if (code.operandType === 'variable') variables.add(code.operand);
    if (code.operandType === 'label') labelRefs.push({ name: code.operand, lineNumber, info, token: result.operandToken });
    program.lines.push(code);
  });

  // Every jump target must exist.
  for (const ref of labelRefs) {
    if (!labelLines.has(ref.name)) {
      markError(program, ref.info, ref.lineNumber, ref.token, `Undefined label "${ref.name}"`);
    }
  }

  program.variables = [...variables];
  program.diagnostics.sort((a, b) => a.line - b.line || a.start - b.start);
  return program;
}

/** Turns an existing token into an error and records a diagnostic. */
function markError(program, info, lineNumber, token, message) {
  token.type = 'error';
  token.message = message;
  program.diagnostics.push({ line: lineNumber, start: token.start, end: token.end, message });
}

/** Parses one line of code; returns {code, label, operandToken}. */
function parseCodeLine(raw, lineNumber, info, program, format) {
  const plus = program.plus;
  const result = { code: null, label: null, operandToken: null };
  const addToken = (span, type) => {
    const token = { start: span.start, end: span.end, type };
    info.tokens.push(token);
    return token;
  };
  const fail = (span, message) => {
    const token = addToken(span, 'error');
    markError(program, info, lineNumber, token, message + (format === 'card' ? CARD_HINT : ''));
    return result;
  };

  // Locate the LABEL and INSTRUCTION fields.
  let labelField;
  let instrField;
  let operandFrom;
  if (format === 'card') {
    labelField = fieldAt(raw, LABEL_COL_START, INSTRUCTION_COL_START);
    instrField = fieldAt(raw, INSTRUCTION_COL_START, OPERAND_COL_START);
    operandFrom = OPERAND_COL_START;
  } else {
    // TEXT format: words separated by whitespace.  The first word is a label
    // unless it is an instruction (or is indented and nothing else fits).
    const first = findWord(raw, 0);
    const second = findWord(raw, first.end);
    if (INSTRUCTIONS.has(first.text)) {
      instrField = first;
    } else if (second && INSTRUCTIONS.has(second.text)) {
      labelField = first;
      instrField = second;
    } else if (/^\s/.test(raw) || !IDENTIFIER_PATTERN.test(first.text)) {
      instrField = first;
    } else {
      labelField = first;
      instrField = second;
    }
    operandFrom = instrField ? instrField.end : raw.length;
  }

  // LABEL
  if (labelField) {
    if (!isLegalIdentifier(labelField.text, plus)) {
      return fail(labelField, `Illegal label "${labelField.text}"; use ${LABEL_RULE}`);
    }
    result.label = { text: labelField.text, token: addToken(labelField, 'label') };
  }

  // INSTRUCTION
  if (!instrField) {
    const rest = findWord(raw, labelField ? labelField.end : 0);
    return fail(rest || labelField, 'Missing instruction');
  }
  const instruction = INSTRUCTIONS.get(instrField.text);
  if (!instruction) {
    return fail(instrField, `Illegal instruction "${instrField.text}"`);
  }
  if (instruction.isPlus && !plus) {
    const span = addToken(instrField, 'instruction-plus');
    markError(program, info, lineNumber, span,
      `${instruction.mnemonic} is a "Plus" instruction; enable Plus mode to use it`);
    return result;
  }
  addToken(instrField, instruction.isPlus ? 'instruction-plus' : 'instruction');

  // OPERAND
  let operand = null;
  let operandType = null;
  let restFrom = operandFrom;

  if (instruction.opType === OpType.LITERAL) {
    const quote = raw.indexOf('"', operandFrom);
    const word = findWord(raw, operandFrom);
    if (quote < 0) {
      return fail(word || instrField, `${instruction.mnemonic} needs a "string" operand`);
    }
    if (word && word.start < quote) {
      return fail({ start: word.start, end: quote }, `${instruction.mnemonic} needs a "string" operand`);
    }
    const close = raw.lastIndexOf('"');
    if (close === quote) {
      return fail({ start: quote, end: raw.length }, 'Unterminated string');
    }
    operand = raw.slice(quote + 1, close);
    operandType = 'string';
    result.operandToken = addToken({ start: quote, end: close + 1 }, 'string');
    restFrom = close + 1;
  } else if (instruction.opType !== OpType.NONE) {
    const word = findWord(raw, operandFrom);
    if (!word) {
      return fail(instrField, `${instruction.mnemonic} needs an operand`);
    }
    if (instruction.opType === OpType.LABEL) {
      if (!isLegalIdentifier(word.text, plus)) {
        return fail(word, `Illegal label "${word.text}"; use ${LABEL_RULE}`);
      }
      operand = word.text;
      operandType = 'label';
      result.operandToken = addToken(word, 'label-ref');
    } else if (isLegalIdentifier(word.text, plus)) {
      operand = word.text;
      operandType = 'variable';
      result.operandToken = addToken(word, 'variable');
    } else if (instruction.opType === OpType.VAR) {
      return fail(word, `${instruction.mnemonic} needs a variable name (${LABEL_RULE})`);
    } else if (INTEGER_PATTERN.test(word.text)) {
      operand = parseInteger(word.text);
      if (operand === null) {
        return fail(word, `Value out of range (${VALUE_MIN} to ${VALUE_MAX})`);
      }
      operandType = 'number';
      result.operandToken = addToken(word, 'number');
    } else {
      return fail(word, `Illegal operand "${word.text}"`);
    }
    restFrom = word.end;
  }

  // Anything after the operand is ignored (treated as a comment).
  const rest = findWord(raw, restFrom);
  if (rest) addToken({ start: rest.start, end: raw.length }, 'comment');

  result.code = {
    lineNumber,
    label: result.label ? result.label.text : null,
    mnemonic: instruction.mnemonic,
    instruction,
    operand,
    operandType,
  };
  return result;
}

/**
 * Parses DATA values: whitespace-separated integers.  Comment lines (including
 * the "*" end-of-listing marker) are ignored.
 */
function parseData(text) {
  const values = [];
  const diagnostics = [];
  String(text).split(LINE_BREAK).forEach((raw, index) => {
    if (isBlank(raw) || isComment(raw)) return;
    const pattern = /\S+/g;
    let match;
    while ((match = pattern.exec(raw))) {
      const value = parseInteger(match[0]);
      if (value === null) {
        diagnostics.push({
          line: index + 1, start: match.index, end: match.index + match[0].length,
          message: INTEGER_PATTERN.test(match[0])
            ? `Value out of range (${VALUE_MIN} to ${VALUE_MAX}): ${match[0]}`
            : `Not an integer: ${match[0]}`,
        });
      } else {
        values.push(value);
      }
    }
  });
  return { values, diagnostics };
}

// ---------------------------------------------------------------------------
// Machine
// ---------------------------------------------------------------------------

/**
 * Executes a parsed CESIL program one instruction at a time.
 *
 * The host receives output and trace events:
 *   write(text), newline(), trace(record), random() (optional)
 */
class Machine {
  constructor(host = {}) {
    this.host = host;
    this.random = host.random || Math.random;
    this.program = { lines: [], labels: new Map(), variables: [], diagnostics: [] };
    this.initialData = [];
    this.reset();
  }

  /** Loads a parsed program and its DATA values, and resets the machine. */
  load(program, data = []) {
    if (program.diagnostics && program.diagnostics.length) {
      throw new Error('Cannot load a program that has errors');
    }
    this.program = program;
    this.initialData = data.slice();
    this.reset();
  }

  /** Restores the initial execution state. */
  reset() {
    this.acc = 0;
    this.ip = 0;
    this.dataPtr = 0;
    this.data = this.initialData.slice();
    this.variables = new Map(this.program.variables.map((name) => [name, 0]));
    this.stack = [];
    this.callStack = [];
    this.steps = 0;
    this.line = null;
    this.halted = false;
    this.branched = false;
    this.error = null;
    this.status = this.program.lines.length ? Status.READY : Status.ENDED;
  }

  /** ZERO, NEG or NONE accumulator flag. */
  get flags() {
    if (this.acc === 0) return 'Zero';
    return this.acc < 0 ? 'Neg' : 'None';
  }

  /** The next instruction to execute (null when finished). */
  get nextLine() {
    return this.program.lines[this.ip] || null;
  }

  get isFinished() {
    return this.status === Status.HALTED || this.status === Status.ENDED || this.status === Status.ERROR;
  }

  // --- Services for instructions --------------------------------------

  operandValue() {
    const operand = this.line.operand;
    return typeof operand === 'number' ? operand : (this.variables.get(operand) || 0);
  }

  jump(label) {
    this.ip = this.program.labels.get(label);
    this.branched = true;
  }

  callSubroutine(label) {
    if (this.callStack.length >= MAX_STACK_DEPTH) throw this.runtimeError('Subroutine call stack overflow');
    this.callStack.push(this.ip);
    this.jump(label);
  }

  write(text) {
    if (this.host.write) this.host.write(text);
  }

  newline() {
    if (this.host.newline) this.host.newline();
  }

  requestInput() {
    this.status = Status.WAITING_INPUT;
  }

  runtimeError(message, code) {
    return new CesilError(this.line ? this.line.lineNumber : 0, message, code);
  }

  // --- Execution ------------------------------------------------------

  /** Executes one instruction and returns the resulting status. */
  step() {
    if (this.status === Status.READY) this.status = Status.RUNNING;
    if (this.status !== Status.RUNNING) return this.status;

    const line = this.nextLine;
    if (!line) {
      this.status = Status.ENDED;
      return this.status;
    }
    this.line = line;
    if (this.host.trace) this.host.trace(this.traceRecord());

    try {
      line.instruction.execute(this);
      // INPUTN completes when provideInput() is called.
      if (this.status === Status.WAITING_INPUT) return this.status;
      this.complete();
    } catch (e) {
      this.fail(e);
    }
    return this.status;
  }

  /** Supplies the value for a pending INPUTN and completes it. */
  provideInput(value) {
    if (this.status !== Status.WAITING_INPUT) return this.status;
    const number = typeof value === 'number' ? value : parseInteger(String(value).trim());
    if (number === null || !isLegalInteger(number)) {
      throw new RangeError(`Input must be an integer from ${VALUE_MIN} to ${VALUE_MAX}`);
    }
    this.acc = number;
    this.status = Status.RUNNING;
    try {
      this.complete();
    } catch (e) {
      this.fail(e);
    }
    return this.status;
  }

  /** Post-instruction processing: overflow check, halt, branch, advance. */
  complete() {
    if (Object.is(this.acc, -0)) this.acc = 0;
    if (!isLegalInteger(this.acc)) {
      throw this.runtimeError('Accumulator overflow; value out of range', this.acc);
    }
    this.steps++;
    if (this.halted) {
      this.status = Status.HALTED;
      return;
    }
    if (this.branched) {
      this.branched = false;
    } else {
      this.ip++;
    }
    if (this.ip >= this.program.lines.length) this.status = Status.ENDED;
  }

  fail(e) {
    this.error = e instanceof CesilError
      ? e
      : new CesilError(this.line ? this.line.lineNumber : 0, e && e.message ? e.message : String(e));
    this.status = Status.ERROR;
  }

  /** State of the line ABOUT to execute (like the Python debug output). */
  traceRecord() {
    const line = this.line;
    return {
      step: this.steps + 1,
      lineNumber: line.lineNumber,
      label: line.label || '',
      mnemonic: line.mnemonic,
      operand: line.operandType === 'string' ? `"${line.operand}"` : (line.operand === null ? '' : String(line.operand)),
      acc: this.acc,
      flags: this.flags,
      stackTop: this.stack.length ? this.stack[this.stack.length - 1] : null,
    };
  }

  /** A copy of the visible machine state. */
  snapshot() {
    return {
      status: this.status,
      acc: this.acc,
      flags: this.flags,
      steps: this.steps,
      next: this.isFinished ? null : this.nextLine,
      dataPtr: this.dataPtr,
      data: this.data,
      variables: [...this.variables],
      stack: this.stack.slice(),
      callStack: this.callStack.map((index) => this.program.lines[index].lineNumber),
      error: this.error,
    };
  }
}

/** Formats a trace record as one line of text. */
function formatTrace(record, plus) {
  const top = plus ? `  Top ${String(record.stackTop === null ? 'Empty' : record.stackTop).padStart(8)}` : '';
  return `${String(record.step).padStart(6)}  L${String(record.lineNumber).padEnd(4)}`
    + `  Acc ${String(record.acc).padStart(8)}  ${record.flags.padEnd(4)}${top}`
    + `  -> ${record.label.padEnd(8)}${record.mnemonic.padEnd(8)} ${record.operand}`;
}

// ===========================================================================
// 2. EXAMPLES
// ===========================================================================

// BEGIN GENERATED EXAMPLES: edit examples/ and run ./update_examples.sh
const EXAMPLES = [
  {
    id: 'hello', name: 'Hello, World', plus: false, format: 'text',
    code: [
      '* HELLO WORLD',
      '        PRINT   "HELLO, WORLD!"',
      '        LINE',
      '        HALT',
    ],
    data: [],
  },
  {
    id: 'count', name: 'Count to 10', plus: false, format: 'text',
    code: [
      '* COUNT FROM 1 TO 10',
      '        LOAD    1',
      'LOOP    STORE   N',
      '        OUT',
      '        LINE',
      '        SUBTRACT 10',
      '        JIZERO  DONE',
      '        LOAD    N',
      '        ADD     1',
      '        JUMP    LOOP',
      'DONE    HALT',
    ],
    data: [],
  },
  {
    id: 'sum', name: 'Sum DATA values', plus: false, format: 'text',
    code: [
      '* ADD UP THE DATA VALUES UNTIL A',
      '* NEGATIVE VALUE IS READ',
      '        LOAD    0',
      '        STORE   TOTAL',
      'LOOP    IN',
      '        JINEG   DONE',
      '        ADD     TOTAL',
      '        STORE   TOTAL',
      '        JUMP    LOOP',
      'DONE    PRINT   "THE TOTAL IS "',
      '        LOAD    TOTAL',
      '        OUT',
      '        LINE',
      '        HALT',
    ],
    data: ['12', '7', '30', '5', '-1'],
  },
  {
    id: 'times', name: 'Multiplication table', plus: false, format: 'text',
    code: [
      '* MULTIPLICATION TABLE FOR THE NUMBER',
      '* IN THE DATA SECTION',
      '        IN',
      '        STORE   T',
      '        LOAD    1',
      'LOOP    STORE   N',
      '        OUT',
      '        PRINT   " X "',
      '        LOAD    T',
      '        OUT',
      '        PRINT   " = "',
      '        MULTIPLY N',
      '        OUT',
      '        LINE',
      '        LOAD    N',
      '        ADD     1',
      '        SUBTRACT 13',
      '        JIZERO  DONE',
      '        ADD     13',
      '        JUMP    LOOP',
      'DONE    HALT',
    ],
    data: ['7'],
  },
  {
    id: 'divide', name: 'Quotient and remainder', plus: false, format: 'text',
    code: [
      '* INTEGER DIVISION: QUOTIENT AND REMAINDER',
      '* DATA: PAIRS OF NUMBERS (DIVIDEND, DIVISOR)',
      '* ENDING WITH A ZERO DIVIDEND',
      'LOOP    IN',
      '        JIZERO  DONE',
      '        STORE   A',
      '        IN',
      '        STORE   B',
      '        LOAD    A',
      '        OUT',
      '        PRINT   " / "',
      '        LOAD    B',
      '        OUT',
      '        PRINT   " = "',
      '        LOAD    A',
      '        DIVIDE  B',
      '        OUT',
      '        PRINT   " REMAINDER "',
      '        MULTIPLY B',
      '        STORE   P',
      '        LOAD    A',
      '        SUBTRACT P',
      '        OUT',
      '        LINE',
      '        JUMP    LOOP',
      'DONE    HALT',
    ],
    data: ['17 5', '100 7', '-17 5', '0'],
  },
  {
    id: 'card', name: 'Countdown (CARD format)', plus: false, format: 'card',
    code: [
      '* CARD FORMAT: LABELS IN COLUMNS 1-8, INSTRUCTIONS IN 9-16',
      '* AND OPERANDS FROM COLUMN 17.  "SUBTRACT1" BELOW ONLY WORKS',
      '* IN CARD FORMAT; THERE IS NO SPACE BEFORE ITS OPERAND.',
      '        LOAD    5',
      'LOOP    OUT',
      '        LINE',
      '        SUBTRACT1',
      '        JIZERO  DONE',
      '        JUMP    LOOP',
      'DONE    PRINT   "LIFT OFF!"',
      '        LINE',
      '        HALT',
    ],
    data: [],
  },
  {
    id: 'stack', name: 'Stack (Plus)', plus: true, format: 'text',
    code: [
      '* PUSH 1 TO 5 ONTO THE STACK, THEN',
      '* POP THEM OFF IN REVERSE ORDER',
      '        LOAD    0',
      '        STORE   COUNT',
      'STACK   LOAD    COUNT',
      '        INC',
      '        STORE   COUNT',
      '        PUSH',
      '        SUBTRACT 5',
      '        JINEG   STACK',
      '        LOAD    5',
      '        STORE   COUNT',
      'UNSTK   POP',
      '        OUT',
      '        LINE',
      '        LOAD    COUNT',
      '        DEC',
      '        STORE   COUNT',
      '        JIZERO  DONE',
      '        JUMP    UNSTK',
      'DONE    HALT',
    ],
    data: [],
  },
  {
    id: 'subroutine', name: 'Subroutines (Plus)', plus: true, format: 'text',
    code: [
      '* CALL A SUBROUTINE WITH JUMPSR; IT',
      '* RETURNS TO THE NEXT INSTRUCTION',
      '        LOAD    3',
      '        JUMPSR  SQUARE',
      '        LOAD    12',
      '        JUMPSR  SQUARE',
      '        LOAD    -5',
      '        JUMPSR  SQUARE',
      '        HALT',
      '* PRINT THE ACCUMULATOR AND ITS SQUARE',
      'SQUARE  STORE   N',
      '        PRINT   "THE SQUARE OF "',
      '        OUT',
      '        PRINT   " IS "',
      '        MULTIPLY N',
      '        OUT',
      '        LINE',
      '        RETURN',
    ],
    data: [],
  },
  {
    id: 'fizzbuzz', name: 'FizzBuzz (Plus)', plus: true, format: 'text',
    code: [
      '* FIZZBUZZ FROM 1 TO 15 USING MODULO',
      '        LOAD    1',
      '        STORE   N',
      'LOOP    LOAD    N',
      '        MODULO  15',
      '        JIZERO  FB',
      '        LOAD    N',
      '        MODULO  3',
      '        JIZERO  F',
      '        LOAD    N',
      '        MODULO  5',
      '        JIZERO  B',
      '        LOAD    N',
      '        OUT',
      '        JUMP    NEXT',
      'FB      PRINT   "FIZZBUZZ"',
      '        JUMP    NEXT',
      'F       PRINT   "FIZZ"',
      '        JUMP    NEXT',
      'B       PRINT   "BUZZ"',
      'NEXT    LINE',
      '        LOAD    N',
      '        INC',
      '        STORE   N',
      '        SUBTRACT 16',
      '        JINEG   LOOP',
      '        HALT',
    ],
    data: [],
  },
  {
    id: 'alphabet', name: 'Alphabet with OUTCHAR (Plus)', plus: true, format: 'text',
    code: [
      '* PRINT A TO Z USING ASCII CODES 65-90',
      '        LOAD    65',
      'LOOP    OUTCHAR',
      '        INC',
      '        STORE   C',
      '        SUBTRACT 91',
      '        JIZERO  DONE',
      '        LOAD    C',
      '        JUMP    LOOP',
      'DONE    LINE',
      '        HALT',
    ],
    data: [],
  },
  {
    id: 'dice', name: 'Dice rolls with RANDOM (Plus)', plus: true, format: 'text',
    code: [
      '* ROLL A SIX-SIDED DIE TEN TIMES',
      '        LOAD    10',
      'LOOP    STORE   COUNT',
      '        RANDOM  5',
      '        INC',
      '        OUT',
      '        PRINT   " "',
      '        LOAD    COUNT',
      '        DEC',
      '        JIZERO  DONE',
      '        JUMP    LOOP',
      'DONE    LINE',
      '        HALT',
    ],
    data: [],
  },
  {
    id: 'input', name: 'Console input with INPUTN (Plus)', plus: true, format: 'text',
    code: [
      '* DOUBLE NUMBERS TYPED AT THE CONSOLE;',
      '* ENTER 0 TO STOP',
      'LOOP    PRINT   "ENTER A NUMBER (0 TO STOP): "',
      '        INPUTN',
      '        JIZERO  DONE',
      '        STORE   N',
      '        PRINT   "DOUBLED IS "',
      '        ADD     N',
      '        OUT',
      '        LINE',
      '        JUMP    LOOP',
      'DONE    PRINT   "BYE"',
      '        LINE',
      '        HALT',
    ],
    data: [],
  },
  {
    id: 'golf', name: 'Golf on the console (Plus)', plus: true, format: 'text',
    code: [
      '* Golf Game in CESIL "Plus" - by Ian Michael Dunmore',
      '*',
      '*   This game uses "extension" instructions from my "CESIL Plus" implementation',
      '*   (see: "https://github.com/idunmore/CESIL").',
      '*',
      '*   It will NOT run in a "pure" CESIL implementation (nor in *my* implementation',
      '*   of the "pure" CESIL language).  It REQUIRES specifying the -p | --plus',
      '*   option at launch (e.g., "python3 CESIL.py -p Golf.ces").',
      '*',
      '*   This is not much of a "game", and is really intended to a) exercise some new',
      '*   instructions (RANDOM, INC/DEC, OUTCHAR and INPUTN), b) illustrate how',
      '*   many instructions are required in simple instruction sets to achieve',
      '*   even basic functionality and c) demonstrate some typical assembly-like',
      '*   programming constructs/techniques.',
      '',
      '* Load Character Values for "Graphic" Output.  These are the ASCII values for',
      '* the characters that will make up the visual display of the game.  They can be',
      '* changed simply by changing the appropriate value(s) in the DATA section.',
      '*',
      '* This also lets us refer to different characters by NAME, rather than VALUE.',
      '',
      '        IN',
      '        STORE    HEAD',
      '        IN',
      '        STORE    BODLEG',
      '        IN',
      '        STORE    LFLAG',
      '        IN',
      '        STORE    RFLAG',
      '        IN',
      '        STORE    POLE',
      '        IN',
      '        STORE    GRASS',
      '        IN',
      '        STORE    BALL',
      '        IN',
      '        STORE    HOLE',
      '',
      '* Display intro and "instructions"',
      '',
      '        PRINT    "Play GOLF!"',
      '        LINE',
      '        LINE',
      '        PRINT    "Sink the ball in the hole WITHOUT overshooting it and going "',
      '        PRINT    "out of bounds!"',
      '        LINE',
      '',
      '* Game initialization starts here.  We choose a random position for the "hole",',
      '* and then make it a minimum of 7 positions from the ball/players position.  We',
      '* want to assume a console line-length of 80 characters.',
      '',
      'START   RANDOM   60',
      '        ADD      7',
      '        STORE    DIST       ',
      '        LOAD     0',
      '        STORE    BALPOS',
      '        STORE    STROKE',
      '        JUMPSR   PRTHL',
      '',
      '* The main "Game Loop" ...',
      '',
      'GMLOOP  LINE',
      '        LINE',
      '        PRINT    "Enter shot power: "',
      '        INPUTN',
      '        STORE    POWER   * Redraw the hole with the ball in its new position',
      '        LINE',
      '        LOAD     STROKE  * Add one to the stroke count',
      '        INC',
      '        STORE    STROKE',
      '        LOAD     BALPOS  * Now apply the shot power and print the new state',
      '        ADD      POWER',
      '        STORE    BALPOS',
      '        JUMPSR   PRTHL',
      '',
      '        LOAD     BALPOS  * Not in the hole and not out of bands? Next shot!',
      '        SUBTRACT DIST',
      '        JINEG    GMLOOP',
      '',
      '* Game Over ... now handle victory/failure/hole-in one ...',
      '',
      '        LINE',
      '        LINE',
      '',
      '        LOAD     DIST    * Out of Bounds (Ball past the hole)?',
      '        SUBTRACT BALPOS',
      '        JINEG    OOBND',
      '',
      '        LOAD     STROKE  * In bounds; if ONE stroke then HOLE IN ONE!',
      '        SUBTRACT 1',
      '        JIZERO   HLONE',
      '',
      '        PRINT    "You made the hole in " * Not a HOLE in ONE.',
      '        LOAD     STROKE',
      '        OUT',
      '        PRINT    " stroke(s)!"',
      '        JUMP     PLYAGN',
      '',
      'OOBND   PRINT    "You hit the ball OUT of BOUNDS!  You LOSE!!"',
      '        JUMP     PLYAGN',
      '',
      'HLONE   PRINT    "Hole in ONE!!!"',
      '',
      '* Play again?',
      '',
      'PLYAGN  LINE',
      '        LINE',
      '        PRINT    "Play Again? (0 = Yes; any other number = No) "',
      '        INPUTN',
      '        JIZERO   START',
      '        HALT',
      '',
      '* Displays the current state of the HOLE, as well as the ball position and',
      '* STROKE count.',
      '',
      'PRTHL   LINE',
      '        PRINT    "Stroke #"',
      '        LOAD     STROKE',
      '        OUT',
      '        LINE',
      '        LINE',
      '',
      '        LOAD     HEAD    * Output the Head',
      '        OUTCHAR',
      '        LOAD     HOLE',
      '        PUSH',
      '        LOAD     DIST',
      '        PUSH',
      '        JUMPSR   PRTLN   * Skip "DIST" places ...',
      '        LOAD     LFLAG   * ... and output the FLAG',
      '        OUTCHAR',
      '        LINE',
      '',
      '        LOAD     BODLEG  * Output the Body',
      '        OUTCHAR',
      '        LOAD     HOLE    ',
      '        PUSH',
      '        LOAD     DIST',
      '        PUSH',
      '        JUMPSR   PRTLN   * Skip "DIST" places ...',
      '        LOAD     POLE    * ... and output the POLE',
      '        OUTCHAR',
      '        LINE',
      '',
      '        LOAD     BODLEG  * Output the Leg ...',
      '        OUTCHAR',
      '',
      '        LOAD     HOLE    * ... and then distance to the ball.',
      '        PUSH',
      '        LOAD     BALPOS',
      '        PUSH',
      '        JUMPSR   PRTLN',
      '',
      '        LOAD     BALL    * ... and then the ball.',
      '        OUTCHAR',
      '        LOAD     HOLE',
      '        PUSH',
      '        LOAD     DIST',
      '        DEC',
      '        SUBTRACT BALPOS',
      '        PUSH',
      '        JUMPSR   PRTLN   * Skip "DIST" -1 places ...',
      '        LOAD     POLE    * ... and output the POLE',
      '        OUTCHAR',
      '        LINE',
      '',
      '        LOAD     GRASS   * Output the Grass ...',
      '        PUSH',
      '        LOAD     DIST',
      '        ADD      1       * ... plus 1 to allow for the BODY',
      '        PUSH        ',
      '        JUMPSR   PRTLN',
      '',
      '        LOAD     HOLE    * Output the Hole ...',
      '        OUTCHAR',
      '        LOAD     GRASS   * ... and then some more GRASS after it',
      '        PUSH',
      '        LOAD     78',
      '        SUBTRACT DIST      ',
      '        PUSH',
      '        JUMPSR   PRTLN',
      '',
      '        RETURN',
      '',
      '* Prints the specified ASCII character as specified number of times, on the same',
      '* line.  Arguments are supplied on the STACK, in order: number of times to print',
      '* the character, the ASCII value of the character to print.',
      '',
      'PRTLN   POP             * Get the number of times to print the CHARACTER',
      '        JIZERO   PLCLN  * If ZERO times, then clean up stack and exit.',
      '        STORE    PNUM',
      '        POP             * Get the CHARACTER to print',
      '        STORE    PCHAR',
      '        LOAD     0',
      '        STORE    PCNT',
      'PLOOP   LOAD     PCHAR',
      '        OUTCHAR',
      '        LOAD     PCNT',
      '        INC',
      '        STORE    PCNT',
      '        SUBTRACT PNUM',
      '        JINEG    PLOOP',
      '        JUMP     PLEXIT',
      'PLCLN   POP             * Clean up the stack on a ZERO exit',
      'PLEXIT  RETURN',
      '',
      '* DATA Section - Each value here is the ASCII value for one of the characters',
      '* used in the game\'s display.  In order these are: the head (HEAD) - "O", the',
      '* body and legs (BODLEG) - "^", left and right flag values (LFLAG, RFLAG) - "<"',
      '* ">" (left vs. right are for a future "wind" feature), the pole for the flag',
      '* (POLE) - "|", the "grass" for the "course" (GRASS) - "#", the ball (BALL)',
      '* - "o" and the hole (HOLD) - " " (space).',
      '',
      '* %',
      '* 79',
      '* 94',
      '* 60',
      '* 62',
      '* 124',
      '* 35',
      '* 111',
      '* 32',
      '* -1',
    ],
    data: ['79', '94', '60', '62', '124', '35', '111', '32', '-1'],
  },
].map((example) => Object.freeze({
  ...example,
  code: example.code.join('\n'),
  data: example.data.join('\n'),
}));
// END GENERATED EXAMPLES

const DEFAULT_EXAMPLE = 'count';

// ===========================================================================
// 3. UI
// ===========================================================================

const STORAGE_KEY = 'cesil-lab:v1';
const CONSOLE_COLUMNS = 80;
const CONSOLE_SCROLLBACK = 2000;
const TRACE_LIMIT = 2000;
const MAX_DIAGNOSTICS_SHOWN = 50;

// Run speeds in steps per second (Infinity = as fast as possible).
const SPEEDS = [1, 2, 5, 10, 20, 50, 100, 250, 1000, 5000, Infinity];
const DEFAULT_SPEED_INDEX = 5;

const OPERAND_LABELS = {
  [OpType.NONE]: '',
  [OpType.LABEL]: 'label',
  [OpType.LITERAL]: '"text"',
  [OpType.LITERAL_VAR]: 'number | variable',
  [OpType.VAR]: 'variable',
};

function escapeHtml(text) {
  return text.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}

/** Renders one source line as highlighted HTML using parser tokens. */
function renderLineHtml(raw, info) {
  if (!info) return escapeHtml(raw);
  let html = '';
  let pos = 0;
  for (const token of [...info.tokens].sort((a, b) => a.start - b.start)) {
    if (token.start < pos) continue;
    html += escapeHtml(raw.slice(pos, token.start));
    html += `<span class="tok-${token.type}">${escapeHtml(raw.slice(token.start, token.end))}</span>`;
    pos = token.end;
  }
  return html + escapeHtml(raw.slice(pos));
}

/**
 * Terminal-style output buffer: hard-wraps at 80 columns and keeps a limited
 * scrollback.  Each line is a list of {text, cls} segments.
 */
class ConsoleView {
  constructor(container, textEl, inputEl) {
    this.container = container;
    this.textEl = textEl;
    this.inputEl = inputEl;
    this.clear();
  }

  clear() {
    this.lines = [[]];
    this.column = 0;
    this.dirty = true;
  }

  write(text, cls = '') {
    for (const ch of text) {
      if (ch === '\n') {
        this.breakLine();
        continue;
      }
      if (this.column >= CONSOLE_COLUMNS) this.breakLine();
      const line = this.lines[this.lines.length - 1];
      const last = line[line.length - 1];
      if (last && last.cls === cls) last.text += ch;
      else line.push({ text: ch, cls });
      this.column++;
    }
    this.dirty = true;
  }

  breakLine() {
    this.lines.push([]);
    this.column = 0;
    if (this.lines.length > CONSOLE_SCROLLBACK) this.lines.splice(0, this.lines.length - CONSOLE_SCROLLBACK);
  }

  /** Writes a message on its own line. */
  message(text, cls) {
    if (this.column > 0) this.breakLine();
    this.write(`${text}\n`, cls);
  }

  render() {
    if (!this.dirty) return;
    this.textEl.innerHTML = this.lines.map((line) => line.map((segment) => (segment.cls
      ? `<span class="${segment.cls}">${escapeHtml(segment.text)}</span>`
      : escapeHtml(segment.text))).join('')).join('\n');
    this.dirty = false;
    this.container.scrollTop = this.container.scrollHeight;
  }
}

/** The CESIL Lab application. */
class CesilLab {
  constructor(doc) {
    this.doc = doc;
    this.settings = {
      plus: false,
      format: 'text',
      theme: null,
      speed: DEFAULT_SPEED_INDEX,
      trace: false,
      consoleFixed: false,
    };
    this.breakpoints = new Set();
    this.session = 'idle'; // idle | running | paused | waiting | done
    this.machine = null;
    this.parsed = null;
    this.timer = null;
    this.skipBreakpoint = false;
    this.resumeAs = 'paused';
    this.prevVars = new Map();
    this.prevAcc = 0;
    this.traceLines = [];
    this.traceDirty = false;
    this.dirty = false;
    this.fileName = 'program.ces';
    this.escapeTab = false;
    this.saveTimer = null;
    this.parseTimer = null;
    this.errorLine = 0;
  }

  // --- Setup ------------------------------------------------------------

  init() {
    const $ = (id) => this.doc.getElementById(id);
    this.el = {
      exampleSelect: $('example-select'),
      btnNew: $('btn-new'),
      btnOpen: $('btn-open'),
      fileInput: $('file-input'),
      btnSave: $('btn-save'),
      fmtText: $('fmt-text'),
      fmtCard: $('fmt-card'),
      plusToggle: $('plus-toggle'),
      btnTheme: $('btn-theme'),
      btnRun: $('btn-run'),
      btnPause: $('btn-pause'),
      btnStep: $('btn-step'),
      btnStop: $('btn-stop'),
      speed: $('speed'),
      speedLabel: $('speed-label'),
      status: $('status'),
      code: $('code'),
      highlight: $('highlight-inner'),
      gutter: $('gutter-inner'),
      ruler: $('ruler-inner'),
      diagnostics: $('diagnostics'),
      data: $('data'),
      dataDiagnostics: $('data-diagnostics'),
      acc: $('st-acc'),
      flagZero: $('flag-zero'),
      flagNeg: $('flag-neg'),
      next: $('st-next'),
      steps: $('st-steps'),
      dataPtr: $('st-dataptr'),
      dataList: $('st-data'),
      vars: $('st-vars'),
      plusState: $('plus-state'),
      stack: $('st-stack'),
      calls: $('st-calls'),
      console: $('console'),
      consoleText: $('console-text'),
      consoleInput: $('console-input'),
      consoleFixed: $('console-fixed'),
      btnClearConsole: $('btn-clear-console'),
      traceEnabled: $('trace-enabled'),
      traceOutput: $('trace-output'),
      btnClearTrace: $('btn-clear-trace'),
      reference: $('reference-body'),
    };
    this.console = new ConsoleView(this.el.console, this.el.consoleText, this.el.consoleInput);
    this.lineHeight = parseFloat(getComputedStyle(this.el.code).lineHeight) || 20;
    this.padTop = parseFloat(getComputedStyle(this.el.code).paddingTop) || 0;

    this.buildExampleMenu();
    this.buildReference();
    this.restore();
    this.bindEvents();
    this.applySettings();
    this.refreshProgram();
    this.refreshData();
    this.updateControls();
    this.renderState();
    this.console.render();
  }

  buildExampleMenu() {
    for (const example of EXAMPLES) {
      const option = this.doc.createElement('option');
      option.value = example.id;
      option.textContent = example.name;
      this.el.exampleSelect.appendChild(option);
    }
  }

  buildReference() {
    const rows = [...INSTRUCTIONS.values()].map((instr) => `
      <tr class="${instr.isPlus ? 'is-plus' : ''}">
        <td><code class="tok-${instr.isPlus ? 'instruction-plus' : 'instruction'}">${instr.mnemonic}</code>${instr.isPlus ? ' <span class="badge">Plus</span>' : ''}</td>
        <td><code>${escapeHtml(OPERAND_LABELS[instr.opType])}</code></td>
        <td>${escapeHtml(instr.description)}</td>
      </tr>`);
    this.el.reference.innerHTML = rows.join('');
  }

  restore() {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    } catch (e) {
      saved = null;
    }
    if (saved && typeof saved.code === 'string') {
      this.el.code.value = saved.code;
      this.el.data.value = typeof saved.data === 'string' ? saved.data : '';
      Object.assign(this.settings, {
        plus: Boolean(saved.plus),
        format: saved.format === 'card' ? 'card' : 'text',
        theme: saved.theme === 'light' || saved.theme === 'dark' ? saved.theme : null,
        speed: Number.isInteger(saved.speed) && saved.speed >= 0 && saved.speed < SPEEDS.length ? saved.speed : DEFAULT_SPEED_INDEX,
        trace: Boolean(saved.trace),
        consoleFixed: Boolean(saved.consoleFixed),
      });
      if (Array.isArray(saved.breakpoints)) this.breakpoints = new Set(saved.breakpoints.filter(Number.isInteger));
      if (typeof saved.fileName === 'string') this.fileName = saved.fileName;
      this.dirty = Boolean(saved.dirty);
    } else {
      const example = EXAMPLES.find((e) => e.id === DEFAULT_EXAMPLE);
      this.el.code.value = example.code;
      this.el.data.value = example.data;
      this.settings.plus = example.plus;
      this.settings.format = example.format;
    }
    // Dark is the default until the user picks a theme.
    if (!this.settings.theme) this.settings.theme = 'dark';
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
          code: this.el.code.value,
          data: this.el.data.value,
          ...this.settings,
          breakpoints: [...this.breakpoints],
          fileName: this.fileName,
          dirty: this.dirty,
        }));
      } catch (e) {
        // Storage may be unavailable (e.g. private mode or file:// limits).
      }
    }, 300);
  }

  applySettings() {
    const { plus, format, theme, speed, trace, consoleFixed } = this.settings;
    this.doc.documentElement.dataset.theme = theme;
    this.el.btnTheme.textContent = theme === 'dark' ? '☀' : '☾';
    this.el.btnTheme.title = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
    this.el.plusToggle.checked = plus;
    this.el.fmtText.setAttribute('aria-pressed', String(format === 'text'));
    this.el.fmtCard.setAttribute('aria-pressed', String(format === 'card'));
    this.el.speed.value = String(speed);
    this.el.speedLabel.textContent = SPEEDS[speed] === Infinity ? 'Max' : `${SPEEDS[speed]}/s`;
    this.el.traceEnabled.checked = trace;
    this.el.consoleFixed.checked = consoleFixed;
    this.el.console.classList.toggle('fixed-size', consoleFixed);
    this.doc.body.classList.toggle('plus-mode', plus);
  }

  // --- Events -----------------------------------------------------------

  bindEvents() {
    const { el } = this;
    const code = el.code;

    code.addEventListener('scroll', () => this.syncScroll());
    code.addEventListener('input', () => this.onCodeInput());
    code.addEventListener('keydown', (e) => this.onCodeKeyDown(e));
    code.addEventListener('beforeinput', (e) => this.onCodeBeforeInput(e));
    code.addEventListener('paste', (e) => this.onCodePaste(e));

    el.data.addEventListener('input', () => {
      this.dirty = true;
      this.refreshData();
      if (this.session === 'idle') this.renderState();
      this.save();
    });

    el.gutter.addEventListener('click', (e) => {
      const line = e.target.closest('.gutter-line');
      if (line) this.toggleBreakpoint(Number(line.dataset.line));
    });

    el.diagnostics.addEventListener('click', (e) => {
      const item = e.target.closest('[data-line]');
      if (item) this.goToLine(Number(item.dataset.line));
    });

    el.exampleSelect.addEventListener('change', () => {
      const example = EXAMPLES.find((e) => e.id === el.exampleSelect.value);
      el.exampleSelect.value = '';
      if (example) this.loadExample(example);
    });

    el.btnNew.addEventListener('click', () => {
      if (!this.confirmDiscard()) return;
      this.setSource('', '', 'program.ces');
    });
    el.btnOpen.addEventListener('click', () => el.fileInput.click());
    el.fileInput.addEventListener('change', () => this.openFile());
    el.btnSave.addEventListener('click', () => this.saveFile());

    el.fmtText.addEventListener('click', () => this.setFormat('text'));
    el.fmtCard.addEventListener('click', () => this.setFormat('card'));
    el.plusToggle.addEventListener('change', () => this.setPlus(el.plusToggle.checked));
    el.btnTheme.addEventListener('click', () => {
      this.settings.theme = this.settings.theme === 'dark' ? 'light' : 'dark';
      this.applySettings();
      this.save();
    });

    el.btnRun.addEventListener('click', () => this.run());
    el.btnPause.addEventListener('click', () => this.pause());
    el.btnStep.addEventListener('click', () => this.step());
    el.btnStop.addEventListener('click', () => this.stop());
    el.speed.addEventListener('input', () => {
      this.settings.speed = Number(el.speed.value);
      this.applySettings();
      this.save();
    });

    el.btnClearConsole.addEventListener('click', () => {
      this.console.clear();
      this.console.render();
      if (this.session === 'waiting') this.showInput();
    });
    el.consoleFixed.addEventListener('change', () => {
      this.settings.consoleFixed = el.consoleFixed.checked;
      // Return to the mode's default size, discarding any manual resize.
      el.console.style.width = '';
      el.console.style.height = '';
      this.applySettings();
      this.save();
    });
    el.console.addEventListener('click', () => {
      if (this.session === 'waiting') el.consoleInput.focus();
    });
    el.consoleInput.addEventListener('keydown', (e) => this.onConsoleInputKey(e));

    el.traceEnabled.addEventListener('change', () => {
      this.settings.trace = el.traceEnabled.checked;
      this.save();
    });
    el.btnClearTrace.addEventListener('click', () => {
      this.traceLines = [];
      this.traceDirty = true;
      this.renderTrace();
    });

    this.doc.addEventListener('keydown', (e) => this.onGlobalKeyDown(e));
  }

  onGlobalKeyDown(e) {
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'F5' || (mod && e.key === 'Enter' && !e.shiftKey)) {
      e.preventDefault();
      if (e.shiftKey) this.stop();
      else this.run();
    } else if (e.key === 'F6') {
      e.preventDefault();
      this.pause();
    } else if (e.key === 'F10' || (mod && e.key === 'Enter' && e.shiftKey)) {
      e.preventDefault();
      this.step();
    }
  }

  // --- Program editor ---------------------------------------------------

  onCodeInput() {
    this.dirty = true;
    this.errorLine = 0;
    if (this.session === 'done') this.endSession();
    this.refreshProgram();
    this.save();
  }

  /** Tab moves to the next coding-sheet column; Shift+Tab moves back. */
  onCodeKeyDown(e) {
    if (e.key === 'Escape') {
      this.escapeTab = true;
      return;
    }
    if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) {
      this.escapeTab = false;
      return;
    }
    if (this.escapeTab || this.el.code.readOnly) {
      this.escapeTab = false;
      return; // Let Tab move focus.
    }
    e.preventDefault();
    const ta = this.el.code;
    const { value, selectionStart: start } = ta;
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    const column = start - lineStart;

    if (e.shiftKey) {
      let stop;
      if (column <= INSTRUCTION_COL_START) stop = 0;
      else if (column <= OPERAND_COL_START) stop = INSTRUCTION_COL_START;
      else stop = column - (((column - OPERAND_COL_START) % 4) || 4);
      let from = start;
      while (from > lineStart + stop && value[from - 1] === ' ') from--;
      if (from < start) {
        ta.setSelectionRange(from, ta.selectionEnd);
        this.insertText('');
      }
    } else {
      let next;
      if (column < INSTRUCTION_COL_START) next = INSTRUCTION_COL_START;
      else if (column < OPERAND_COL_START) next = OPERAND_COL_START;
      else next = column + 4 - ((column - OPERAND_COL_START) % 4);
      this.insertText(' '.repeat(next - column));
    }
  }

  /** Upper-cases typed characters, except in strings and comments. */
  onCodeBeforeInput(e) {
    if (e.inputType !== 'insertText' || !e.data || !/[a-z]/.test(e.data)) return;
    const ta = this.el.code;
    const before = ta.value.slice(ta.value.lastIndexOf('\n', ta.selectionStart - 1) + 1, ta.selectionStart);
    if (isComment(before) || (before.split('"').length - 1) % 2 === 1) return;
    const converted = normalizeLineCase(e.data);
    if (converted === e.data) return;
    e.preventDefault();
    this.insertText(converted);
  }

  /** Normalizes pasted text and moves any "%" data section to DATA. */
  onCodePaste(e) {
    const text = e.clipboardData && e.clipboardData.getData('text/plain');
    if (!text) return;
    e.preventDefault();
    let code = text;
    if (hasDataSection(text)) {
      const parts = splitCesFile(text);
      code = parts.code;
      this.el.data.value = parts.data;
      this.refreshData();
      this.console.message('Data section moved to the DATA panel.', 'sys');
      this.console.render();
    }
    this.insertText(normalizeCase(expandTabs(code)));
  }

  /** Inserts text at the selection, keeping the browser's undo history. */
  insertText(text) {
    const ta = this.el.code;
    ta.focus();
    let ok = false;
    try {
      ok = text === ''
        ? this.doc.execCommand('delete', false)
        : this.doc.execCommand('insertText', false, text);
    } catch (e) {
      ok = false;
    }
    if (!ok) {
      ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
      ta.dispatchEvent(new Event('input'));
    }
  }

  syncScroll() {
    const { scrollLeft, scrollTop } = this.el.code;
    this.el.highlight.style.transform = `translate(${-scrollLeft}px, ${-scrollTop}px)`;
    this.el.gutter.style.transform = `translateY(${-scrollTop}px)`;
    this.el.ruler.style.transform = `translateX(${-scrollLeft}px)`;
  }

  /** Re-parses the program and redraws highlighting, gutter and diagnostics. */
  refreshProgram() {
    const source = this.el.code.value;
    this.parsed = parseProgram(source, this.settings);
    const rawLines = source.split(LINE_BREAK);
    const errorsByLine = new Map();
    for (const d of this.parsed.diagnostics) {
      if (!errorsByLine.has(d.line)) errorsByLine.set(d.line, []);
      errorsByLine.get(d.line).push(d.message);
    }

    // Breakpoints beyond the end of the program are dropped.
    for (const line of this.breakpoints) if (line > rawLines.length) this.breakpoints.delete(line);

    let highlight = '<div class="col-guide c8"></div><div class="col-guide c16"></div>';
    let gutter = '';
    rawLines.forEach((raw, index) => {
      const lineNumber = index + 1;
      highlight += `<div class="hl-line">${renderLineHtml(raw, this.parsed.lineInfo[index])}</div>`;
      const errors = errorsByLine.get(lineNumber);
      const title = errors ? ` title="${escapeHtml(errors.join('\n'))}"` : ' title="Toggle breakpoint"';
      gutter += `<div class="gutter-line${errors ? ' has-error' : ''}" data-line="${lineNumber}"${title}>${lineNumber}</div>`;
    });
    this.el.highlight.innerHTML = highlight;
    this.el.gutter.innerHTML = gutter;
    this.hlLines = this.el.highlight.querySelectorAll('.hl-line');
    this.gutterLines = this.el.gutter.querySelectorAll('.gutter-line');

    // Diagnostics list
    const diagnostics = this.parsed.diagnostics;
    this.el.diagnostics.hidden = diagnostics.length === 0;
    this.el.diagnostics.innerHTML = diagnostics.slice(0, MAX_DIAGNOSTICS_SHOWN)
      .map((d) => `<li data-line="${d.line}"><span class="diag-line">Line ${d.line}</span> ${escapeHtml(d.message)}</li>`)
      .join('') + (diagnostics.length > MAX_DIAGNOSTICS_SHOWN
      ? `<li>… and ${diagnostics.length - MAX_DIAGNOSTICS_SHOWN} more</li>` : '');

    this.applyMarks();
    this.syncScroll();
    if (this.session === 'idle') this.renderState();
  }

  refreshData() {
    this.parsedData = parseData(this.el.data.value);
    const diagnostics = this.parsedData.diagnostics;
    this.el.dataDiagnostics.hidden = diagnostics.length === 0;
    this.el.dataDiagnostics.innerHTML = diagnostics.slice(0, MAX_DIAGNOSTICS_SHOWN)
      .map((d) => `<li><span class="diag-line">Line ${d.line}</span> ${escapeHtml(d.message)}</li>`).join('');
  }

  /** Updates breakpoint, current-line and error-line markers. */
  applyMarks() {
    if (!this.hlLines) return;
    const active = this.session === 'running' || this.session === 'paused' || this.session === 'waiting';
    const next = active && this.machine ? this.machine.nextLine : null;
    const current = next ? next.lineNumber : 0;
    this.hlLines.forEach((line, index) => {
      const lineNumber = index + 1;
      line.classList.toggle('current', lineNumber === current);
      line.classList.toggle('bp-line', this.breakpoints.has(lineNumber));
      line.classList.toggle('error-line', lineNumber === this.errorLine);
    });
    this.gutterLines.forEach((line, index) => {
      const lineNumber = index + 1;
      line.classList.toggle('current', lineNumber === current);
      line.classList.toggle('bp', this.breakpoints.has(lineNumber));
    });
    if (current && this.session !== 'running') this.ensureLineVisible(current);
    else if (current && SPEEDS[this.settings.speed] <= 50) this.ensureLineVisible(current);
  }

  ensureLineVisible(lineNumber) {
    const ta = this.el.code;
    const top = this.padTop + (lineNumber - 1) * this.lineHeight;
    if (top < ta.scrollTop) {
      ta.scrollTop = Math.max(0, top - this.lineHeight * 2);
    } else if (top + this.lineHeight > ta.scrollTop + ta.clientHeight) {
      ta.scrollTop = top + this.lineHeight * 3 - ta.clientHeight;
    }
  }

  goToLine(lineNumber) {
    const ta = this.el.code;
    const lines = ta.value.split('\n');
    let offset = 0;
    for (let i = 0; i < lineNumber - 1 && i < lines.length; i++) offset += lines[i].length + 1;
    ta.focus();
    ta.setSelectionRange(offset, offset + (lines[lineNumber - 1] || '').length);
    this.ensureLineVisible(lineNumber);
  }

  toggleBreakpoint(lineNumber) {
    if (this.breakpoints.has(lineNumber)) this.breakpoints.delete(lineNumber);
    else this.breakpoints.add(lineNumber);
    this.applyMarks();
    this.save();
  }

  // --- Source management ------------------------------------------------

  confirmDiscard() {
    if (!this.dirty || !this.el.code.value.trim()) return true;
    return confirm('Replace the current program? Unsaved changes will be lost.');
  }

  setSource(code, data, fileName) {
    this.stop();
    this.el.code.value = code;
    this.el.data.value = data;
    this.el.code.scrollTop = 0;
    this.el.code.scrollLeft = 0;
    this.fileName = fileName;
    this.dirty = false;
    this.breakpoints.clear();
    this.errorLine = 0;
    this.refreshProgram();
    this.refreshData();
    this.renderState();
    this.save();
  }

  loadExample(example) {
    if (this.isActive() || !this.confirmDiscard()) return;
    this.settings.plus = example.plus;
    this.settings.format = example.format;
    this.applySettings();
    this.setSource(example.code, example.data, `${example.id}.ces`);
    this.console.message(`Loaded example: ${example.name}`, 'sys');
    this.console.render();
  }

  openFile() {
    const file = this.el.fileInput.files && this.el.fileInput.files[0];
    this.el.fileInput.value = '';
    if (!file || !this.confirmDiscard()) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parts = splitCesFile(String(reader.result));
      const code = normalizeCase(expandTabs(parts.code));
      this.detectModes(code);
      this.setSource(code, parts.data, file.name);
      this.console.message(`Opened ${file.name}`, 'sys');
      this.console.render();
    };
    reader.onerror = () => {
      this.console.message(`Could not read ${file.name}`, 'err');
      this.console.render();
    };
    reader.readAsText(file);
  }

  /** Enables Plus mode and/or CARD format if the program only parses that way. */
  detectModes(code) {
    const errors = (opts) => parseProgram(code, opts).diagnostics.length;
    const current = errors(this.settings);
    if (current === 0) return;
    let best = { ...this.settings };
    let bestErrors = current;
    for (const plus of [false, true]) {
      for (const format of ['text', 'card']) {
        const count = errors({ plus, format });
        if (count < bestErrors) {
          best = { ...this.settings, plus, format };
          bestErrors = count;
        }
      }
    }
    if (best.plus !== this.settings.plus || best.format !== this.settings.format) {
      this.settings.plus = best.plus;
      this.settings.format = best.format;
      this.applySettings();
      this.console.message(`Switched to ${best.plus ? 'Plus' : 'standard'} mode, ${best.format.toUpperCase()} format.`, 'sys');
    }
  }

  saveFile() {
    const text = joinCesFile(this.el.code.value, this.el.data.value);
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = this.doc.createElement('a');
    link.href = url;
    link.download = this.fileName || 'program.ces';
    this.doc.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.dirty = false;
    this.save();
  }

  setFormat(format) {
    if (this.isActive() || this.settings.format === format) return;
    this.settings.format = format;
    this.applySettings();
    this.refreshProgram();
    this.save();
  }

  setPlus(plus) {
    if (this.isActive()) {
      this.el.plusToggle.checked = this.settings.plus;
      return;
    }
    this.settings.plus = plus;
    this.applySettings();
    this.refreshProgram();
    this.save();
  }

  // --- Execution --------------------------------------------------------

  isActive() {
    return this.session === 'running' || this.session === 'paused' || this.session === 'waiting';
  }

  /** Parses and loads the program; returns false if it has errors. */
  startSession() {
    // A "%" data section typed into the program belongs in the DATA panel.
    if (this.parsed.dataSectionLine) {
      const parts = splitCesFile(this.el.code.value);
      this.el.code.value = parts.code;
      this.el.data.value = [this.el.data.value.replace(/\s+$/, ''), parts.data].filter(Boolean).join('\n');
      this.refreshProgram();
      this.refreshData();
      this.console.message('Data section moved to the DATA panel.', 'sys');
    }

    const program = this.parsed;
    const data = this.parsedData;
    const errorCount = program.diagnostics.length + data.diagnostics.length;
    if (errorCount) {
      this.console.message(`Cannot run: ${errorCount} error${errorCount === 1 ? '' : 's'} to fix.`, 'err');
      this.console.render();
      this.setStatus(`Fix ${errorCount} error${errorCount === 1 ? '' : 's'} before running`, 'error');
      if (program.diagnostics.length) this.goToLine(program.diagnostics[0].line);
      else this.el.data.focus();
      return false;
    }

    this.machine = new Machine({
      write: (text) => this.console.write(text),
      newline: () => this.console.write('\n'),
      trace: (record) => this.addTrace(record),
    });
    this.machine.load(program, data.values);
    this.console.clear();
    this.traceLines = [];
    this.traceDirty = true;
    this.prevVars = new Map(this.machine.variables);
    this.prevAcc = 0;
    this.errorLine = 0;
    this.skipBreakpoint = false;
    return true;
  }

  run() {
    if (this.session === 'running' || this.session === 'waiting') return;
    if (this.session === 'paused') {
      // Continue past a breakpoint on the current line.
      this.skipBreakpoint = true;
    } else if (!this.startSession()) {
      return;
    }
    this.setSession('running');
    this.tick();
  }

  pause() {
    if (this.session !== 'running') return;
    this.setSession('paused');
    this.render();
  }

  step() {
    if (this.session === 'running' || this.session === 'waiting') return;
    if (this.session !== 'paused') {
      // Starting with Step shows the first instruction before executing it.
      if (!this.startSession()) return;
      this.setSession('paused');
      this.render();
      return;
    }
    this.executeStep();
    this.render();
  }

  stop() {
    if (this.session === 'idle') return;
    this.endSession();
    this.render();
  }

  endSession() {
    clearTimeout(this.timer);
    this.el.consoleInput.hidden = true;
    this.setSession('idle');
  }

  setSession(session) {
    this.session = session;
    if (session !== 'running') clearTimeout(this.timer);
    const locked = this.isActive();
    this.el.code.readOnly = locked;
    this.el.data.readOnly = locked;
    this.doc.body.classList.toggle('session-active', locked);
    this.updateControls();
  }

  updateControls() {
    const { el } = this;
    const s = this.session;
    const active = this.isActive();
    el.btnRun.disabled = s === 'running' || s === 'waiting';
    el.btnRun.querySelector('.label').textContent = s === 'paused' ? 'Continue' : 'Run';
    el.btnPause.disabled = s !== 'running';
    el.btnStep.disabled = s === 'running' || s === 'waiting';
    el.btnStop.disabled = !active;
    for (const control of [el.exampleSelect, el.btnNew, el.btnOpen, el.fmtText, el.fmtCard, el.plusToggle]) {
      control.disabled = active;
    }
    this.updateStatus();
  }

  /** Runs a batch of steps, then reschedules itself while running. */
  tick() {
    clearTimeout(this.timer);
    if (this.session !== 'running') return;
    const speed = SPEEDS[this.settings.speed];
    const unlimited = speed === Infinity;
    const interval = unlimited ? 0 : Math.max(1000 / speed, 16);
    const count = unlimited ? Infinity : Math.max(1, Math.round((speed * interval) / 1000));
    const deadline = performance.now() + 12;

    for (let i = 0; i < count; i++) {
      const next = this.machine.nextLine;
      if (next && this.breakpoints.has(next.lineNumber) && !this.skipBreakpoint) {
        this.setSession('paused');
        this.setStatus(`Paused at breakpoint, line ${next.lineNumber}`, 'paused');
        break;
      }
      this.skipBreakpoint = false;
      this.executeStep();
      if (this.session !== 'running') break;
      if (unlimited && (i & 255) === 255 && performance.now() > deadline) break;
    }

    this.render();
    if (this.session === 'running') {
      this.timer = setTimeout(() => this.tick(), interval);
    }
  }

  /** Executes one instruction and handles the resulting machine status. */
  executeStep() {
    const before = this.session;
    const status = this.machine.step();
    if (status === Status.WAITING_INPUT) {
      this.resumeAs = before === 'running' ? 'running' : 'paused';
      this.setSession('waiting');
      this.showInput();
    } else if (this.machine.isFinished) {
      this.finish();
    }
  }

  finish() {
    const m = this.machine;
    if (m.status === Status.ERROR) {
      this.errorLine = m.error.lineNumber;
      this.console.message(m.error.toString(), 'err');
    }
    this.setSession('done');
  }

  showInput() {
    const input = this.el.consoleInput;
    input.hidden = false;
    input.value = '';
    input.classList.remove('invalid');
    this.console.render();
    this.el.console.appendChild(input);
    input.focus();
    this.el.console.scrollTop = this.el.console.scrollHeight;
  }

  onConsoleInputKey(e) {
    if (e.key !== 'Enter' || this.session !== 'waiting') return;
    e.preventDefault();
    const input = this.el.consoleInput;
    const value = parseInteger(input.value.trim());
    if (value === null) {
      input.classList.remove('invalid');
      void input.offsetWidth; // Restart the shake animation.
      input.classList.add('invalid');
      this.setStatus(`Enter a whole number from ${VALUE_MIN} to ${VALUE_MAX}`, 'waiting');
      return;
    }
    input.hidden = true;
    this.console.write(`${value}\n`, 'echo');
    this.machine.provideInput(value);
    if (this.machine.isFinished) {
      this.finish();
      this.render();
      return;
    }
    this.setSession(this.resumeAs);
    if (this.session === 'running') {
      this.skipBreakpoint = false;
      this.tick();
    } else {
      this.render();
    }
  }

  // --- Rendering --------------------------------------------------------

  render() {
    this.console.render();
    this.renderState();
    this.renderTrace();
    this.applyMarks();
    this.updateStatus();
  }

  setStatus(text, kind) {
    this.el.status.textContent = text;
    this.el.status.dataset.kind = kind;
    this.statusOverride = true;
  }

  updateStatus() {
    if (this.statusOverride) {
      this.statusOverride = false;
      return;
    }
    const m = this.machine;
    const steps = m ? `${m.steps} step${m.steps === 1 ? '' : 's'}` : '';
    let text = 'Ready';
    let kind = 'idle';
    switch (this.session) {
      case 'running':
        text = 'Running…';
        kind = 'running';
        break;
      case 'paused':
        text = m && m.nextLine ? `Paused at line ${m.nextLine.lineNumber}` : 'Paused';
        kind = 'paused';
        break;
      case 'waiting':
        text = 'Waiting for console input…';
        kind = 'waiting';
        break;
      case 'done':
        if (m.status === Status.HALTED) {
          text = `Halted at line ${m.line.lineNumber} after ${steps}`;
          kind = 'done';
        } else if (m.status === Status.ENDED) {
          text = `Finished (end of program) after ${steps}`;
          kind = 'done';
        } else {
          text = `Error at line ${m.error.lineNumber}: ${m.error.message}`;
          kind = 'error';
        }
        break;
      default:
        break;
    }
    this.el.status.textContent = text;
    this.el.status.dataset.kind = kind;
  }

  /** Builds the state shown when no program is running. */
  previewState() {
    const data = this.parsedData ? this.parsedData.values : [];
    return {
      acc: 0,
      flags: 'Zero',
      steps: 0,
      next: null,
      dataPtr: 0,
      data,
      variables: (this.parsed ? this.parsed.variables : []).map((name) => [name, 0]),
      stack: [],
      callStack: [],
    };
  }

  renderState() {
    const { el } = this;
    const live = this.machine && this.session !== 'idle';
    const state = live ? this.machine.snapshot() : this.previewState();

    el.acc.textContent = String(state.acc);
    el.acc.classList.toggle('changed', live && state.acc !== this.prevAcc);
    el.flagZero.classList.toggle('on', state.flags === 'Zero');
    el.flagNeg.classList.toggle('on', state.flags === 'Neg');
    el.steps.textContent = String(state.steps);
    el.dataPtr.textContent = `${Math.min(state.dataPtr, state.data.length)} of ${state.data.length}`;

    if (state.next) {
      const n = state.next;
      const operand = n.operandType === 'string' ? `"${n.operand}"` : (n.operand === null ? '' : n.operand);
      el.next.innerHTML = `<span class="muted">L${n.lineNumber}</span> ${escapeHtml(`${(n.label || '').padEnd(8)}${n.mnemonic.padEnd(8)} ${operand}`)}`;
    } else {
      el.next.textContent = '—';
    }

    // DATA values, with consumed values dimmed and the next one highlighted.
    const maxShown = 500;
    const startAt = Math.max(0, Math.min(state.dataPtr - 50, state.data.length - maxShown));
    el.dataList.innerHTML = state.data.length
      ? state.data.slice(startAt, startAt + maxShown).map((value, i) => {
        const index = startAt + i;
        const cls = index < state.dataPtr ? 'used' : (index === state.dataPtr ? 'next' : '');
        return `<span class="chip ${cls}">${value}</span>`;
      }).join('')
      : '<span class="muted">No DATA values</span>';

    // Variables
    el.vars.innerHTML = state.variables.length
      ? state.variables.map(([name, value]) => {
        const changed = live && this.prevVars.has(name) && this.prevVars.get(name) !== value;
        return `<tr class="${changed ? 'changed' : ''}"><td>${name}</td><td>${value}</td></tr>`;
      }).join('')
      : '<tr><td colspan="2" class="muted">No variables</td></tr>';

    // "Plus" STACK and subroutine call stack (top first)
    if (this.settings.plus) {
      const top = state.stack.length - 1;
      el.stack.innerHTML = state.stack.length
        ? state.stack.slice(-200).reverse().map((value, i) => {
          const tag = i === 0 ? 'Top' : (i === top ? 'Bottom' : '');
          return `<li><span>${value}</span><span class="muted">${tag}</span></li>`;
        }).join('')
        : '<li class="muted">Empty</li>';
      el.calls.innerHTML = state.callStack.length
        ? state.callStack.slice(-50).reverse().map((line) => `<li>Called from line ${line}</li>`).join('')
        : '<li class="muted">Empty</li>';
    }

    if (live) {
      this.prevVars = new Map(state.variables);
      this.prevAcc = state.acc;
    }
  }

  addTrace(record) {
    if (!this.settings.trace) return;
    this.traceLines.push(formatTrace(record, this.settings.plus));
    if (this.traceLines.length > TRACE_LIMIT) this.traceLines.splice(0, this.traceLines.length - TRACE_LIMIT);
    this.traceDirty = true;
  }

  renderTrace() {
    if (!this.traceDirty) return;
    const output = this.el.traceOutput;
    output.textContent = this.traceLines.length ? this.traceLines.join('\n') : '';
    output.scrollTop = output.scrollHeight;
    this.traceDirty = false;
  }
}

function initCesilLab() {
  const app = new CesilLab(document);
  app.init();
  window.cesilLab = app;
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initCesilLab);
  else initCesilLab();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    OpType, Status, CesilError, INSTRUCTIONS, EXAMPLES, VALUE_MIN, VALUE_MAX,
    defineInstruction, lookupInstruction, parseProgram, parseData, parseInteger,
    splitCesFile, joinCesFile, normalizeCase, normalizeLineCase, expandTabs,
    floorMod, formatTrace, Machine,
  };
}
