'use strict';
/**
 * tests.js – Unit tests for converter.js
 * Run with: node tests.js
 * Requires Node.js ≥ 14, no npm install needed.
 */
const {
  _resetId,
  networkToSCL, networkToSTL,
  parseSCL, parseSTL,
  tokenize, parseExpr, treeToBranches,
} = require('./converter.js');

/* ── Minimal test harness ─────────────── */
let passed = 0, failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    process.stdout.write('\x1b[32m✓\x1b[0m ' + name + '\n');
  } catch (e) {
    failed++;
    failures.push({ name, message: e.message });
    process.stdout.write('\x1b[31m✗\x1b[0m ' + name + '\n  ' + e.message + '\n');
  }
}

function assert(condition, msg) {
  if (!condition) throw new Error(msg || 'Assertion failed');
}

function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg ? msg + '\n  ' : '') + 'Expected: ' + b + '\n  Got:      ' + a);
}

/* Helper: build a contact object (ignoring id for comparisons) */
function contact(type, variable) { return { type, variable }; }
function noContact(v) { return contact('NO', v); }
function ncContact(v) { return contact('NC', v); }

/* Strip ids so we can compare shape only */
function stripIds(net) {
  if (!net) return null;
  return {
    branches: net.branches.map(b => b.map(c => ({ type:c.type, variable:c.variable }))),
    coil: { variable: net.coil.variable, type: net.coil.type },
  };
}

/* ================================================================
   tokenize
================================================================ */
console.log('\n── tokenize ─────────────────────────────');

test('tokenize: simple variable', () => {
  eq(tokenize('I0.0'), ['I0.0']);
});

test('tokenize: AND expression', () => {
  eq(tokenize('A AND B'), ['A','AND','B']);
});

test('tokenize: parentheses', () => {
  eq(tokenize('(A OR B)'), ['(','A','OR','B',')']);
});

test('tokenize: NOT keyword', () => {
  eq(tokenize('NOT I0.1'), ['NOT','I0.1']);
});

test('tokenize: complex expression', () => {
  eq(tokenize('(A AND NOT B) OR C'), ['(','A','AND','NOT','B',')','OR','C']);
});

test('tokenize: empty string → []', () => {
  eq(tokenize(''), []);
});

test('tokenize: whitespace only → []', () => {
  eq(tokenize('   '), []);
});

/* ================================================================
   parseExpr (tree structure)
================================================================ */
console.log('\n── parseExpr ────────────────────────────');

test('parseExpr: single variable → VAR node', () => {
  const t = parseExpr('I0.0');
  eq(t, { t:'VAR', name:'I0.0' });
});

test('parseExpr: NOT variable → NOT node', () => {
  const t = parseExpr('NOT I0.1');
  eq(t, { t:'NOT', v:{ t:'VAR', name:'I0.1' } });
});

test('parseExpr: A AND B → AND node', () => {
  const t = parseExpr('A AND B');
  eq(t.t, 'AND');
  eq(t.l, { t:'VAR', name:'A' });
  eq(t.r, { t:'VAR', name:'B' });
});

test('parseExpr: A OR B → OR node', () => {
  const t = parseExpr('A OR B');
  eq(t.t, 'OR');
});

test('parseExpr: AND binds tighter than OR', () => {
  // A OR B AND C  →  OR(A, AND(B,C))
  const t = parseExpr('A OR B AND C');
  eq(t.t, 'OR');
  eq(t.l, { t:'VAR', name:'A' });
  eq(t.r.t, 'AND');
});

test('parseExpr: parentheses override precedence', () => {
  // (A OR B) AND C  →  AND(OR(A,B), C)
  const t = parseExpr('(A OR B) AND C');
  eq(t.t, 'AND');
  eq(t.l.t, 'OR');
});

test('parseExpr: TRUE constant', () => {
  eq(parseExpr('TRUE'), { t:'CONST', v:true });
});

test('parseExpr: FALSE constant', () => {
  eq(parseExpr('false'), { t:'CONST', v:false });
});

test('parseExpr: case-insensitive AND/OR/NOT', () => {
  const t = parseExpr('a and NOT b or c');
  eq(t.t, 'OR');
});

/* ================================================================
   networkToSCL
================================================================ */
console.log('\n── networkToSCL ─────────────────────────');

