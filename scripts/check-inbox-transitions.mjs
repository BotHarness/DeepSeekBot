#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from '@babel/parser';
import babelTraverse from '@babel/traverse';
import { isTableOwnerSource } from './table-owner-sql.mjs';

const traverse = babelTraverse.default ?? babelTraverse;
const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const TABLE = 'scripts/inbox-admission-transitions.json';

const STATEMENT =
  /\b(?:UPDATE(?:\s+OR\s+\w+)?|INSERT(?:\s+OR\s+\w+)?\s+INTO)\s+(?:\w+\s*\.\s*)?["'`[]?inbox_admissions\b["'`\]]?(?:'(?:[^']|'')*'|[^;'])*/giu;
const TOKENS =
  /'(?:[^']|'')*'|[()]|\b(?:AND|OR|BETWEEN|CASE|WHEN|THEN|ELSE|END|WHERE|RETURNING)\b/giu;

const quoted = (text) => [...text.matchAll(/'([^']*)'/gu)].map((match) => match[1]);

const withoutComments = (sql) =>
  sql.replace(/'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//gu, (part) =>
    part.startsWith("'") ? part : part.replace(/[^\n]/gu, ' '),
  );

function splitAt(sql, words) {
  const parts = [];
  let depth = 0;
  let from = 0;
  let between = false;
  for (const { 0: token, index } of sql.matchAll(TOKENS)) {
    const word = token.toUpperCase();
    if (depth === 0 && words.includes(word) && !(between && word === 'AND')) {
      parts.push(sql.slice(from, index));
      from = index + token.length;
    }
    if (word === '(' || word === 'CASE') depth += 1;
    else if (word === ')' || word === 'END') depth -= 1;
    else if (depth === 0 && word === 'BETWEEN') between = true;
    else if (depth === 0 && word === 'AND') between = false;
  }
  return [...parts, sql.slice(from)];
}

const GUARD =
  /^(?:inbox_admissions\s*\.\s*)?attempt_state\s*(?:(NOT\s+IN|IN)\s*(\((?:\s*'[^']*'\s*,?)+\))|(==?|<>|!=)\s*('[^']*'))$/iu;

function unwrapped(condition) {
  const text = condition.trim();
  if (!text.startsWith('(')) return text;
  let depth = 0;
  for (const { 0: token, index } of text.matchAll(TOKENS)) {
    if (token === '(') depth += 1;
    else if (token === ')') depth -= 1;
    if (depth === 0) return index === text.length - 1 ? unwrapped(text.slice(1, -1)) : text;
  }
  return text;
}

function possibleStates(condition, states, unknown) {
  const reach = (part) => possibleStates(part, states, unknown);
  const any = splitAt(condition, ['OR']);
  if (any.length > 1) {
    const reached = any.map(reach);
    return states.filter((state) => reached.some((part) => part.includes(state)));
  }
  const all = splitAt(condition, ['AND']);
  if (all.length > 1) {
    const reached = all.map(reach);
    return states.filter((state) => reached.every((part) => part.includes(state)));
  }
  const text = unwrapped(condition);
  if (text !== condition.trim()) return reach(text);
  const guard = GUARD.exec(text);
  if (!guard) return states;
  const [, list, listed, compare, single] = guard;
  const named = quoted(listed ?? single);
  unknown.push(...named.filter((state) => !states.includes(state)));
  const negative = /^NOT/iu.test(list ?? '') || compare === '<>' || compare === '!=';
  return states.filter((state) => named.includes(state) !== negative);
}

function newStates(value, from, states, unknown) {
  const text = value.trim();
  if (/^(?:inbox_admissions\s*\.\s*)?attempt_state$/iu.test(text)) return [];
  if (/^'[^']*'$/u.test(text)) return [{ from, to: quoted(text)[0] }];
  const body = /^CASE\b([\s\S]*)\bEND$/iu.exec(text)?.[1];
  if (body === undefined) return undefined;
  const [arms, otherwise] = splitAt(body, ['ELSE']);
  if (otherwise === undefined) return undefined;
  const [subject, ...whens] = splitAt(arms, ['WHEN']);
  let left = from;
  const changes = whens.map((arm) => {
    const [condition, result] = splitAt(arm, ['THEN']);
    const reach = subject.trim() ? states : possibleStates(condition, states, unknown);
    const reached = left.filter((state) => reach.includes(state));
    if (!subject.trim() && GUARD.test(unwrapped(condition)))
      left = left.filter((state) => !reach.includes(state));
    return newStates(result, reached, states, unknown);
  });
  changes.push(newStates(otherwise, left, states, unknown));
  return changes.includes(undefined) ? undefined : changes.flat();
}

function assignedValue(set) {
  const blank = (part) => ' '.repeat(part.length);
  const plain = set.replace(/'(?:[^']|'')*'/gu, blank);
  let flat = plain;
  while (/\([^()]*\)/u.test(flat)) flat = flat.replace(/\([^()]*\)/gu, blank);
  if (/(?:^|,)\s*["`[]?\?["`\]]?\s*(?:=|,|$)/u.test(flat)) return '?';
  if (/(?:^|,)\s*\([^()]*\?[^()]*\)\s*=/u.test(plain)) return '?';
  if (/\([^()]*\battempt_state\b[^()]*\)\s*=/iu.test(plain)) return '?';
  const start = /(?:^|[\s,(])["`[]?attempt_state["`\]]?\s*=(?!=)/iu.exec(
    plain.replace(/\bCASE\b[\s\S]*?\bEND\b/giu, blank),
  );
  if (!start) return undefined;
  const rest = set.slice(start.index + start[0].length);
  let depth = 0;
  for (const { 0: token, index } of rest.matchAll(/'(?:[^']|'')*'|[(),]|\b(?:CASE|END)\b/giu)) {
    if (token === '(' || /^CASE$/iu.test(token)) depth += 1;
    else if (token === ')' || /^END$/iu.test(token)) depth -= 1;
    else if (token === ',' && depth === 0) return rest.slice(0, index);
  }
  return rest;
}

export function scanTransitions(file, source, table) {
  if (!/inbox_admissions/iu.test(source)) return { updates: 0, errors: [] };
  const states = Object.keys(table);
  const errors = [];
  let updates = 0;

  function check(text, start) {
    const sql = withoutComments(text);
    for (const match of sql.matchAll(STATEMENT)) {
      const statement = /^INSERT/iu.test(match[0])
        ? /\bDO\s+UPDATE\s+SET\b[\s\S]*/iu.exec(match[0])?.[0]
        : match[0];
      if (statement === undefined) continue;
      const [set, ...where] = splitAt(splitAt(statement, ['RETURNING'])[0], ['WHERE']);
      const value = assignedValue(set.replace(/^[\s\S]*?\bSET\b/iu, ' '));
      if (value === undefined) continue;
      updates += 1;
      const at = `${file}:${start + (sql.slice(0, match.index).match(/\n/gu)?.length ?? 0)}`;
      const unknown = [];
      const from = where.length ? possibleStates(where.join(' '), states, unknown) : states;
      const changes = newStates(value, from, states, unknown);
      if (changes === undefined)
        errors.push(`${at}: write the new attempt_state as a literal or a CASE of literals`);
      const pairs = new Set();
      for (const change of changes ?? []) {
        if (!states.includes(change.to)) unknown.push(change.to);
        else
          for (const before of change.from)
            if (before !== change.to && !table[before].includes(change.to))
              pairs.add(`${before} to ${change.to}`);
      }
      for (const state of new Set(unknown)) errors.push(`${at}: unknown attempt_state ${state}`);
      for (const pair of pairs)
        errors.push(
          `${at}: may change ${pair}, which ${TABLE} does not allow; name the states it leaves in WHERE`,
        );
    }
  }

  const ast = parse(source, {
    sourceType: 'unambiguous',
    plugins: file.endsWith('x') ? ['jsx', 'typescript'] : ['typescript'],
  });
  traverse(ast, {
    StringLiteral: ({ node }) => check(node.value, node.loc.start.line),
    TemplateLiteral: ({ node }) =>
      check(node.quasis.map((part) => part.value.cooked).join('?'), node.loc.start.line),
  });
  return { updates, errors };
}

export function checkInboxTransitions(root = ROOT) {
  const table = JSON.parse(readFileSync(resolve(root, TABLE), 'utf8'));
  const files = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'packages'],
    { cwd: root, encoding: 'utf8', windowsHide: true, shell: false },
  );
  const errors = [];
  let updates = 0;
  for (const file of new Set(files.split('\0'))) {
    if (!isTableOwnerSource(file) || file.endsWith('.sql') || !existsSync(resolve(root, file)))
      continue;
    const result = scanTransitions(file, readFileSync(resolve(root, file), 'utf8'), table);
    updates += result.updates;
    errors.push(...result.errors);
  }
  if (updates === 0) errors.push('no inbox_admissions state update found; the scan is broken');
  return { updates, errors };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { updates, errors } = checkInboxTransitions();
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else console.log(`inbox transitions: ${updates} updates follow ${TABLE}`);
}
