import 'dotenv/config';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { createSdkMcpServer, query, tool, type HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { XrayClient, type XrayTest } from '../xray/client.js';
import { runPlaywright, type RunSummary } from '../tools/run-playwright.js';
import { checkToolUse } from './guardrails.js';
import { createDraftPr } from '../git/pr.js';

// ---------- CLI ----------
const argv = process.argv.slice(2);
const key = argv.find((a) => !a.startsWith('--'))?.toUpperCase();
const flag = (name: string) => argv.includes(`--${name}`);
const opt = (name: string, def: number) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? Number(argv[i + 1]) : def;
};
if (!key) {
  console.error('Usage: npm run agent -- <JIRA-KEY> [--pr] [--live] [--max-runs 6] [--max-usd 2] [--explore]');
  process.exit(1);
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.error('Missing ANTHROPIC_API_KEY in .env');
  process.exit(1);
}
if (flag('pr') && !process.env.GITHUB_TOKEN) {
  console.error('--pr needs GITHUB_TOKEN in .env (fine-grained token with Pull requests: read and write on this repo).');
  process.exit(1);
}

const cwd = process.cwd();
const MAX_RUNS = opt('max-runs', 6); // 1 first attempt + 5 fixes
const MAX_USD = opt('max-usd', 2);
const FLAKE_REPEAT = 3;
const specRel = `tests/${key}.spec.ts`;

// ---------- Load the Xray test ----------
async function loadTest(k: string): Promise<XrayTest> {
  const fixture = path.join(cwd, 'fixtures', 'xray', `${k}.json`);
  if (!flag('live') && existsSync(fixture)) {
    log(`Using saved steps from fixtures/xray/${k}.json (pass --live to refetch from Xray)`);
    return JSON.parse(await readFile(fixture, 'utf8'));
  }
  log(`Fetching ${k} from Xray...`);
  const t = await XrayClient.fromEnv().getTest(k);
  await mkdir(path.dirname(fixture), { recursive: true });
  await writeFile(fixture, JSON.stringify(t, null, 2) + '\n');
  return t;
}

// ---------- State shared by tools and hooks ----------
type Result = {
  status: 'passed' | 'failed' | 'possible_defect';
  summary: string;
  assumptions: string[];
  defectDetails?: string;
};
const state = {
  runs: [] as { kind: 'run' | 'flake-check'; summary: RunSummary }[],
  dirtySinceLastRun: true,
  lastRunPassed: false,
  flakeCheckPassed: false,
  blocked: [] as string[],
  touched: new Set<string>(),
  result: null as Result | null,
};

// ---------- Custom tools ----------
const runSpec = tool(
  'run_playwright_spec',
  `Run the Playwright spec ${specRel} and get a compact result: pass/fail, failed step, error, trace path. ` +
    `Budget: ${MAX_RUNS} normal runs. After it passes, call again with repeatEach=${FLAKE_REPEAT} once to prove it is not flaky.`,
  { repeatEach: z.number().int().min(1).max(5).optional().describe(`Use ${FLAKE_REPEAT} only for the final flakiness check`) },
  async ({ repeatEach }) => {
    const isFlakeCheck = (repeatEach ?? 1) > 1;
    if (!existsSync(path.join(cwd, specRel))) return text(`${specRel} does not exist yet. Write it first.`, true);
    if (isFlakeCheck) {
      if (!state.lastRunPassed || state.dirtySinceLastRun) {
        return text('Run the spec normally (no repeatEach) and get a pass after your last edit before the flakiness check.', true);
      }
    } else {
      const normalRuns = state.runs.filter((r) => r.kind === 'run').length;
      if (normalRuns >= MAX_RUNS) {
        return text(`Run budget of ${MAX_RUNS} is used up. Stop editing and call report_result with status "failed" and what you learned.`, true);
      }
    }
    log(isFlakeCheck ? `Flakiness check: running ${specRel} x${repeatEach}...` : `Run ${state.runs.length + 1}: ${specRel}...`);
    const summary = await runPlaywright(specRel, { repeatEach, cwd });
    state.runs.push({ kind: isFlakeCheck ? 'flake-check' : 'run', summary });
    state.dirtySinceLastRun = false;
    if (isFlakeCheck) state.flakeCheckPassed = summary.status === 'passed' && summary.flaky === 0;
    else {
      state.lastRunPassed = summary.status === 'passed';
      state.flakeCheckPassed = false;
    }
    log(`  -> ${summary.status}${summary.failures[0] ? `: ${summary.failures[0].failedStep ?? ''} ${firstLine(summary.failures[0].error)}` : ''}`);
    return text(JSON.stringify(summary, null, 2));
  },
);

