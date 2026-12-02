import 'dotenv/config';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { XrayClient } from '../xray/client.js';

const keys = process.argv.slice(2).map((k) => k.trim().toUpperCase()).filter(Boolean);
if (keys.length === 0) {
  console.error('Usage: npm run fetch -- <JIRA-KEY> [MORE-KEYS...]   e.g. npm run fetch -- SCRUM-5');
  process.exit(1);
}

try {
  const tests = await XrayClient.fromEnv().getTests(keys);
  const dir = path.resolve('fixtures', 'xray');
  await mkdir(dir, { recursive: true });
  for (const t of tests) {
    const file = path.join(dir, `${t.key}.json`);
    await writeFile(file, JSON.stringify(t, null, 2) + '\n', 'utf8');
    console.log(`\n${t.key} — ${t.summary}  [${t.testType}, ${t.steps.length} step(s)]`);
    for (const s of t.steps) {
      console.log(`  ${s.index}. ${s.action}`);
      if (s.data) console.log(`     data:     ${s.data}`);
      if (s.expected) console.log(`     expected: ${s.expected}`);
    }
    console.log(`  saved -> ${path.relative(process.cwd(), file)}`);
  }
} catch (err) {
  console.error(`\nError: ${(err as Error).message}`);
  process.exit(1);
}
