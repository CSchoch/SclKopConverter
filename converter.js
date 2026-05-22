'use strict';

/* ================================================================
   converter.js – pure conversion logic (no DOM)
   Works both as a browser <script> (globals) and as a
   Node.js module (require('./converter.js')).
================================================================ */

/* ── uid ──────────────────────────────── */
let _id = 0;
function uid() { return 'e' + (++_id); }
function _resetId() { _id = 0; } // used in tests to get deterministic IDs

/* ================================================================
   CONVERSION: NETWORK → SCL
   Network shape:
     { branches: Contact[][], coil: { variable, type } }
   Contact shape:
     { id, type: 'NO'|'NC', variable }
================================================================ */
function networkToSCL(net) {
  const valid = net.branches.filter(b => b.length > 0);
  if (!valid.length) return net.coil.variable + ' := FALSE;';

  const branchExprs = valid.map(branch => {
    const terms = branch.map(c =>
      c.type === 'NC' ? 'NOT ' + c.variable : c.variable
    );
    return terms.length === 1 ? terms[0] : '(' + terms.join(' AND ') + ')';
  });

  let expr = branchExprs.length === 1
    ? branchExprs[0]
    : branchExprs.join('\n    OR ');

  if (net.coil.type === 'SET')
    return 'IF ' + expr + ' THEN\n    SET ' + net.coil.variable + ';\nEND_IF;';
  if (net.coil.type === 'RESET')
    return 'IF ' + expr + ' THEN\n    RESET ' + net.coil.variable + ';\nEND_IF;';
  return net.coil.variable + ' := ' + expr + ';';
}

/* ================================================================
   CONVERSION: NETWORK → STL (Simatic AWL)
================================================================ */
function networkToSTL(net) {
  const valid = net.branches.filter(b => b.length > 0);
  if (!valid.length) return '=  ' + net.coil.variable;

  const lines = [];
  valid.forEach((branch, i) => {
    if (i > 0) lines.push('O');
    branch.forEach(c =>
      lines.push((c.type === 'NC' ? 'AN ' : 'A  ') + c.variable)
    );
  });
  lines.push('=  ' + net.coil.variable);
  return lines.join('\n');
}

/* ================================================================
   SCL PARSER HELPERS
================================================================ */
function tokenize(s) {
  const toks = [];
  let i = 0;
  while (i < s.length) {
    if (/\s/.test(s[i])) { i++; continue; }
    if (s[i] === '(' || s[i] === ')') { toks.push(s[i++]); continue; }
    let j = i;
    while (j < s.length && !/[\s()]/.test(s[j])) j++;
    toks.push(s.slice(i, j));
    i = j;
  }
  return toks;
}

function parseExpr(str) {
  const toks = tokenize(str);
  let pos = 0;
  const peek = () => toks[pos];
  const eat  = () => toks[pos++];
  const need = t => { if (toks[pos] !== t) throw new Error('Expected ' + t + ', got ' + toks[pos]); pos++; };

  function or() {
    let l = and();
    while (peek() && peek().toUpperCase() === 'OR') { eat(); l = { t:'OR', l, r:and() }; }
    return l;
  }
  function and() {
    let l = not();
    while (peek() && peek().toUpperCase() === 'AND') { eat(); l = { t:'AND', l, r:not() }; }
    return l;
  }
  function not() {
    if (peek() && peek().toUpperCase() === 'NOT') { eat(); return { t:'NOT', v:atom() }; }
    return atom();
  }
  function atom() {
    const t = peek();
    if (!t) throw new Error('Unexpected end of expression');
    if (t === '(')           { eat(); const e = or(); need(')'); return e; }
    if (/^true$/i.test(t))  { eat(); return { t:'CONST', v:true  }; }
    if (/^false$/i.test(t)) { eat(); return { t:'CONST', v:false }; }
    eat();
    return { t:'VAR', name:t };
  }
  return or();
}

function treeToBranches(tree) {
  function flatOr(n) {
    if (n.t === 'OR') return [...flatOr(n.l), ...flatOr(n.r)];
    return [n];
  }
  function flatAnd(n) {
    if (n.t === 'AND') return [...flatAnd(n.l), ...flatAnd(n.r)];
    return [n];
  }
  function nodeStr(n) {
    if (n.t === 'VAR') return n.name;
    if (n.t === 'NOT') return 'NOT_' + nodeStr(n.v);
    if (n.t === 'AND') return nodeStr(n.l) + '_AND_' + nodeStr(n.r);
    if (n.t === 'OR')  return nodeStr(n.l) + '_OR_'  + nodeStr(n.r);
    return '?';
  }
  function nodeToContact(n) {
    if (n.t === 'VAR')                       return { id:uid(), type:'NO', variable:n.name   };
    if (n.t === 'NOT' && n.v.t === 'VAR')   return { id:uid(), type:'NC', variable:n.v.name };
    return { id:uid(), type:'NO', variable:nodeStr(n) };
  }
  return flatOr(tree).map(branch => flatAnd(branch).map(nodeToContact));
}

/* ================================================================
   PARSER: SCL → NETWORK
================================================================ */
function parseSCL(text) {
  text = text.trim().replace(/\n/g, ' ');
  const m = text.match(/^(\w[\w.%]*)\s*:=\s*(.+?)\s*;?\s*$/i);
  if (!m) return null;
  const coilVar = m[1];
  try {
    const tree = parseExpr(m[2].trim());
    const branches = treeToBranches(tree);
    if (!branches.length) return null;
    return { branches, coil: { variable: coilVar, type: 'ASSIGN' } };
  } catch (e) { return null; }
}

/* ================================================================
   PARSER: STL → NETWORK
================================================================ */
function parseSTL(text) {
  const lines = text.split('\n')
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('//') && !l.startsWith('(*'));
  if (!lines.length) return null;

  const branches = [];
  let cur = [];
  let coilVar = null;

  for (const line of lines) {
    const up = line.toUpperCase();

    const eq = line.match(/^=\s*(\S+)/);
    if (eq) {
      coilVar = eq[1];
      if (cur.length) { branches.push(cur); cur = []; }
      continue;
    }
    if (/^O\s*$/.test(up)) {
      if (cur.length) { branches.push(cur); cur = []; }
      continue;
    }
    const an = line.match(/^AN\s+(\S+)/i);
    if (an) { cur.push({ id:uid(), type:'NC', variable:an[1] }); continue; }
    const a  = line.match(/^A\s+(\S+)/i);
    if (a)  { cur.push({ id:uid(), type:'NO', variable:a[1]  }); continue; }
    const on = line.match(/^ON\s+(\S+)/i);
    if (on) { if (cur.length) branches.push(cur); cur = [{ id:uid(), type:'NC', variable:on[1] }]; continue; }
    const ov = line.match(/^O\s+(\S+)/i);
    if (ov) { if (cur.length) branches.push(cur); cur = [{ id:uid(), type:'NO', variable:ov[1] }]; continue; }
  }
  if (cur.length) branches.push(cur);
  if (!branches.length) return null;
  return { branches, coil: { variable: coilVar || 'Q0.0', type: 'ASSIGN' } };
}

/* ================================================================
   EXPORT (Node.js / CommonJS)
================================================================ */
if (typeof module !== 'undefined') {
  module.exports = {
    uid, _resetId,
    networkToSCL, networkToSTL,
    parseSCL, parseSTL,
    // internals exposed for unit testing
    tokenize, parseExpr, treeToBranches,
  };
}
