import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { XrayTest } from './client.js';

/** Xray Cloud execution statuses. */
export type XrayStatus = 'PASSED' | 'FAILED' | 'TODO';

export interface XrayStepResult {
  status: XrayStatus;
  comment?: string;
  actualResult?: string;
}

export interface XrayTestResult {
  testKey: string;
  start: string;
  finish: string;
  status: XrayStatus;
  comment: string;
  steps?: XrayStepResult[];
  evidence?: { data: string; filename: string; contentType: string }[];
}

export interface XrayExecutionPayload {
  testExecutionKey?: string;
  info: {
    project: string;
    summary: string;
    description: string;
    startDate: string;
    finishDate: string;
    revision?: string;
  };
  tests: XrayTestResult[];
}

export interface BuildOptions {
  projectKey: string;
  /** Loads Xray test definitions (for step counts); return undefined if unknown. */
  loadTest?: (key: string) => XrayTest | undefined;
  testExecutionKey?: string;
  revision?: string;
  runUrl?: string;
  baseUrl?: string;
  /** Resolve attachment paths that are relative (defaults to cwd). */
  cwd?: string;
  maxEvidenceBytes?: number;
}

export interface BuildResult {
  payload: XrayExecutionPayload;
  /** Tests in the report that have no Jira key tag and were left out. */
  untagged: string[];
}

const ANSI = /\x1b\[[0-9;]*m/g;
const KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;

/** Xray wants ISO 8601 with an explicit offset. */
export function xrayDate(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, '+00:00');
}

function toStatus(s: string | undefined): XrayStatus {
  if (s === 'passed') return 'PASSED';
  if (s === 'skipped' || !s) return 'TODO';
  return 'FAILED'; // failed, timedOut, interrupted
}

