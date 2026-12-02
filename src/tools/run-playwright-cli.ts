import 'dotenv/config';
import { runPlaywright } from './run-playwright.js';

const spec = process.argv[2];
const repeat = Number(process.argv[3] ?? '1');
if (!spec) {
  console.error('Usage: npm run run-spec -- <path/to/spec.ts> [repeatEach]');
  process.exit(1);
}
const summary = await runPlaywright(spec, { repeatEach: repeat });
console.log(JSON.stringify(summary, null, 2));
process.exit(summary.status === 'passed' ? 0 : 1);
