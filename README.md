# xray-playwright-agent

Reads Xray test steps from Jira, generates Playwright/TypeScript tests, iterates until they pass,
and opens a draft PR for human review.

## Setup (Windows, macOS or Linux)

```bash
npm install
npx playwright install chromium
cp .env.example .env   # on Windows PowerShell: Copy-Item .env.example .env
# then fill in XRAY_CLIENT_ID and XRAY_CLIENT_SECRET in .env
```

## Step 1 — fetch Xray steps (no AI involved)

```bash
npm run fetch -- SCRUM-5
npm run fetch -- SCRUM-5 SCRUM-6 SCRUM-7
```

Prints the normalized test and saves it to `fixtures/xray/<KEY>.json`. These fixtures let you keep
developing after the Xray trial ends.

## Step 2 — run one spec and get a compact summary

```bash
npm run run-spec -- tests/smoke.spec.ts
```

## Step 3 — run the agent

```bash
npm run agent -- SCRUM-5
```

The agent reads the saved Xray steps (add `--live` to refetch), writes `tests/SCRUM-5.spec.ts`, runs it,
fixes it until it passes (max 6 runs), runs it 3 more times to catch flakiness, and saves a report to
`.agent-runs/`. Options: `--max-runs 6`, `--max-usd 2` (spend cap per run), `--explore` (lets the agent
open the live app with Playwright MCP to find locators).

Guardrails (see `src/agent/guardrails.ts`, tested with `npm run test:guardrails`):
- edits only under `tests/` and `pages/`; no shell access; can't read `.env`
- can't remove or loosen assertions, or add `test.skip/only/fixme`, `waitForTimeout`, retries
- can't report "passed" unless the latest version passed a normal run and the flakiness check
- if the app contradicts an Xray expected result, it reports `possible_defect` instead of changing the test

## Step 4 — draft PRs

One-time git setup (Command Prompt, in this folder):

```bat
git init -b main
git add .
git commit -m "Initial scaffold: Xray to Playwright agent"
git remote add origin https://github.com/vishnu-ontra/xray-playwright-agent.git
git push -u origin main
```

Add `GITHUB_TOKEN` to `.env`: a fine-grained token limited to this repository with
**Pull requests: Read and write** (Contents: Read and write too if you want the token to push).

```bash
npm run agent -- SCRUM-5 --pr
```

When the test passes, the agent commits only the files it changed (plus any untracked page objects the test
imports, and the Xray fixture) to `xray/<KEY>-<summary>`, pushes, and opens a **draft** PR with an Xray-step →
`test.step` table, the agent's assumptions, run history and a reviewer checklist. Failed or `possible_defect`
runs don't get a PR. If the branch was pushed but the PR call failed (e.g. token permissions), fix the token and run
`npm run open-pr -- SCRUM-5` to open the PR for the existing branch without rerunning the agent. Afterwards you're back on your original branch, so the generated files live on the PR branch.

Page objects are shared between tests, so merge one PR and `git pull` before generating the next test that
needs the same page objects. The PR step refuses to open a PR whose test imports a file that isn't present.

## Step 5 — report results to Xray

```bash
npx playwright test
npm run xray:report             # creates an Xray Test Execution in Jira
npm run xray:report -- --dry-run   # builds test-results/xray-execution.json without sending
npm run xray:report -- --execution SCRUM-12   # add results to an existing Test Execution
```

Every test tagged with a Jira key (`{ tag: '@SCRUM-5' }`) becomes a result in one Test Execution, with
pass/fail per Xray step (from the `Step <n>:` test.step titles), the error for failed steps and the failure
screenshot as evidence. Repeated runs of a test are folded into one result (FAILED if any attempt failed).
Untagged tests (like the smoke test) are skipped. In CI this runs on pushes to `main` and manual runs when the
repository secrets `XRAY_CLIENT_ID` and `XRAY_CLIENT_SECRET` are set.

## Project layout

| Path | What it is |
|---|---|
| `src/xray/client.ts` | Xray Cloud auth + GraphQL client, normalizes steps |
| `src/tools/fetch-xray-test-cli.ts` | CLI wrapper: fetch tests, write fixtures |
| `src/tools/run-playwright.ts` | Runs a spec, returns pass/fail + first error + trace path |
| `src/agent/run-agent.ts` | The agent: Claude Agent SDK + tools + hooks |
| `src/xray/report.ts` | Playwright JSON → Xray execution payload |
| `src/tools/report-to-xray-cli.ts` | `npm run xray:report` |
| `src/git/pr.ts` | Branch, commit, push and draft-PR creation |
| `src/agent/guardrails.ts` | Rules that block unsafe or test-weakening edits |
| `tests/` | Playwright specs (generated ones are `tests/<KEY>.spec.ts`) |
| `pages/` | Page objects shared across specs |
| `CLAUDE.md` | Rules the agent follows when writing tests |