const reportResult = tool(
  'report_result',
  'Call exactly once at the end with the outcome.',
  {
    status: z.enum(['passed', 'failed', 'possible_defect']),
    summary: z.string().describe('2-4 sentences: what the test covers and how it went'),
    assumptions: z.array(z.string()).describe('Anything you had to interpret or guess from the Xray steps'),
    defectDetails: z.string().optional().describe('For possible_defect: Xray expected vs. actual app behavior'),
  },
  async (args) => {
    if (args.status === 'passed' && (!state.lastRunPassed || state.dirtySinceLastRun || !state.flakeCheckPassed)) {
      return text(
        `Can't report "passed" yet: the latest version must pass a normal run and then the repeatEach=${FLAKE_REPEAT} flakiness check.`,
        true,
      );
    }
    state.result = args;
    return text('Recorded. You can stop now.');
  },
);

const qaServer = createSdkMcpServer({ name: 'qa', version: '1.0.0', tools: [runSpec, reportResult] });

// ---------- Guardrail hook ----------
const guard: HookCallback = async (input) => {
  if (input.hook_event_name !== 'PreToolUse') return {};
  const decision = checkToolUse(input.tool_name, input.tool_input, cwd);
  if (!decision.allow) {
    state.blocked.push(`${input.tool_name}: ${decision.reason}`);
    log(`  [blocked] ${input.tool_name}: ${decision.reason}`);
    return {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: decision.reason },
    };
  }
  if (['Write', 'Edit', 'MultiEdit'].includes(input.tool_name)) {
    state.dirtySinceLastRun = true;
    const f = (input.tool_input as any)?.file_path;
    if (f) state.touched.add(path.relative(cwd, path.resolve(cwd, f)).split(path.sep).join('/'));
  }
  return {};
};

// ---------- Prompt ----------
function buildPrompt(t: XrayTest, conventions: string): string {
  return `You are a senior QA automation engineer. Convert this Xray manual test into a Playwright/TypeScript test,
run it, and fix it until it passes.

## Xray test
${JSON.stringify(t, null, 2)}

## Target
- Write the test to ${specRel}. Reuse or extend page objects in pages/ (read them first).
- Base URL is configured in playwright.config.ts (use relative paths like page.goto('/')).

## Process
1. Read playwright.config.ts, CLAUDE.md and existing files in pages/ and tests/ to follow conventions.
2. Write ${specRel}: one test.step() per Xray step, with expect() for every expected result.
3. Call run_playwright_spec. If it fails, read the error and failed step, fix the test or page object, and run again.
4. When it passes, call run_playwright_spec with repeatEach=${FLAKE_REPEAT}.
5. Call report_result.

## Rules
- If the app's behavior contradicts an Xray expected result, do NOT change the assertion to match the app.
  Report status "possible_defect" with expected vs. actual.
- You can only edit files in tests/ and pages/. Blocked edits come back with a reason; adjust and continue.
- Keep the test readable for a human reviewer.

## Repository conventions (CLAUDE.md)
${conventions}`;
}

