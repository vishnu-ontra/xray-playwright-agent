import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildExecution, specKey, xrayDate } from './report.js';

const dir = mkdtempSync(path.join(tmpdir(), 'xr-'));
const shot = path.join(dir, 'test-failed-1.png');
writeFileSync(shot, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

const steps = (n: number, failAt?: number) =>
  Array.from({ length: n }, (_, i) => ({
    title: `Step ${i + 1}: do thing ${i + 1}`,
    duration: 10,
    ...(failAt === i + 1 ? { error: { message: '\u001b[31mExpected "1"\u001b[39m received "0"' } } : {}),
  })).filter((_, i) => failAt === undefined || i < failAt); // steps after a failure never run

const res = (status: string, nSteps: number, failAt?: number, extra: any = {}) => ({
  status, startTime: '2026-12-02T17:41:13.000Z', duration: 2000, steps: steps(nSteps, failAt), attachments: [],
  ...(status === 'failed' ? { error: { message: 'boom' } } : {}), ...extra,
});

const report = {
  stats: { startTime: '2026-12-02T17:41:12.000Z', duration: 5000 },
  suites: [{
    title: 'x.spec.ts',
    specs: [
      { title: 'SCRUM-5: Login', tags: ['SCRUM-5'], tests: [{ projectName: 'chromium', results: [res('passed', 2)] }] },
      // repeatEach=3 with one failing attempt (step 2 of 4) and a screenshot
      { title: 'SCRUM-7: Checkout', tags: ['SCRUM-7'], tests: [
        { projectName: 'chromium', results: [res('passed', 4)] },
        { projectName: 'chromium', results: [res('failed', 4, 2, { attachments: [{ name: 'screenshot', path: shot, contentType: 'image/png' }] })] },
        { projectName: 'chromium', results: [res('passed', 4)] },
      ] },
      // passed only on retry
      { title: 'SCRUM-6: Locked out', tags: ['@SCRUM-6'], tests: [{ projectName: 'chromium', results: [res('failed', 2, 2), res('passed', 2)] }] },
      { title: 'smoke: page loads', tags: [], tests: [{ projectName: 'chromium', results: [res('passed', 0)] }] },
      { title: 'OTHER-1: other project', tags: ['OTHER-1'], tests: [{ projectName: 'chromium', results: [res('passed', 0)] }] },
    ],
  }],
};
const defs: Record<string, number> = { 'SCRUM-5': 2, 'SCRUM-6': 2, 'SCRUM-7': 4 };
const { payload, untagged } = buildExecution(report, {
  projectKey: 'SCRUM', cwd: dir, revision: 'abcdef1234', runUrl: 'https://ci/run/1',
  loadTest: (k) => (defs[k] ? ({ steps: Array.from({ length: defs[k] }) } as any) : undefined),
});
const byKey = Object.fromEntries(payload.tests.map((t) => [t.testKey, t]));

test('dates use an explicit offset', () => assert.equal(xrayDate(new Date('2026-12-02T17:41:12.345Z')), '2026-12-02T17:41:12+00:00'));

test('key from tag, @tag or title prefix; other projects ignored', () => {
  assert.equal(specKey({ tags: ['SCRUM-5'] }, 'SCRUM'), 'SCRUM-5');
  assert.equal(specKey({ tags: ['@SCRUM-6'] }, 'SCRUM'), 'SCRUM-6');
  assert.equal(specKey({ tags: [], title: 'SCRUM-9: x' }, 'SCRUM'), 'SCRUM-9');
  assert.equal(specKey({ tags: ['OTHER-1'], title: 'OTHER-1: x' }, 'SCRUM'), undefined);
});

test('only tagged SCRUM tests are sent, sorted by key', () => {
  assert.deepEqual(payload.tests.map((t) => t.testKey), ['SCRUM-5', 'SCRUM-6', 'SCRUM-7']);
  assert.deepEqual(untagged, ['smoke: page loads', 'OTHER-1: other project']);
});

test('passing test: PASSED with every step PASSED', () => {
  assert.equal(byKey['SCRUM-5'].status, 'PASSED');
  assert.deepEqual(byKey['SCRUM-5'].steps!.map((s) => s.status), ['PASSED', 'PASSED']);
  assert.equal(byKey['SCRUM-5'].evidence, undefined);
});

test('one failing attempt out of three makes the test FAILED, with step detail and screenshot', () => {
  const t = byKey['SCRUM-7'];
  assert.equal(t.status, 'FAILED');
  assert.deepEqual(t.steps!.map((s) => s.status), ['PASSED', 'FAILED', 'TODO', 'TODO']);
  assert.match(t.steps![1].actualResult!, /^Expected "1" received "0"$/); // ANSI colours stripped
  assert.match(t.comment, /3 attempts, 1 failed/);
  assert.equal(t.evidence?.length, 1);
  assert.equal(t.evidence![0].contentType, 'image/png');
});

test('pass after retry: PASSED but flagged in the comment', () => {
  assert.equal(byKey['SCRUM-6'].status, 'PASSED');
  assert.match(byKey['SCRUM-6'].comment, /passed only after a retry/);
});

test('execution info', () => {
  assert.equal(payload.info.project, 'SCRUM');
  assert.match(payload.info.summary, /@ abcdef1: 2 passed, 1 failed$/);
  assert.match(payload.info.description, /CI run: https:\/\/ci\/run\/1/);
  assert.equal(payload.info.startDate, '2026-12-02T17:41:12+00:00');
  assert.equal(payload.info.finishDate, '2026-12-02T17:41:17+00:00');
  assert.equal('testExecutionKey' in payload, false);
});

test('updating an existing Test Execution', () => {
  const r = buildExecution(report, { projectKey: 'SCRUM', testExecutionKey: 'SCRUM-12' });
  assert.equal(r.payload.testExecutionKey, 'SCRUM-12');
});

test('no step detail when the Xray definition is unknown', () => {
  const r = buildExecution(report, { projectKey: 'SCRUM' });
  assert.equal(r.payload.tests[0].steps, undefined);
});
