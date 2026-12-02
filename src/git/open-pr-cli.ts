import 'dotenv/config';
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { XrayTest } from '../xray/client.js';
import { buildPrBody, githubCreatePull, parseGitHubRemote, type PrRunInfo } from './pr.js';

/**
 * Open a draft PR for an agent branch that was already pushed (e.g. after fixing a token).
 * Usage: npm run open-pr -- SCRUM-5 [branch-name]
 */
const exec = promisify(execFile);
const git = async (...a: string[]) => (await exec('git', a, { windowsHide: true })).stdout.trim();
const cwd = process.cwd();
const key = process.argv[2]?.toUpperCase();
if (!key) {
  console.error('Usage: npm run open-pr -- <JIRA-KEY> [branch]');
  process.exit(1);
}
if (!process.env.GITHUB_TOKEN) {
  console.error('Missing GITHUB_TOKEN in .env');
  process.exit(1);
}

/** Read run info: the JSON the agent saves, or fall back to parsing its latest Markdown report. */
function loadRunInfo(k: string): PrRunInfo {
  const dir = path.join(cwd, '.agent-runs');
  const json = path.join(dir, `${k}-latest.json`);
  if (existsSync(json)) return JSON.parse(readFileSync(json, 'utf8'));
  const reports = existsSync(dir) ? readdirSync(dir).filter((f) => f.startsWith(`${k}-`) && f.endsWith('.md')).sort() : [];
  if (!reports.length) throw new Error(`No agent report for ${k} in .agent-runs/. Run the agent first.`);
  const md = readFileSync(path.join(dir, reports[reports.length - 1]), 'utf8');
  const section = (name: string) => (md.split(`## ${name}\n`)[1] ?? '').split('\n## ')[0].trim();
  const num = (re: RegExp) => Number(md.match(re)?.[1] ?? 0);
  return {
    status: md.match(/\*\*Status:\*\* (\S+)/)?.[1] ?? 'unknown',
    normalRuns: num(/\*\*Runs:\*\* (\d+)/),
    maxRuns: num(/budget (\d+)/),
    flakeRepeat: num(/passed x(\d+)/) || 3,
    costUsd: num(/est\. cost:\*\* \$([\d.]+)/),
    turns: num(/\*\*Turns:\*\* (\d+)/),
    seconds: num(/\*\*time:\*\* (\d+)s/),
    summary: section('Summary'),
    assumptions: section('Assumptions').split('\n').map((l) => l.replace(/^- /, '').trim()).filter((l) => l && l !== 'none'),
    history: section('Run history').split('\n').map((l) => l.replace(/^\d+\.\s*/, '').trim()).filter(Boolean),
  };
}

try {
  const run = loadRunInfo(key);
  if (run.status !== 'passed') throw new Error(`Latest run for ${key} has status "${run.status}"; only passing tests get a PR.`);
  const test: XrayTest = JSON.parse(readFileSync(path.join(cwd, 'fixtures', 'xray', `${key}.json`), 'utf8'));
  const { owner, repo } = parseGitHubRemote(await git('remote', 'get-url', 'origin'));
  const base = await git('rev-parse', '--abbrev-ref', 'HEAD');

  let branch = process.argv[3];
  if (!branch) {
    const heads = (await git('ls-remote', '--heads', 'origin', `xray/${key}-*`)).split('\n').filter(Boolean)
      .map((l) => l.split('refs/heads/')[1]).sort();
    if (!heads.length) throw new Error(`No pushed branch matching xray/${key}-* on origin.`);
    branch = heads[heads.length - 1];
  }
  await git('fetch', 'origin', branch);
  const specRel = `tests/${key}.spec.ts`;
  const specCode = await git('show', `FETCH_HEAD:${specRel}`);
  const files = (await git('diff', '--name-only', `origin/${base}...FETCH_HEAD`)).split('\n').filter(Boolean);

  const body = buildPrBody({ test, specRel, specCode, files, run, jiraBaseUrl: process.env.JIRA_BASE_URL });
  const pr = await githubCreatePull({ owner, repo, head: branch, base, title: `[${key}] Automate: ${test.summary}`, body, token: process.env.GITHUB_TOKEN });
  console.log(`Draft PR #${pr.number}: ${pr.html_url}  (${branch} -> ${base})`);
} catch (e) {
  console.error(`Error: ${(e as Error).message}`);
  process.exit(1);
}
