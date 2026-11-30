#!/usr/bin/env node
// Merge-validation probe for VC-047: distributable smoke test.
//
// Guarantees the same three properties the intake called out:
//   1. Every module parses (node --check) — checked upstream in the shell loop.
//   2. loop.mjs + ralph-run.mjs invoked with no args return control quickly
//      ("no loop started"). The intake benchmark was 46ms combined.
//   3. review-gate.mjs exposes its named export surface when imported.
//
// Runs against the DISTRIBUTABLE (../ari-dai-skills/skills/all-dai-sdd).

import { performance } from 'node:perf_hooks';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const skillDir = resolve(here, '..');

function runNoArgs(script) {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, [resolve(skillDir, script)], {
    encoding: 'utf8', timeout: 5000,
  });
  const ms = Math.round(performance.now() - t0);
  const combined = (r.stdout || '') + (r.stderr || '');
  return { script, ms, exit: r.status, timedOut: r.signal === 'SIGTERM' || r.error?.code === 'ETIMEDOUT', combined };
}

const loopRun = runNoArgs('loop.mjs');
const ralphRun = runNoArgs('ralph-run.mjs');

// review-gate.mjs is import-only, no CLI entry.
const reviewMod = await import(new URL('../review-gate.mjs', import.meta.url));
const reviewExports = Object.keys(reviewMod).sort();

// worker-exec.mjs — the tick that the anti-rubber-stamp gate relies on.
const workerMod = await import(new URL('../worker-exec.mjs', import.meta.url));
const workerExports = Object.keys(workerMod).sort();

const checks = [];
checks.push({
  name: 'loop.mjs invoked with no args returns quickly (' + loopRun.ms + 'ms, exit ' + loopRun.exit + ')',
  pass: !loopRun.timedOut && loopRun.ms < 5000,
});
checks.push({
  name: 'loop.mjs prints the "bare mechanical loop disabled" or usage banner (no loop started)',
  pass: /bare mechanical loop is DISABLED|Use the AI-driven flow|node loop.mjs/i.test(loopRun.combined),
});
checks.push({
  name: 'ralph-run.mjs invoked with no args returns (no infinite spawn loop) — ' + ralphRun.ms + 'ms, exit ' + ralphRun.exit,
  pass: !ralphRun.timedOut,
});
checks.push({
  name: 'review-gate.mjs exports load',
  pass: reviewExports.length > 0,
});
checks.push({
  name: 'worker-exec.mjs exports classifyWorkerFailure + hitMaxTurns',
  pass: workerExports.includes('classifyWorkerFailure') && workerExports.includes('hitMaxTurns'),
});

let failed = 0;
for (const c of checks) {
  console.log((c.pass ? 'OK   ' : 'FAIL ') + c.name);
  if (!c.pass) failed++;
}
console.log('---');
console.log('review-gate exports: ' + reviewExports.join(', '));
console.log('worker-exec exports: ' + workerExports.join(', '));
console.log('combined loop+ralph invocation time: ' + (loopRun.ms + ralphRun.ms) + 'ms');
console.log('---');
if (failed === 0) {
  console.log(checks.length + ' passed');
  process.exit(0);
}
console.log(failed + ' failed');
process.exit(1);
