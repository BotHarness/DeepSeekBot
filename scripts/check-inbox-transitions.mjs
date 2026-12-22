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

const quoted = (text) => [...text.matchAll(/'([^']*)'/gu)].map((match) => match[1]);

function topLevelWhere(sql) {
  let depth = 0;
  for (const token of sql.matchAll(/'(?:[^']|'')*'|[()]|\bWHERE\b/giu)) {
    if (token[0] === '(') depth += 1;
    else if (token[0] === ')') depth -= 1;
    else if (depth === 0 && token[0][0] !== "'") return token.index;
  }
  return sql.length;
}

function guardedStates(where, states) {
  const allowed = new Set();
  const guards = where.matchAll(
    /(?<!\w\.)\battempt_state\s*(?:(NOT\s+IN|IN)\s*\(([^)]*)\)|(=|<>|!=)\s*('[^']*'))/giu,
  );
  let found = false;
  for (const [, list, listed, compare, single] of guards) {
    found = true;
    const named = quoted(listed ?? single);
    const negative = /^NOT/iu.test(list ?? '') || compare === '<>' || compare === '!=';
    for (const state of states) if (named.includes(state) !== negative) allowed.add(state);
  }
  return found ? [...allowed] : undefined;
}

function assignedState(set) {
  const assignment = /\battempt_state\s*=\s*(\?|'[^']*'|CASE\b[\s\S]*?\bEND\b|\S+)/iu.exec(
    set.replace(/\bWHEN\b[\s\S]*?\bTHEN\b/giu, (when) => when.replace(/=/gu, '~')),
  )?.[1];
  if (assignment === undefined) return undefined;
  if (assignment.startsWith("'")) return { to: quoted(assignment) };
  if (!/^CASE\b/iu.test(assignment)) return { to: [] };
  const keepsRest = /\bELSE\s+attempt_state\s+END$/iu.test(assignment);
  const own = /^CASE\s+WHEN\s+attempt_state\s+IN\s*\(([^)]*)\)\s+THEN\b/iu.exec(assignment);
  const to = [...assignment.matchAll(/\b(?:THEN|ELSE)\s+('[^']*')/giu)].flatMap((match) =>
    quoted(match[1]),
  );
  return keepsRest && own ? { to, from: quoted(own[1]) } : { to };
}

export function scanTransitions(file, source, table) {
  if (!/UPDATE\s+inbox_admissions\b/iu.test(source)) return { updates: 0, errors: [] };
  const states = Object.keys(table);
  const errors = [];
  let updates = 0;

  function check(sql, start) {
    for (const match of sql.matchAll(/\bUPDATE\s+inbox_admissions\b[^;]*/giu)) {
      const line = start + (sql.slice(0, match.index).match(/\n/gu)?.length ?? 0);
      const at = topLevelWhere(match[0]);
      const assigned = assignedState(match[0].slice(0, at));
      if (assigned === undefined) continue;
      updates += 1;
      const where = `${file}:${line}`;
      const from = assigned.from ?? guardedStates(match[0].slice(at), states);
      if (!assigned.to.length) {
        errors.push(`${where}: write the new attempt_state as a literal or a CASE of literals`);
        continue;
      }
      if (from === undefined) {
        errors.push(`${where}: WHERE must name the attempt_state values this update may leave`);
        continue;
      }
      for (const state of [...from, ...assigned.to])
        if (!states.includes(state)) errors.push(`${where}: unknown attempt_state ${state}`);
      for (const before of from.filter((state) => states.includes(state)))
        for (const after of assigned.to.filter((state) => states.includes(state)))
          if (before !== after && !table[before].includes(after))
            errors.push(`${where}: ${before} to ${after} is not in ${TABLE}`);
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