function clip(s: string, n = 1500): string {
  const t = s.replace(ANSI, '').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

/** Find the Jira key for a spec: a tag like @SCRUM-5 (Playwright stores it as "SCRUM-5"), else a "SCRUM-5:" title prefix. */
export function specKey(spec: any, projectKey: string): string | undefined {
  const tags: string[] = (spec.tags ?? []).map((t: string) => t.replace(/^@/, ''));
  const fromTag = tags.find((t) => KEY_RE.test(t) && t.startsWith(`${projectKey}-`));
  if (fromTag) return fromTag;
  const m = String(spec.title ?? '').match(/^([A-Z][A-Z0-9_]+-\d+):/);
  return m && m[1].startsWith(`${projectKey}-`) ? m[1] : undefined;
}

/** Map Playwright test.step() results ("Step <n>: ...") onto the Xray step list. */
function stepResults(result: any, stepCount: number): XrayStepResult[] | undefined {
  if (!stepCount) return undefined;
  const out: XrayStepResult[] = Array.from({ length: stepCount }, () => ({ status: 'TODO' as XrayStatus }));
  let matched = 0;
  for (const st of result.steps ?? []) {
    const m = String(st.title).match(/^Step (\d+)\b/);
    if (!m) continue;
    const i = Number(m[1]) - 1;
    if (i < 0 || i >= stepCount) continue;
    matched++;
    out[i] = st.error
      ? { status: 'FAILED', actualResult: clip(String(st.error.message ?? st.error.value ?? 'Step failed'), 1000) }
      : { status: 'PASSED' };
  }
  // A step that threw is sometimes recorded only on the test, not the step: mark the first unrun step as failed.
  if (toStatus(result.status) === 'FAILED' && !out.some((s) => s.status === 'FAILED')) {
    const firstTodo = out.findIndex((s) => s.status === 'TODO');
    if (firstTodo >= 0) out[firstTodo] = { status: 'FAILED', actualResult: clip(String(result.error?.message ?? 'Failed'), 1000) };
  }
  return matched ? out : undefined;
}

function evidence(result: any, cwd: string, maxBytes: number) {
  const out: { data: string; filename: string; contentType: string }[] = [];
  for (const a of result.attachments ?? []) {
    if (a.name !== 'screenshot' || !a.path) continue;
    const p = path.isAbsolute(a.path) ? a.path : path.join(cwd, a.path);
    if (!existsSync(p) || statSync(p).size > maxBytes) continue;
    out.push({ data: readFileSync(p).toString('base64'), filename: path.basename(p), contentType: a.contentType ?? 'image/png' });
  }
  return out.length ? out : undefined;
}

/**
 * Convert a Playwright JSON report into an Xray execution payload.
 * Tests tagged with a Jira key of `projectKey` become Xray test results; repeated runs of the same
 * test (repeatEach / several projects) are folded into one: FAILED if any attempt failed.
 */
export function buildExecution(report: any, o: BuildOptions): BuildResult {
  const cwd = o.cwd ?? process.cwd();
  const maxBytes = o.maxEvidenceBytes ?? 4 * 1024 * 1024;
  const byKey = new Map<string, { attempts: any[]; title: string }>();
  const untagged: string[] = [];

  const walk = (suite: any) => {
    for (const spec of suite.specs ?? []) {
      const key = specKey(spec, o.projectKey);
      if (!key) {
        untagged.push(spec.title);
        continue;
      }
      const entry = byKey.get(key) ?? { attempts: [] as any[], title: spec.title };
      for (const t of spec.tests ?? []) {
        const last = t.results?.[t.results.length - 1]; // last retry is the outcome
        if (last) entry.attempts.push({ ...last, retries: (t.results?.length ?? 1) - 1, project: t.projectName });
      }
      byKey.set(key, entry);
    }
    for (const c of suite.suites ?? []) walk(c);
  };
  for (const s of report.suites ?? []) walk(s);

  const tests: XrayTestResult[] = [];
  for (const [key, { attempts }] of byKey) {
    if (!attempts.length) continue;
    const starts = attempts.map((a) => new Date(a.startTime).getTime());
    const ends = attempts.map((a) => new Date(a.startTime).getTime() + (a.duration ?? 0));
    const failed = attempts.filter((a) => toStatus(a.status) === 'FAILED');
    const allSkipped = attempts.every((a) => toStatus(a.status) === 'TODO');
    const status: XrayStatus = failed.length ? 'FAILED' : allSkipped ? 'TODO' : 'PASSED';
    const shown = failed[0] ?? attempts[0];
    const def = o.loadTest?.(key);
    const comment = [
      `Automated by Playwright (${attempts.length} attempt${attempts.length > 1 ? 's' : ''}${failed.length ? `, ${failed.length} failed` : ''}).`,
      attempts.some((a) => a.retries) ? 'Note: passed only after a retry.' : '',
      failed.length ? `Error: ${clip(String(shown.error?.message ?? shown.errors?.[0]?.message ?? 'unknown'))}` : '',
      o.runUrl ? `Run: ${o.runUrl}` : '',
    ].filter(Boolean).join('\n');

    tests.push({
      testKey: key,
      start: xrayDate(new Date(Math.min(...starts))),
      finish: xrayDate(new Date(Math.max(...ends))),
      status,
      comment,
      steps: stepResults(shown, def?.steps.length ?? 0),
      evidence: failed.length ? evidence(shown, cwd, maxBytes) : undefined,
    });
  }
  tests.sort((a, b) => a.testKey.localeCompare(b.testKey, undefined, { numeric: true }));

  const started = new Date(report.stats?.startTime ?? Date.now());
  const finished = new Date(started.getTime() + (report.stats?.duration ?? 0));
  const passed = tests.filter((t) => t.status === 'PASSED').length;
  const failedCount = tests.filter((t) => t.status === 'FAILED').length;
  const summary = `Playwright run ${xrayDate(started).slice(0, 16).replace('T', ' ')} UTC${o.revision ? ` @ ${o.revision.slice(0, 7)}` : ''}: ${passed} passed, ${failedCount} failed`;
  const description = [
    'Automated results imported from Playwright.',
    o.baseUrl ? `Base URL: ${o.baseUrl}` : '',
    o.revision ? `Commit: ${o.revision}` : '',
    o.runUrl ? `CI run: ${o.runUrl}` : '',
    untagged.length ? `Not linked to Xray (no Jira key tag): ${untagged.join('; ')}` : '',
  ].filter(Boolean).join('\n');

  return {
    payload: {
      ...(o.testExecutionKey ? { testExecutionKey: o.testExecutionKey } : {}),
      info: { project: o.projectKey, summary, description, startDate: xrayDate(started), finishDate: xrayDate(finished), ...(o.revision ? { revision: o.revision } : {}) },
      tests,
    },
    untagged,
  };
}
