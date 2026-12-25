// The browser test gate: `node e2e/check-results.mjs <lane>...` reads e2e-results/ and fails
// unless every test in inventory.json ran in exactly one lane and passed first time.
import { appendFileSync, readFileSync } from 'node:fs';

const lanes = process.argv.slice(2);
const problems = [];

function read(name) {
  try {
    return JSON.parse(readFileSync(`e2e-results/${name}.json`, 'utf8'));
  } catch {
    problems.push(`${name}: no results`);
    return { seconds: 0, tests: [] };
  }
}

const inventory = read('inventory').tests;
const results = lanes.map((lane) => ({ lane, ...read(lane) }));
const ran = results.flatMap(({ lane, tests }) => tests.map((test) => ({ lane, ...test })));

if (lanes.length === 0) problems.push('no lanes given');
if (inventory.length === 0) problems.push('the inventory is empty');
for (const { id, title } of inventory) {
  const count = ran.filter((test) => test.id === id).length;
  if (count !== 1) problems.push(`ran in ${count} lanes: ${title}`);
}
for (const { id, lane, title, outcome } of ran) {
  if (outcome !== 'expected') problems.push(`${lane}, ${outcome}: ${title}`);
  if (!inventory.some((test) => test.id === id)) problems.push(`${lane}, not in the inventory: ${title}`);
}

const passed = ran.filter((test) => test.outcome === 'expected').length;
const summary = [
  `### Browser tests: ${passed} of ${inventory.length} passed`,
  '',
  '| Lane | Tests | Run time |',
  '| --- | --- | --- |',
  ...results.map(({ lane, tests, seconds }) => `| ${lane} | ${tests.length} | ${seconds} s |`),
  '',
  'Slowest tests:',
  '',
  ...ran.sort((a, b) => b.seconds - a.seconds).slice(0, 10).map((test) => `- ${test.seconds} s, ${test.title}`),
  ...(problems.length > 0 ? ['', 'Problems:', '', ...problems.map((problem) => `- ${problem}`)] : []),
].join('\n');

console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
process.exitCode = problems.length > 0 ? 1 : 0;
