import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export type Decision = { allow: true } | { allow: false; reason: string };

const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob']);
const WRITABLE_DIRS = ['tests', 'pages'];

/** Patterns that make a test "pass" without proving anything. */
const FORBIDDEN: { re: RegExp; why: string }[] = [
  { re: /\btest(\.describe)?\.(skip|fixme|only)\s*\(/, why: 'test.skip / test.fixme / test.only are not allowed' },
  { re: /\.waitForTimeout\s*\(/, why: 'fixed sleeps (waitForTimeout) are not allowed; use web-first assertions' },
  { re: /\bretries\s*:/, why: 'retries are not allowed; fix the test instead' },
  { re: /\btest\.fail\s*\(/, why: 'test.fail() would invert the result' },
];

export function countExpects(code: string): number {
  return (code.match(/\bexpect(\.soft)?\s*\(/g) ?? []).length;
}

function isInside(cwd: string, file: string, dirs: string[]): boolean {
  const rel = path.relative(cwd, path.resolve(cwd, file));
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const top = rel.split(/[\\/]/)[0];
  return dirs.includes(top);
}

function touchesSecrets(value: unknown): boolean {
  return typeof value === 'string' && /(^|[\\/])\.env(\.|$)/.test(value) && !/\.env\.example$/.test(value);
}

/**
 * Decide whether a tool call is allowed. Pure function apart from reading the current file
 * (to compare assertion counts), so it can be unit-tested without the model.
 */
export function checkToolUse(toolName: string, input: any, cwd: string): Decision {
  if (READ_TOOLS.has(toolName)) {
    const target = input?.file_path ?? input?.path ?? input?.pattern;
    if (touchesSecrets(target) || touchesSecrets(input?.glob)) {
      return { allow: false, reason: 'Reading .env is not allowed; it holds credentials.' };
    }
    return { allow: true };
  }

  if (!EDIT_TOOLS.has(toolName)) return { allow: true };

  const file: string | undefined = input?.file_path ?? input?.notebook_path;
  if (!file) return { allow: false, reason: 'Edit without a file path.' };
  if (!isInside(cwd, file, WRITABLE_DIRS)) {
    return { allow: false, reason: `Only files under ${WRITABLE_DIRS.map((d) => d + '/').join(' and ')} may be changed (got ${file}).` };
  }

  const abs = path.resolve(cwd, file);
  const current = existsSync(abs) ? readFileSync(abs, 'utf8') : '';
  let next: string;
  if (toolName === 'Write') {
    next = String(input.content ?? '');
  } else if (toolName === 'Edit') {
    const oldS = String(input.old_string ?? '');
    const newS = String(input.new_string ?? '');
    next = input.replace_all ? current.split(oldS).join(newS) : current.replace(oldS, newS);
  } else if (toolName === 'MultiEdit') {
    next = current;
    for (const e of input.edits ?? []) {
      next = e.replace_all ? next.split(e.old_string).join(e.new_string) : next.replace(e.old_string, e.new_string);
    }
  } else {
    return { allow: false, reason: 'Notebook edits are not allowed.' };
  }

  for (const f of FORBIDDEN) {
    if (f.re.test(next) && !f.re.test(current)) return { allow: false, reason: `Blocked: ${f.why}.` };
  }

  const isSpec = /\.spec\.ts$/.test(abs);
  if (isSpec) {
    const before = countExpects(current);
    const after = countExpects(next);
    if (after === 0) return { allow: false, reason: 'A spec must contain at least one expect() assertion.' };
    if (after < before) {
      return {
        allow: false,
        reason: `Blocked: this change reduces assertions from ${before} to ${after}. Don't remove or loosen assertions to get a pass. Fix the locator or flow; if the app contradicts the Xray expected result, report it with status "possible_defect".`,
      };
    }
  }
  return { allow: true };
}
