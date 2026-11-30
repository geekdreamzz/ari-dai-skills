/**
 * @timestamp 2026-09-04T00:00:00.000Z
 * @filepath .claude/skills/all-dai-sdd/__tests__/classify-worker-failure.test.mjs
 * @purpose Red-proof unit test for classifyWorkerFailure + infraBackoffMs.
 *   Covers the three failure buckets the runner must distinguish so an
 *   upstream outage never gets counted as a task failure and never gets
 *   "fixed" by turn escalation:
 *     - infrastructure -> retry SAME task, SAME budget, exp. backoff, no fail count
 *     - max-turns      -> escalate the turn budget
 *     - task           -> a genuine failure, count toward halt
 *   Ships as validation_command_data for VC-001 (ari-runtime-hardening) and
 *   carries forward the substance of TK-094 / VC-932 from context-ledger.
 * @architecture_role Tooling (SDD loop test).
 * @aria_strategy Not applicable - tooling.
 * @tools_meta Not a registered tool.
 * spec: TK-001 / VC-001 | initiative: ari-runtime-hardening
 * spec: TK-094 / VC-932 | initiative: context-ledger
 */
import { strict as assert } from 'node:assert';
import { classifyWorkerFailure, infraBackoffMs, hitMaxTurns } from '../worker-exec.mjs';

const cases = [];
const record = (name, fn) => cases.push({ name, fn });

// ── infrastructure ────────────────────────────────────────────────────────
record('529 Overloaded is infrastructure (the exact string that halted VC-929 x8)', () => {
  const text = 'API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment.';
  assert.equal(classifyWorkerFailure(null, text), 'infrastructure');
});
record('503 Service Unavailable is infrastructure', () => {
  assert.equal(classifyWorkerFailure(null, 'API Error: 503 Service Unavailable'), 'infrastructure');
});
record('502 Bad Gateway is infrastructure', () => {
  assert.equal(classifyWorkerFailure(null, 'HTTP 502 Bad Gateway from upstream'), 'infrastructure');
});
record('429 rate-limit is infrastructure', () => {
  assert.equal(classifyWorkerFailure(null, '429 rate limit reached'), 'infrastructure');
});
record('ECONNRESET is infrastructure (real socket error text)', () => {
  assert.equal(classifyWorkerFailure(null, 'Error: connect ECONNRESET 1.2.3.4:443'), 'infrastructure');
});
record('ECONNREFUSED is infrastructure', () => {
  assert.equal(classifyWorkerFailure(null, 'AggregateError [ECONNREFUSED]'), 'infrastructure');
});
record('ETIMEDOUT is infrastructure', () => {
  assert.equal(classifyWorkerFailure(null, 'ETIMEDOUT calling api.anthropic.com'), 'infrastructure');
});
record('socket hang up is infrastructure', () => {
  assert.equal(classifyWorkerFailure(null, 'RequestError: socket hang up'), 'infrastructure');
});
record('fetch failed is infrastructure', () => {
  assert.equal(classifyWorkerFailure(null, 'TypeError: fetch failed'), 'infrastructure');
});

// ── infrastructure wins over max-turns (the specific bug that cost 30 min) ─
record('529 wins over an error_max_turns record — the boost cannot help an overloaded API', () => {
  const rec = { type: 'result', subtype: 'error_max_turns' };
  const text = 'reached max turns\nAPI Error: 529 Overloaded';
  assert.equal(classifyWorkerFailure(rec, text), 'infrastructure');
});
record('rate-limit wins over max-turns text', () => {
  const rec = { type: 'result', subtype: 'error_max_turns' };
  assert.equal(classifyWorkerFailure(rec, 'reached max turns... rate limit exceeded'), 'infrastructure');
});

// ── max-turns ─────────────────────────────────────────────────────────────
record('error_max_turns subtype without infra text is max-turns', () => {
  const rec = { type: 'result', subtype: 'error_max_turns' };
  assert.equal(classifyWorkerFailure(rec, 'no advance ready sigil'), 'max-turns');
});
record('legacy plain-print "reached max turns" text is max-turns', () => {
  assert.equal(classifyWorkerFailure(null, 'The agent reached max turns and stopped'), 'max-turns');
});

// ── task failure (the residual bucket) ───────────────────────────────────
record('generic missing-sigil is a task failure', () => {
  assert.equal(classifyWorkerFailure(null, 'no ADVANCE_READY sigil. Last 300 chars: some prose'), 'task');
});
record('empty text is a task failure (defensive)', () => {
  assert.equal(classifyWorkerFailure(null, ''), 'task');
});
record('null text is a task failure', () => {
  assert.equal(classifyWorkerFailure(null, null), 'task');
});

// ── hitMaxTurns record-first parsing ──────────────────────────────────────
record('hitMaxTurns trusts the parsed record over any surrounding prose', () => {
  const rec = { type: 'result', subtype: 'error_max_turns' };
  assert.equal(hitMaxTurns(rec, 'no such phrase'), true);
});
record('hitMaxTurns rejects a different subtype even if prose quotes the phrase', () => {
  const rec = { type: 'result', subtype: 'success' };
  assert.equal(hitMaxTurns(rec, 'reached max turns'), false);
});
record('hitMaxTurns falls back to text when no record supplied', () => {
  assert.equal(hitMaxTurns(null, 'reached max turns'), true);
  assert.equal(hitMaxTurns(null, 'nothing to see'), false);
});

// ── infraBackoffMs (the exponential schedule that keeps retries from being a hammer) ──
record('infraBackoffMs(1) = 30s (the first retry after a 529)', () => {
  assert.equal(infraBackoffMs(1), 30_000);
});
record('infraBackoffMs(2) = 60s', () => {
  assert.equal(infraBackoffMs(2), 60_000);
});
record('infraBackoffMs(3) = 120s', () => {
  assert.equal(infraBackoffMs(3), 120_000);
});
record('infraBackoffMs caps at 300s (5m) so retries never grow unbounded', () => {
  assert.equal(infraBackoffMs(4), 240_000);
  assert.equal(infraBackoffMs(5), 300_000);
  assert.equal(infraBackoffMs(10), 300_000);
  assert.equal(infraBackoffMs(50), 300_000);
});
record('infraBackoffMs(0) collapses to attempt 1 (defensive floor)', () => {
  assert.equal(infraBackoffMs(0), 30_000);
});

// ── runner ────────────────────────────────────────────────────────────────
let passed = 0;
let failed = 0;
const failures = [];
for (const c of cases) {
  try {
    c.fn();
    passed++;
    console.log(`  ok  ${c.name}`);
  } catch (e) {
    failed++;
    failures.push({ name: c.name, message: e.message });
    console.log(`  FAIL ${c.name}\n    ${e.message}`);
  }
}
console.log('');
console.log(`Tests: ${cases.length}   ${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log('');
  console.log('Failures:');
  for (const f of failures) console.log(`  - ${f.name}: ${f.message}`);
  process.exit(1);
}
process.exit(0);
