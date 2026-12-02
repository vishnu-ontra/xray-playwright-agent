import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkToolUse, countExpects } from './guardrails.js';

const cwd = mkdtempSync(path.join(tmpdir(), 'guard-'));
mkdirSync(path.join(cwd, 'tests'));
const spec = path.join(cwd, 'tests', 'SCRUM-5.spec.ts');
const existing = `test('x', async ({ page }) => {\n  await expect(a).toBeVisible();\n  await expect(b).toHaveText('Products');\n});\n`;
writeFileSync(spec, existing);

const allowed = (d: ReturnType<typeof checkToolUse>) => d.allow;

test('counts expects', () => assert.equal(countExpects(existing), 2));

test('allows writing a new spec with assertions under tests/', () => {
  assert.ok(allowed(checkToolUse('Write', { file_path: 'tests/NEW-1.spec.ts', content: "await expect(x).toBeVisible();" }, cwd)));
});

test('allows page objects under pages/', () => {
  assert.ok(allowed(checkToolUse('Write', { file_path: path.join(cwd, 'pages', 'Cart.ts'), content: 'export class Cart {}' }, cwd)));
});

test('blocks edits outside tests/ and pages/', () => {
  for (const f of ['playwright.config.ts', 'src/agent/guardrails.ts', '../evil.ts', 'tests/../package.json', '.env']) {
    assert.equal(allowed(checkToolUse('Write', { file_path: f, content: 'x' }, cwd)), false, f);
  }
});

test('blocks a spec without assertions', () => {
  assert.equal(allowed(checkToolUse('Write', { file_path: 'tests/NEW-2.spec.ts', content: "await page.goto('/');" }, cwd)), false);
});

test('blocks removing an assertion via Edit', () => {
  const d = checkToolUse('Edit', { file_path: spec, old_string: "  await expect(b).toHaveText('Products');\n", new_string: '' }, cwd);
  assert.equal(d.allow, false);
});

test('blocks removing an assertion via Write', () => {
  const d = checkToolUse('Write', { file_path: spec, content: "await expect(a).toBeVisible();" }, cwd);
  assert.equal(d.allow, false);
});

test('allows changing a locator while keeping assertions', () => {
  const d = checkToolUse('Edit', { file_path: spec, old_string: 'expect(a)', new_string: "expect(page.getByRole('button'))" }, cwd);
  assert.ok(allowed(d));
});

test('blocks skip / only / fixme / waitForTimeout / retries / test.fail', () => {
  for (const bad of ["test.skip('x', ()=>{})", "test.only('x', ()=>{})", "test.fixme('x', ()=>{})", "test.describe.skip('x', ()=>{})",
    'await page.waitForTimeout(2000)', 'test.describe.configure({ retries: 2 })', 'test.fail()']) {
    const d = checkToolUse('Write', { file_path: 'tests/NEW-3.spec.ts', content: `await expect(x).toBeVisible();\n${bad}` }, cwd);
    assert.equal(d.allow, false, bad);
  }
});

test('blocks reading .env but allows .env.example and normal files', () => {
  assert.equal(allowed(checkToolUse('Read', { file_path: path.join(cwd, '.env') }, cwd)), false);
  assert.equal(allowed(checkToolUse('Read', { file_path: 'C:\\Vishnu\\proj\\.env' }, cwd)), false);
  assert.ok(allowed(checkToolUse('Read', { file_path: '.env.example' }, cwd)));
  assert.ok(allowed(checkToolUse('Read', { file_path: 'playwright.config.ts' }, cwd)));
});

test('blocks notebook edits', () => {
  assert.equal(allowed(checkToolUse('NotebookEdit', { notebook_path: 'tests/a.ipynb' }, cwd)), false);
});
