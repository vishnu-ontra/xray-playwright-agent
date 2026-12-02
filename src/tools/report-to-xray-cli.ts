import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { XrayClient, type XrayTest } from '../xray/client.js';
import { buildExecution } from '../xray/report.js';

/**
 * Send Playwright results to Xray as a Test Execution.
 *   npm run xray:report                      # uses test-results/results.json
 *   npm run xray:report -- --dry-run         # build the payload only, don't send
 *   npm run xray:report -- --report path.json --execution SCRUM-12   # update an existing Test Execution
 */
const argv = process.argv.slice(2);
const opt = (n: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const dryRun = argv.includes('--dry-run');
const skipIfNoCredentials = argv.includes('--skip-if-no-credentials');
const reportPath = opt('report') ?? path.join('test-results', 'results.json');
const projectKey = (opt('project') ?? process.env.XRAY_PROJECT_KEY ?? 'SCRUM').toUpperCase();
const testExecutionKey = opt('execution') ?? process.env.XRAY_TEST_EXECUTION_KEY ?? undefined;

function gitSha(): string | undefined {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return undefined;
  }
}

function loadFixture(key: string): XrayTest | undefined {
  const f = path.join('fixtures', 'xray', `${key}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : undefined;
}

if (skipIfNoCredentials && !dryRun && (!process.env.XRAY_CLIENT_ID || !process.env.XRAY_CLIENT_SECRET)) {
  console.log('XRAY_CLIENT_ID / XRAY_CLIENT_SECRET not set; skipping the Xray report.');
  process.exit(0);
}

try {
  if (!existsSync(reportPath)) throw new Error(`No Playwright JSON report at ${reportPath}. Run "npx playwright test" first.`);
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const runUrl = process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : undefined;

  const { payload, untagged } = buildExecution(report, {
    projectKey, testExecutionKey, revision: gitSha(), runUrl, baseUrl: process.env.BASE_URL, loadTest: loadFixture,
  });

  mkdirSync('test-results', { recursive: true });
  const out = path.join('test-results', 'xray-execution.json');
  writeFileSync(out, JSON.stringify(payload, null, 2));

  console.log(payload.info.summary);
  for (const t of payload.tests) {
    const steps = t.steps ? `  steps: ${t.steps.map((s) => (s.status === 'PASSED' ? '✓' : s.status === 'FAILED' ? '✗' : '·')).join('')}` : '';
    console.log(`  ${t.status === 'PASSED' ? '✓' : t.status === 'FAILED' ? '✗' : '·'} ${t.testKey} ${t.status}${steps}`);
  }
  if (untagged.length) console.log(`  (not sent, no Jira key: ${untagged.join('; ')})`);
  if (!payload.tests.length) throw new Error(`No tests tagged with a ${projectKey}-<n> key in the report; nothing to send.`);

  if (dryRun) {
    console.log(`\nDry run: payload written to ${out}, nothing sent.`);
  } else {
    const res = await XrayClient.fromEnv().importExecution(payload);
    const jira = process.env.JIRA_BASE_URL ? `${process.env.JIRA_BASE_URL.replace(/\/+$/, '')}/browse/${res.key}` : res.key;
    console.log(`\nTest Execution ${testExecutionKey ? 'updated' : 'created'}: ${jira}`);
  }
} catch (e) {
  console.error(`Error: ${(e as Error).message}`);
  process.exit(1);
}
