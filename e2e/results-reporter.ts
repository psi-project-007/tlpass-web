import { mkdirSync, writeFileSync } from 'node:fs';
import type { FullConfig, FullResult, Reporter, Suite, TestCase } from '@playwright/test/reporter';

/**
 * Writes e2e-results/<E2E_RESULTS>.json for e2e/check-results.mjs: test titles, outcomes and
 * times only. Errors, page snapshots and test output stay out, because the files are uploaded
 * from a public repository. With `playwright test --list` it writes the inventory (no outcomes).
 */
export default class ResultsReporter implements Reporter {
  private tests: TestCase[] = [];

  onBegin(_config: FullConfig, suite: Suite) {
    this.tests = suite.allTests();
  }

  onEnd(result: FullResult) {
    const name = process.env.E2E_RESULTS;
    if (!name) throw new Error('E2E_RESULTS must name the results file');
    const tests = this.tests.map((test) => ({
      id: test.id,
      title: test.titlePath().filter(Boolean).join(' › '),
      // "expected" is a pass; "skipped", "flaky" (passed on a retry) and "unexpected" are not.
      outcome: test.results.length > 0 ? test.outcome() : 'not run',
      seconds: Math.round(test.results.reduce((ms, r) => ms + r.duration, 0) / 100) / 10,
    }));
    mkdirSync('e2e-results', { recursive: true });
    writeFileSync(`e2e-results/${name}.json`, JSON.stringify({ seconds: Math.round(result.duration / 1000), tests }));
  }

  printsToStdio() {
    return false;
  }
}