// ---------- Main ----------
async function main() {
  const t = await loadTest(key!);
  if (t.steps.length === 0) throw new Error(`${key} has no steps in Xray.`);
  const conventions = existsSync('CLAUDE.md') ? await readFile('CLAUDE.md', 'utf8') : '';
  log(`${t.key}: ${t.summary} (${t.steps.length} steps)`);

  const started = Date.now();
  let cost = 0;
  let turns = 0;
  let endReason = '';

  for await (const msg of query({
    prompt: buildPrompt(t, conventions),
    options: {
      cwd,
      model: process.env.AGENT_MODEL || undefined,
      maxTurns: 40,
      maxBudgetUsd: MAX_USD,
      tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep'],
      allowedTools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'mcp__qa__run_playwright_spec', 'mcp__qa__report_result',
        ...(flag('explore') ? ['mcp__playwright'] : [])],
      disallowedTools: ['Bash', 'WebFetch', 'WebSearch'],
      permissionMode: 'dontAsk',
      settingSources: [],
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      mcpServers: {
        qa: qaServer,
        ...(flag('explore')
          ? { playwright: { type: 'stdio' as const, command: process.platform === 'win32' ? 'npx.cmd' : 'npx', args: ['@playwright/mcp@latest', '--headless'] } }
          : {}),
      },
      hooks: { PreToolUse: [{ hooks: [guard] }] },
    },
  })) {
    if (msg.type === 'assistant') {
      for (const block of (msg as any).message?.content ?? []) {
        if (block.type === 'tool_use' && !String(block.name).startsWith('mcp__qa__')) {
          const target = block.input?.file_path ?? block.input?.pattern ?? block.input?.path ?? '';
          log(`  ${block.name} ${target}`);
        }
      }
    } else if (msg.type === 'result') {
      const r = msg as any;
      cost = r.total_cost_usd ?? 0;
      turns = r.num_turns ?? 0;
      endReason = r.subtype;
    }
  }

  const result: Result = state.result ?? {
    status: 'failed',
    summary: `Agent ended without reporting a result (${endReason || 'unknown reason'}).`,
    assumptions: [],
  };
  const normalRuns = state.runs.filter((r) => r.kind === 'run').length;
  const history = state.runs.map(({ kind, summary: r }) =>
    `${kind === 'flake-check' ? `flake check x${FLAKE_REPEAT}` : 'run'}: ${r.status} (${r.passed} passed, ${r.failed} failed, ${r.flaky} flaky)` +
    (r.failures[0] ? ` — ${r.failures[0].failedStep ?? ''} ${firstLine(r.failures[0].error)}` : '') +
    (r.runnerError ? ` — ${firstLine(r.runnerError)}` : ''));
  const seconds = Math.round((Date.now() - started) / 1000);

  // ---------- Draft PR ----------
  let prLine = '';
  if (flag('pr')) {
    if (result.status !== 'passed') {
      prLine = `- **PR:** not created (status is ${result.status}; only passing tests get a PR)`;
    } else {
      log('Creating draft PR...');
      try {
        const pr = await createDraftPr({
          cwd, test: t, specRel, touchedFiles: [...state.touched],
          githubToken: process.env.GITHUB_TOKEN!,
          jiraBaseUrl: process.env.JIRA_BASE_URL,
          run: { status: result.status, normalRuns, maxRuns: MAX_RUNS, flakeRepeat: FLAKE_REPEAT, costUsd: cost, turns, seconds,
            summary: result.summary, assumptions: result.assumptions, history },
        });
        prLine = `- **PR:** ${pr.url} (branch \`${pr.branch}\` → \`${pr.base}\`, ${pr.files.length} files)`;
      } catch (e) {
        prLine = `- **PR:** failed — ${(e as Error).message}`;
      }
    }
  }
  const report = [
    `# ${t.key}: ${t.summary}`,
    '',
    `- **Status:** ${result.status}`,
    `- **Spec:** ${specRel}`,
    `- **Runs:** ${normalRuns} (budget ${MAX_RUNS}); flakiness check: ${state.flakeCheckPassed ? `passed x${FLAKE_REPEAT}` : 'not passed'}`,
    `- **Turns:** ${turns}; **est. cost:** $${cost.toFixed(3)}; **time:** ${seconds}s`,
    ...(prLine ? [prLine] : []),
    '',
    '## Summary',
    result.summary,
    ...(result.defectDetails ? ['', '## Possible defect', result.defectDetails] : []),
    '',
    '## Assumptions',
    ...(result.assumptions.length ? result.assumptions.map((a) => `- ${a}`) : ['- none']),
    '',
    '## Run history',
    ...history.map((h, i) => `${i + 1}. ${h}`),
    ...(state.blocked.length ? ['', '## Blocked actions', ...state.blocked.map((b) => `- ${b}`)] : []),
    '',
  ].join('\n');

  await mkdir(path.join(cwd, '.agent-runs'), { recursive: true });
  const reportFile = path.join('.agent-runs', `${t.key}-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  await writeFile(reportFile, report);
  await writeFile(
    path.join(cwd, '.agent-runs', `${t.key}-latest.json`),
    JSON.stringify({ status: result.status, normalRuns, maxRuns: MAX_RUNS, flakeRepeat: FLAKE_REPEAT, costUsd: cost, turns, seconds,
      summary: result.summary, assumptions: result.assumptions, history }, null, 2),
  );
  console.log('\n' + report);
  console.log(`Report saved to ${reportFile}`);
  process.exit(result.status === 'passed' ? 0 : 1);
}

// ---------- helpers ----------
function text(s: string, isError = false) {
  return { content: [{ type: 'text' as const, text: s }], isError };
}
function firstLine(s: string) {
  return s.split('\n').find((l) => l.trim())?.trim().slice(0, 200) ?? '';
}
function log(s: string) {
  console.log(s);
}

main().catch((err) => {
  console.error(`\nError: ${(err as Error).message}`);
  process.exit(1);
});