test('networkToSCL: single NO contact', () => {
  const net = {
    branches: [[{ id:'x', type:'NO', variable:'I0.0' }]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  };
  eq(networkToSCL(net), 'Q0.0 := I0.0;');
});

test('networkToSCL: single NC contact (NOT)', () => {
  const net = {
    branches: [[{ id:'x', type:'NC', variable:'I0.1' }]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  };
  eq(networkToSCL(net), 'Q0.0 := NOT I0.1;');
});

test('networkToSCL: two contacts in series (AND)', () => {
  const net = {
    branches: [[
      { id:'a', type:'NO', variable:'I0.0' },
      { id:'b', type:'NO', variable:'I0.1' },
    ]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  };
  eq(networkToSCL(net), 'Q0.0 := (I0.0 AND I0.1);');
});

test('networkToSCL: mixed NO + NC in series', () => {
  const net = {
    branches: [[
      { id:'a', type:'NO', variable:'I0.0' },
      { id:'b', type:'NC', variable:'I0.1' },
    ]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  };
  eq(networkToSCL(net), 'Q0.0 := (I0.0 AND NOT I0.1);');
});

test('networkToSCL: two parallel branches (OR)', () => {
  const net = {
    branches: [
      [{ id:'a', type:'NO', variable:'I0.0' }],
      [{ id:'b', type:'NO', variable:'I0.1' }],
    ],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  };
  const scl = networkToSCL(net);
  assert(scl.includes('OR'), 'Expected OR in output');
  assert(scl.includes('I0.0'), 'Expected I0.0');
  assert(scl.includes('I0.1'), 'Expected I0.1');
  assert(scl.startsWith('Q0.0 := '), 'Expected assignment to Q0.0');
});

test('networkToSCL: three branches with series contacts', () => {
  const net = {
    branches: [
      [{ id:'a', type:'NO', variable:'A' }, { id:'b', type:'NO', variable:'B' }],
      [{ id:'c', type:'NC', variable:'C' }],
      [{ id:'d', type:'NO', variable:'D' }, { id:'e', type:'NC', variable:'E' }],
    ],
    coil: { variable:'Q1', type:'ASSIGN' },
  };
  const scl = networkToSCL(net);
  assert(scl.includes('(A AND B)'), 'Missing AND branch');
  assert(scl.includes('NOT C'), 'Missing NC contact');
  assert(scl.includes('(D AND NOT E)'), 'Missing mixed branch');
  assert(scl.includes('OR'), 'Missing OR');
});

test('networkToSCL: empty branches → FALSE', () => {
  const net = {
    branches: [[]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  };
  eq(networkToSCL(net), 'Q0.0 := FALSE;');
});

test('networkToSCL: coil type SET → IF/THEN/SET', () => {
  const net = {
    branches: [[{ id:'x', type:'NO', variable:'I0.0' }]],
    coil: { variable:'M0.0', type:'SET' },
  };
  const scl = networkToSCL(net);
  assert(scl.startsWith('IF '), 'Expected IF');
  assert(scl.includes('SET M0.0'), 'Expected SET');
});

test('networkToSCL: coil type RESET → IF/THEN/RESET', () => {
  const net = {
    branches: [[{ id:'x', type:'NO', variable:'I0.0' }]],
    coil: { variable:'M0.0', type:'RESET' },
  };
  const scl = networkToSCL(net);
  assert(scl.includes('RESET M0.0'), 'Expected RESET');
});

/* ================================================================
   networkToSTL
================================================================ */
console.log('\n── networkToSTL ─────────────────────────');

test('networkToSTL: single NO contact', () => {
  const net = {
    branches: [[{ id:'x', type:'NO', variable:'I0.0' }]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  };
  eq(networkToSTL(net), 'A  I0.0\n=  Q0.0');
});

test('networkToSTL: single NC contact', () => {
  const net = {
    branches: [[{ id:'x', type:'NC', variable:'I0.1' }]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  };
  eq(networkToSTL(net), 'AN I0.1\n=  Q0.0');
});

test('networkToSTL: two contacts in series', () => {
  const net = {
    branches: [[
      { id:'a', type:'NO', variable:'I0.0' },
      { id:'b', type:'NC', variable:'I0.1' },
    ]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  };
  eq(networkToSTL(net), 'A  I0.0\nAN I0.1\n=  Q0.0');
});

test('networkToSTL: two parallel branches → O separator', () => {
  const net = {
    branches: [
      [{ id:'a', type:'NO', variable:'I0.0' }],
      [{ id:'b', type:'NO', variable:'I0.1' }],
    ],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  };
  eq(networkToSTL(net), 'A  I0.0\nO\nA  I0.1\n=  Q0.0');
});

test('networkToSTL: three parallel branches', () => {
  const net = {
    branches: [
      [{ id:'a', type:'NO', variable:'A' }],
      [{ id:'b', type:'NC', variable:'B' }],
      [{ id:'c', type:'NO', variable:'C' }],
    ],
    coil: { variable:'Q1', type:'ASSIGN' },
  };
  eq(networkToSTL(net), 'A  A\nO\nAN B\nO\nA  C\n=  Q1');
});

test('networkToSTL: empty network → only coil', () => {
  const net = { branches: [[]], coil: { variable:'Q0.0', type:'ASSIGN' } };
  eq(networkToSTL(net), '=  Q0.0');
});

/* ================================================================
   parseSCL
================================================================ */
console.log('\n── parseSCL ─────────────────────────────');

test('parseSCL: single NO contact', () => {
  const r = stripIds(parseSCL('Q0.0 := I0.0;'));
  eq(r, {
    branches: [[noContact('I0.0')]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  });
});

test('parseSCL: single NC contact (NOT)', () => {
  const r = stripIds(parseSCL('Q0.0 := NOT I0.1;'));
  eq(r, {
    branches: [[ncContact('I0.1')]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  });
});

test('parseSCL: AND expression → single branch, two contacts', () => {
  const r = stripIds(parseSCL('Q0.0 := I0.0 AND I0.1;'));
  eq(r, {
    branches: [[noContact('I0.0'), noContact('I0.1')]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  });
});

test('parseSCL: AND with NC contact', () => {
  const r = stripIds(parseSCL('Q0.0 := I0.0 AND NOT I0.1;'));
  eq(r, {
    branches: [[noContact('I0.0'), ncContact('I0.1')]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  });
});

test('parseSCL: OR expression → two branches', () => {
  const r = stripIds(parseSCL('Q0.0 := I0.0 OR I0.1;'));
  eq(r, {
    branches: [[noContact('I0.0')], [noContact('I0.1')]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  });
});

test('parseSCL: parenthesised AND branches with OR', () => {
  const r = stripIds(parseSCL('Q0.0 := (I0.0 AND I0.1) OR I0.2;'));
  eq(r.branches.length, 2);
  eq(r.branches[0], [noContact('I0.0'), noContact('I0.1')]);
  eq(r.branches[1], [noContact('I0.2')]);
});

test('parseSCL: without semicolon', () => {
  const r = parseSCL('Q0.0 := I0.0');
  assert(r !== null, 'Should parse without trailing semicolon');
});

test('parseSCL: multiline SCL (newlines flattened)', () => {
  const scl = 'Q0.0 := I0.0\n    OR I0.1;';
  const r = stripIds(parseSCL(scl));
  eq(r.branches.length, 2);
});

test('parseSCL: variable with dots (e.g. DB1.var)', () => {
  const r = parseSCL('Q0.0 := DB1.myVar;');
  assert(r !== null, 'Should parse dot-notation variable');
});

test('parseSCL: invalid input → null', () => {
  eq(parseSCL('this is not valid scl'), null);
});

test('parseSCL: empty string → null', () => {
  eq(parseSCL(''), null);
});

test('parseSCL: only whitespace → null', () => {
  eq(parseSCL('   '), null);
});

/* ================================================================
   parseSTL
================================================================ */
console.log('\n── parseSTL ─────────────────────────────');

test('parseSTL: single A instruction', () => {
  const r = stripIds(parseSTL('A  I0.0\n=  Q0.0'));
  eq(r, {
    branches: [[noContact('I0.0')]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  });
});

test('parseSTL: single AN instruction (NC)', () => {
  const r = stripIds(parseSTL('AN I0.1\n=  Q0.0'));
  eq(r, {
    branches: [[ncContact('I0.1')]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  });
});

test('parseSTL: A + AN in series', () => {
  const r = stripIds(parseSTL('A  I0.0\nAN I0.1\n=  Q0.0'));
  eq(r, {
    branches: [[noContact('I0.0'), ncContact('I0.1')]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  });
});

test('parseSTL: O separator = parallel branches', () => {
  const r = stripIds(parseSTL('A  I0.0\nO\nA  I0.1\n=  Q0.0'));
  eq(r, {
    branches: [[noContact('I0.0')], [noContact('I0.1')]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  });
});

test('parseSTL: three branches with O separator', () => {
  const stl = 'A  I0.0\nO\nAN I0.1\nO\nA  I0.2\n=  Q1.0';
  const r = stripIds(parseSTL(stl));
  eq(r.branches.length, 3);
  eq(r.branches[1], [ncContact('I0.1')]);
});

test('parseSTL: coil variable extracted correctly', () => {
  const r = parseSTL('A  I0.0\n=  M5.3');
  eq(r.coil.variable, 'M5.3');
});

test('parseSTL: case-insensitive instructions', () => {
  const r = stripIds(parseSTL('a  I0.0\nan I0.1\n=  Q0.0'));
  eq(r.branches[0], [noContact('I0.0'), ncContact('I0.1')]);
});

test('parseSTL: ignores // comment lines', () => {
  const r = stripIds(parseSTL('// Kommentar\nA  I0.0\n=  Q0.0'));
  eq(r.branches[0].length, 1);
});

test('parseSTL: empty input → null', () => {
  eq(parseSTL(''), null);
});

test('parseSTL: only whitespace/comments → null', () => {
  eq(parseSTL('// nothing\n   '), null);
});

/* ================================================================
   Round-trip tests
================================================================ */
console.log('\n── Round-trip ───────────────────────────');

test('Round-trip: network → SCL → parseSCL → same SCL output', () => {
  const net = {
    branches: [
      [{ id:'a', type:'NO', variable:'I0.0' }, { id:'b', type:'NC', variable:'I0.1' }],
      [{ id:'c', type:'NO', variable:'I0.2' }],
    ],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  };
  const scl = networkToSCL(net);
  const parsed = parseSCL(scl);
  assert(parsed !== null, 'parseSCL returned null on own output');
  eq(networkToSCL(parsed), scl);
});

test('Round-trip: network → STL → parseSTL → same STL output', () => {
  const net = {
    branches: [
      [{ id:'a', type:'NO', variable:'I0.0' }, { id:'b', type:'NC', variable:'I0.1' }],
      [{ id:'c', type:'NO', variable:'I0.2' }],
    ],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  };
  const stl = networkToSTL(net);
  const parsed = parseSTL(stl);
  assert(parsed !== null, 'parseSTL returned null on own output');
  eq(networkToSTL(parsed), stl);
});

test('Round-trip: parseSCL → networkToSCL → parseSCL (shape stable)', () => {
  const input = 'Q0.0 := (I0.0 AND I0.1) OR NOT I0.2;';
  const r1 = stripIds(parseSCL(input));
  const r2 = stripIds(parseSCL(networkToSCL(parseSCL(input))));
  eq(r1, r2);
});

test('Round-trip: parseSTL → networkToSTL → parseSTL (shape stable)', () => {
  const input = 'A  I0.0\nAN I0.1\nO\nA  I0.2\n=  Q0.0';
  const r1 = stripIds(parseSTL(input));
  const r2 = stripIds(parseSTL(networkToSTL(parseSTL(input))));
  eq(r1, r2);
});

test('Round-trip: SCL ↔ STL consistency (single branch)', () => {
  const net = {
    branches: [[
      { id:'a', type:'NO', variable:'I0.0' },
      { id:'b', type:'NC', variable:'I0.1' },
      { id:'c', type:'NO', variable:'I0.2' },
    ]],
    coil: { variable:'Q0.0', type:'ASSIGN' },
  };
  // Both parsers should produce equivalent networks
  const viaScl = stripIds(parseSCL(networkToSCL(net)));
  const viaStl = stripIds(parseSTL(networkToSTL(net)));
  eq(viaScl, viaStl);
});

test('Round-trip: SCL ↔ STL consistency (two branches)', () => {
  const net = {
    branches: [
      [{ id:'a', type:'NO', variable:'A' }, { id:'b', type:'NC', variable:'B' }],
      [{ id:'c', type:'NO', variable:'C' }],
    ],
    coil: { variable:'Q1', type:'ASSIGN' },
  };
  const viaScl = stripIds(parseSCL(networkToSCL(net)));
  const viaStl = stripIds(parseSTL(networkToSTL(net)));
  eq(viaScl, viaStl);
});

/* ================================================================
   Summary
================================================================ */
console.log('\n' + '─'.repeat(46));
const total = passed + failed;
if (failed === 0) {
  console.log('\x1b[32m✓ Alle ' + total + ' Tests bestanden.\x1b[0m\n');
} else {
  console.log('\x1b[31m✗ ' + failed + ' von ' + total + ' Tests fehlgeschlagen:\x1b[0m');
  failures.forEach(f => console.log('  • ' + f.name));
  console.log();
  process.exit(1);
}
