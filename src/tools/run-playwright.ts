import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

export interface FailureInfo {
  title: string;
  error: string;
  location?: string;
  failedStep?: string;
  tracePath?: string;
  screenshotPath?: string;
}

export interface RunSummary {
  spec: string;
  status: 'passed' | 'failed' | 'error';
  passed: number;
  failed: number;
  skipped: number;
  flaky: number;
  durationMs: number;
  failures: FailureInfo[];
  /** Set when Playwright itself could not run (bad path, syntax error, missing browsers...). */
  runnerError?: string;
}

const ANSI = /\x1b\[[0-9;]*m/g;
const MAX_ERROR_CHARS = 1500;

/**
 * Run one Playwright spec and return a compact summary that is cheap to put in a model's context.
 * `repeatEach` > 1 is used for the flakiness check before opening a PR.
 */
export async function runPlaywright(specPath: string, opts: { repeatEach?: number; cwd?: string } = {}): Promise<RunSummary> {
  const cwd = opts.cwd ?? process.cwd();
  const runDir = path.join(cwd, '.agent-runs');
  await mkdir(runDir, { recursive: true });
  const jsonFile = path.join(runDir, `results-${Date.now()}.json`);
  const cli = path.join(cwd, 'node_modules', '@playwright', 'test', 'cli.js');

  const args = [cli, 'test', specPath, '--reporter=json'];
  if (opts.repeatEach && opts.repeatEach > 1) args.push(`--repeat-each=${opts.repeatEach}`);

  const started = Date.now();
  const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: jsonFile, PLAYWRIGHT_JSON_OUTPUT_NAME: jsonFile },
    });
    let err = '';
    child.stderr.on('data', (d) => (err += d.toString()));
    child.stdout.resume();
    child.on('close', (c) => resolve({ code: c, stderr: err }));
    child.on('error', (e) => resolve({ code: -1, stderr: String(e) }));
  });

  let report: any;
  try {
    report = JSON.parse(await readFile(jsonFile, 'utf8'));
  } catch {
    return {
      spec: specPath, status: 'error', passed: 0, failed: 0, skipped: 0, flaky: 0,
      durationMs: Date.now() - started, failures: [],
      runnerError: (stderr || `Playwright exited with code ${code} and wrote no report.`).replace(ANSI, '').slice(0, MAX_ERROR_CHARS),
    };
  }

  const failures: FailureInfo[] = [];
  const walk = (suite: any, titles: string[]) => {
    const t = suite.title ? [...titles, suite.title] : titles;
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const last = test.results?.[test.results.length - 1];
        if (!last || last.status === 'passed' || last.status === 'skipped') continue;
        const err = last.error ?? last.errors?.[0] ?? {};
        const attachments: any[] = last.attachments ?? [];
        failures.push({
          title: [...t, spec.title].filter(Boolean).join(' › '),
          error: String(err.message ?? err.value ?? 'Unknown error').replace(ANSI, '').slice(0, MAX_ERROR_CHARS),
          location: err.location ? `${err.location.file}:${err.location.line}:${err.location.column}` : undefined,
          failedStep: findFailedStep(last.steps),
          tracePath: attachments.find((a) => a.name === 'trace')?.path,
          screenshotPath: attachments.find((a) => a.name === 'screenshot')?.path,
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child, t);
  };
  for (const s of report.suites ?? []) walk(s, []);

  const stats = report.stats ?? {};
  const failed = stats.unexpected ?? failures.length;
  const runnerErrors: any[] = report.errors ?? [];
  return {
    spec: specPath,
    status: runnerErrors.length && !stats.expected ? 'error' : failed > 0 ? 'failed' : 'passed',
    passed: stats.expected ?? 0,
    failed,
    skipped: stats.skipped ?? 0,
    flaky: stats.flaky ?? 0,
    durationMs: Math.round(stats.duration ?? Date.now() - started),
    failures,
    runnerError: runnerErrors.length
      ? runnerErrors.map((e) => String(e.message ?? e).replace(ANSI, '')).join('\n').slice(0, MAX_ERROR_CHARS)
      : undefined,
  };
}

/** Return the title of the deepest test.step() that has an error, e.g. "Step 2: Enter the username...". */
function findFailedStep(steps: any[] | undefined): string | undefined {
  if (!steps) return undefined;
  for (const s of steps) {
    if (s.error) return findFailedStep(s.steps) ?? s.title;
  }
  return undefined;
}
