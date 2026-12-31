export class AssertionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AssertionError';
  }
}

function formatValue(val) {
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export function assert(condition, message = 'Expected condition to be truthy') {
  if (!condition) throw new AssertionError(message);
}

export function assertEqual(actual, expected, message) {
  if (!Object.is(actual, expected)) {
    const detail = `期待値: ${formatValue(expected)} / 実際: ${formatValue(actual)}`;
    throw new AssertionError(message ? `${message} (${detail})` : detail);
  }
}

export function assertDeepEqual(actual, expected, message) {
  const a = formatValue(actual);
  const b = formatValue(expected);
  if (a !== b) {
    const detail = `期待値: ${b} / 実際: ${a}`;
    throw new AssertionError(message ? `${message} (${detail})` : detail);
  }
}

export function assertThrows(fn, message = 'Expected function to throw') {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  if (!threw) throw new AssertionError(message);
}

export function createTestSuite(id, title, description) {
  const tests = [];
  return {
    id,
    title,
    description,
    tests,
    test(name, fn) {
      tests.push({ name, fn });
    },
  };
}

export function yieldToBrowser() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function runSuites(suites, callbacks = {}) {
  const onProgress = callbacks.onProgress ?? (() => {});
  const onSuiteDone = callbacks.onSuiteDone ?? (() => {});

  const totalTests = suites.reduce((sum, s) => sum + s.tests.length, 0);
  let completed = 0;
  let passed = 0;
  let failed = 0;
  const suiteResults = [];
  const startAll = performance.now();

  for (const suite of suites) {
    const results = [];
    const suiteStart = performance.now();

    for (const t of suite.tests) {
      onProgress({
        suiteTitle: suite.title,
        testName: t.name,
        completed,
        totalTests,
        detail: '',
      });
      await yieldToBrowser();

      const tStart = performance.now();
      const metrics = {};
      try {
        await t.fn({
          setDetail: (text) => {
            onProgress({
              suiteTitle: suite.title,
              testName: t.name,
              completed,
              totalTests,
              detail: text,
            });
          },
          recordMetric: (key, value) => {
            metrics[key] = value;
          },
        });
        const ms = performance.now() - tStart;
        passed += 1;
        results.push({ name: t.name, ok: true, ms, error: null, metrics });
      } catch (err) {
        const ms = performance.now() - tStart;
        failed += 1;
        results.push({
          name: t.name,
          ok: false,
          ms,
          error: err instanceof Error ? err.message : String(err),
          metrics,
        });
      }
      completed += 1;
    }

    const suiteResult = {
      id: suite.id,
      title: suite.title,
      description: suite.description,
      ms: performance.now() - suiteStart,
      passed: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    };
    suiteResults.push(suiteResult);
    onSuiteDone(suiteResult);
  }

  return {
    totalTests,
    passed,
    failed,
    durationMs: performance.now() - startAll,
    suiteResults,
  };
}
